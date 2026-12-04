import type { SchematicWrapper } from "../nucleationExports";

import {
	containsCell,
	isAirBlock,
	paletteState,
	type BlockBounds,
	type BlockPosition,
	type PaletteEntry,
} from "./BlockStates";
import { NucleationSnapshot } from "./NucleationSnapshot";
import { nativeRegionBounds, prioritizedRegionNames } from "./RegionOrder";
import type { FluidStateFilter } from "./FluidStateLookup";

export {
	isAirBlock,
	paletteState,
	type BlockBounds,
	type BlockPosition,
	type PaletteEntry,
} from "./BlockStates";
export type IndexedBlock = [number, number, number, number];
export type IndexedBlocks = Int32Array | Uint32Array | IndexedBlock[];

type ChunkIterator<Chunk> = {
	has_next(): boolean;
	next(): Chunk | undefined | null;
	free?(): void;
};

export function* readChunks<Chunk>(iterator: ChunkIterator<Chunk>): Generator<Chunk> {
	try {
		while (iterator.has_next()) {
			const chunk = iterator.next();
			if (!chunk) break;
			yield chunk;
		}
	} finally {
		iterator.free?.();
	}
}

export function fluidPaletteStates(palette: readonly PaletteEntry[]): string[] {
	return palette.map(paletteState);
}

/** A dense grid is fast for compact builds. Bound its memory and the work spent scanning air. */
export function canMeshDenseVolume([x, y, z]: BlockPosition, occupied: number): boolean {
	const cells = x * y * z;
	return cells <= 16 * 1024 * 1024 && cells <= Math.max(64 ** 3, occupied * 16);
}

type Region = { name: string; bounds?: BlockBounds; indices: Int32Array; airSlots: number };
const AIR = -1;
const UNRESOLVED = -2;

type ReadBlock = (x: number, y: number, z: number, index: number) => void;
type MemoizeState = (position: BlockPosition, read: () => string | undefined) => string | undefined;

export function forEachIndexedBlock(blocks: IndexedBlocks, read: ReadBlock): void {
	if (Array.isArray(blocks)) {
		for (const [x, y, z, index] of blocks) read(x, y, z, index);
	} else {
		for (let i = 0; i < blocks.length; i += 4)
			read(blocks[i], blocks[i + 1], blocks[i + 2], blocks[i + 3]);
	}
}

function position(values: ArrayLike<number>): BlockPosition {
	return [values[0], values[1], values[2]];
}

/** Indexed WASM reads carry region-local indices. Translate entire chunks with
 * palette translations and only request full states for ambiguous cells. */
export class SchematicBlocks {
	readonly palette: PaletteEntry[];
	private readonly regions?: Region[];
	private readonly indices?: Map<string, number>;
	private readonly hasOtherAir: boolean = false;
	private readonly hasOccupiedZero: boolean = false;
	private readonly defaultAirSlots: number;
	private readonly priorities?: { bounds?: BlockBounds; rank: number }[];
	private pointSnapshot?: NucleationSnapshot;
	private pointRegions?: { bounds?: BlockBounds; indices?: Int32Array; airSlots: number }[];

	constructor(private readonly schematic: SchematicWrapper) {
		const palettes = schematic.get_all_palettes?.();
		const names = schematic.get_region_names?.() ?? [];
		const defaultPalette: PaletteEntry[] = palettes?.default ?? schematic.get_palette();
		this.defaultAirSlots = defaultPalette.filter(
			(entry) => (entry.name ?? entry.Name) === "minecraft:air"
		).length;
		const occupiedZero = (palette: PaletteEntry[]) =>
			palette.length > 0 && !isAirBlock(palette[0].name ?? palette[0].Name ?? "");
		this.hasOccupiedZero = occupiedZero(defaultPalette);
		this.hasOtherAir =
			this.defaultAirSlots > 1 ||
			defaultPalette.some((entry) => {
				const name = entry.name ?? entry.Name ?? "";
				return name !== "minecraft:air" && isAirBlock(name);
			});
		if (names.length <= 1) {
			this.palette = defaultPalette;
			return;
		}

		// Merge only the palettes. WASM's get_palette() can flatten the regions
		// first, which allocates across the gap between disjoint regions.
		this.palette = [];
		const indices = new Map<string, number>();
		this.indices = indices;
		let hasOtherAir = this.hasOtherAir;
		let hasOccupiedZero = this.hasOccupiedZero;
		const translations = new Map<string, Int32Array>();
		const region = (name: string, palette: PaletteEntry[], bounds?: BlockBounds): Region => {
			let airSlots = 0;
			hasOccupiedZero ||= occupiedZero(palette);
			const table = Int32Array.from(palette, (entry) => {
				const name = entry.name ?? entry.Name ?? "";
				if (isAirBlock(name)) {
					if (name !== "minecraft:air" || ++airSlots > 1) hasOtherAir = true;
					return AIR;
				}
				const state = paletteState(entry);
				let index = indices.get(state);
				if (index === undefined) {
					index = this.palette.length;
					this.palette.push(entry);
					indices.set(state, index);
				}
				return index;
			});
			const key = table.join(",");
			const shared = translations.get(key);
			if (shared) return { name, bounds, indices: shared, airSlots };
			translations.set(key, table);
			return { name, bounds, indices: table, airSlots };
		};
		this.regions = [];
		const ordered = prioritizedRegionNames(schematic, names);
		if (names.some((name, index) => name !== ordered[index])) {
			const ranks = new Map(ordered.map((name, index) => [name, index]));
			this.priorities = names.map((name, index) => ({
				bounds: nativeRegionBounds(schematic, name, index === 0),
				rank: ranks.get(name) ?? index,
			}));
		}
		// Preserve air at zero for the renderer's dense grid and palette consumers.
		this.palette.push({ name: "minecraft:air" });
		// The default region isn't exposed via get_region_bounding_box. Its tight
		// bounds are sufficient because padding must never mask other regions.
		const min = schematic.get_tight_bounds_min();
		const max = schematic.get_tight_bounds_max();
		if (min && max)
			this.regions.push(
				region(names[0], palettes.default, { min: position(min), max: position(max) })
			);
		for (const name of names.slice(1).sort())
			this.regions.push(
				region(
					name,
					Object.prototype.hasOwnProperty.call(palettes.regions, name)
						? palettes.regions[name]
						: schematic.get_palette_from_region(name),
					// The native bounding box query reserves these two aliases for Main.
					name === "default" || name === "Default"
						? undefined
						: (schematic.get_region_bounding_box(name) ?? undefined)
				)
			);
		this.hasOtherAir = hasOtherAir;
		this.hasOccupiedZero = hasOccupiedZero;
	}

	readState(x: number, y: number, z: number, memoize?: MemoizeState): string | undefined {
		const raw = this.schematic.get_block_string(x, y, z);
		if (!this.regions) return raw;
		const state = this.resolvePriority(raw, x, y, z, memoize);
		if (state && !isAirBlock(state)) return state;
		if (this.pointSnapshot) return this.readSnapshotState(state, x, y, z, memoize);
		const indexed = this.schematic.get_chunk_blocks_indices(x, y, z, 1, 1, 1) as IndexedBlock[];
		if (!indexed.length) return state;
		const covering = this.coveringPointRegions(x, y, z);
		if (covering.length >= 2 && covering.every(({ bounds }) => bounds !== undefined)) {
			// Indexed reads retain region order and omit the first canonical air
			// palette slot. A duplicate air slot can still have an indexed row.
			const omittedFirst =
				state === "minecraft:air" &&
				covering[0].airSlots === 1 &&
				indexed.length === covering.length - 1;
			if (indexed.length === covering.length || omittedFirst) {
				for (let i = 1; i < covering.length; i++) {
					const row = indexed[i - Number(omittedFirst)];
					const index = covering[i].indices?.[row[3]];
					if (index === undefined) return this.readSnapshotState(state, x, y, z, memoize);
					if (index >= 0) return paletteState(this.palette[index]);
				}
				return state;
			}
		}
		return this.readSnapshotState(state, x, y, z, memoize);
	}

	private coveringPointRegions(x: number, y: number, z: number) {
		this.pointRegions ??= this.schematic.get_region_names().map((name, i) => {
			const region = this.regions?.find((candidate) => candidate.name === name);
			return {
				bounds: i === 0 ? nativeRegionBounds(this.schematic, name, true) : region?.bounds,
				indices: region?.indices,
				airSlots: i === 0 ? this.defaultAirSlots : (region?.airSlots ?? 0),
			};
		});
		return this.pointRegions.filter(({ bounds }) => !bounds || containsCell(bounds, x, y, z));
	}

	readBlockEntity(
		x: number,
		y: number,
		z: number,
		matches: (id: string) => boolean = () => true,
		readOwner?: ReturnType<NucleationSnapshot["createBlockEntityReader"]>
	) {
		const native = this.schematic.get_block_entity?.(x, y, z);
		if (!native) return undefined;
		if (!this.regions || this.coveringPointRegions(x, y, z).length <= 1)
			return matches(native.id) ? native : undefined;
		if (readOwner) return readOwner([x, y, z]);
		this.pointSnapshot ??= new NucleationSnapshot(this.schematic);
		return this.pointSnapshot.readBlockEntity([x, y, z], matches);
	}

	createBlockEntityReader() {
		return (this.pointSnapshot ?? new NucleationSnapshot(this.schematic)).createBlockEntityReader();
	}

	private resolvePriority(
		raw: string | undefined,
		x: number,
		y: number,
		z: number,
		memoize?: MemoizeState
	): string | undefined {
		if (!this.priorities) return raw;
		const primary = this.priorities[0].bounds;
		if (raw && !isAirBlock(raw) && primary && containsCell(primary, x, y, z)) return raw;
		let lastRank = 0;
		for (const { bounds, rank } of this.priorities) {
			if (bounds && !containsCell(bounds, x, y, z)) continue;
			if (rank < lastRank) {
				// Materialize region provenance at most once for this reader. WASM's full-state
				// chunk query otherwise rescans the entire schematic for every ambiguous chunk.
				return this.readSnapshotState(raw, x, y, z, memoize);
			}
			lastRank = rank;
		}
		return raw;
	}

	private readSnapshotState(
		raw: string | undefined,
		x: number,
		y: number,
		z: number,
		memoize?: MemoizeState
	): string | undefined {
		const position: BlockPosition = [x, y, z];
		const read = () => {
			this.pointSnapshot ??= new NucleationSnapshot(this.schematic);
			const block = this.pointSnapshot.readState(position);
			return block ? paletteState(block) : raw;
		};
		return memoize ? memoize(position, read) : read();
	}

	readChunk(
		origin: BlockPosition,
		size: BlockPosition,
		indexed?: IndexedBlocks
	): Int32Array | IndexedBlock[] {
		const [x, y, z] = origin;
		const [w, h, d] = size;
		let region: Region | undefined;
		let mixed: Region[] | undefined;
		if (this.regions) {
			for (const candidate of this.regions) {
				const b = candidate.bounds;
				if (
					b &&
					(b.max[0] < x ||
						b.min[0] >= x + w ||
						b.max[1] < y ||
						b.min[1] >= y + h ||
						b.max[2] < z ||
						b.min[2] >= z + d)
				)
					continue;
				if (!region) region = candidate;
				else (mixed ??= [region]).push(candidate);
			}
			if (!region) return [];
		}

		const raw =
			indexed ?? (this.schematic.get_chunk_blocks_indices(x, y, z, w, h, d) as IndexedBlock[]);
		if (!region) return raw instanceof Uint32Array ? Int32Array.from(raw) : raw;
		if (mixed) return this.readMixedChunk(origin, size, raw, mixed);
		const { indices } = region;
		const result = new Int32Array(Array.isArray(raw) ? raw.length * 4 : raw.length);
		let offset = 0;
		forEachIndexedBlock(raw, (bx, by, bz, local) => {
			const index = indices[local];
			if (index === undefined || index < 0) return;
			result[offset++] = bx;
			result[offset++] = by;
			result[offset++] = bz;
			result[offset++] = index;
		});
		return result.subarray(0, offset);
	}

	private readMixedChunk(
		[x, y, z]: BlockPosition,
		[w, h, d]: BlockPosition,
		raw: IndexedBlocks,
		regions: Region[]
	): Int32Array {
		const count = Array.isArray(raw) ? raw.length : raw.length / 4;
		const volume = w * h * d;
		const result = new Int32Array(4 * Math.min(count, volume));
		if (!count) return result;
		const shared = regions[0].indices;
		const sameTable = regions.every(({ indices }) => indices === shared);
		// Large custom chunk sizes can enclose a lot of empty space.
		const slots = volume <= Math.max(65536, count * 4) ? new Int32Array(volume) : null;
		const sparseSlots = slots ? null : new Map<number, number>();
		const getSlot = slots
			? (cell: number) => slots[cell]
			: (cell: number) => sparseSlots?.get(cell) ?? 0;
		const cellAt = (bx: number, by: number, bz: number) => ((by - y) * d + bz - z) * w + bx - x;
		let length = 0;
		let ambiguous = false;
		forEachIndexedBlock(raw, (bx, by, bz, local) => {
			const index = sameTable
				? (shared[local] ?? UNRESOLVED)
				: this.matchIndex(regions, bx, by, bz, local);
			if (index === AIR) return;
			const cell = cellAt(bx, by, bz);
			const slot = getSlot(cell);
			if (slot) {
				if (result[slot + 2] !== index) {
					result[slot + 2] = UNRESOLVED;
					ambiguous = true;
				}
				return;
			}
			if (slots) slots[cell] = length + 1;
			else sparseSlots?.set(cell, length + 1);
			result[length++] = bx;
			result[length++] = by;
			result[length++] = bz;
			result[length++] = index;
			ambiguous ||= index === UNRESOLVED;
		});
		if (!ambiguous) return result.subarray(0, length);

		const indices = this.indices;
		const fill = (bx: number, by: number, bz: number, bw: number, bh: number, bd: number) => {
			// The full-state read preserves region priority. Ignore padding before
			// accepting the first occupied state for an unresolved coordinate.
			for (const block of this.schematic.get_chunk_blocks(bx, by, bz, bw, bh, bd)) {
				const slot = getSlot(cellAt(block.x, block.y, block.z));
				if (!slot || result[slot + 2] !== UNRESOLVED || isAirBlock(block.name)) continue;
				const index = indices?.get(paletteState(block));
				if (index !== undefined) result[slot + 2] = index;
			}
		};
		const pending: number[] = [];
		let xMin = Infinity,
			yMin = Infinity,
			zMin = Infinity;
		let xMax = -Infinity,
			yMax = -Infinity,
			zMax = -Infinity;
		for (let i = 0; i < length; i += 4) {
			if (result[i + 3] !== UNRESOLVED) continue;
			const bx = result[i],
				by = result[i + 1],
				bz = result[i + 2];
			const index = sameTable && !this.priorities ? undefined : this.readPointIndex(bx, by, bz);
			if (index !== undefined) {
				result[i + 3] = index;
				continue;
			}
			pending.push(i);
			xMin = Math.min(xMin, bx);
			yMin = Math.min(yMin, by);
			zMin = Math.min(zMin, bz);
			xMax = Math.max(xMax, bx);
			yMax = Math.max(yMax, by);
			zMax = Math.max(zMax, bz);
		}
		if (!pending.length) return result.subarray(0, length);
		const width = xMax - xMin + 1,
			height = yMax - yMin + 1,
			depth = zMax - zMin + 1;
		if (pending.length <= 16 && pending.length * 4 < width * height * depth) {
			for (const i of pending) fill(result[i], result[i + 1], result[i + 2], 1, 1, 1);
		} else {
			fill(xMin, yMin, zMin, width, height, depth);
		}

		let written = 0;
		for (let i = 0; i < length; i += 4) {
			if (result[i + 3] === UNRESOLVED) continue;
			if (written !== i) result.copyWithin(written, i, i + 4);
			written += 4;
		}
		return result.subarray(0, written);
	}

	private readPointIndex(x: number, y: number, z: number): number | undefined {
		// A non-air point read has the same priority as the full-state region
		// walk. An air result can hide a solid in the next region.
		const state = this.resolvePriority(this.schematic.get_block_string(x, y, z), x, y, z);
		if (!state) return;
		const index = this.indices?.get(state);
		if (index !== undefined) return index;

		const bracket = state.indexOf("[");
		if (bracket === -1) return;
		const properties = Object.fromEntries(
			state
				.slice(bracket + 1, -1)
				.split(",")
				.map((property) => property.split("="))
		);
		return this.indices?.get(paletteState({ name: state.slice(0, bracket), properties }));
	}

	private matchIndex(regions: Region[], x: number, y: number, z: number, local: number): number {
		let match: number | undefined;
		for (const { bounds, indices } of regions) {
			if (
				bounds &&
				(x < bounds.min[0] ||
					x > bounds.max[0] ||
					y < bounds.min[1] ||
					y > bounds.max[1] ||
					z < bounds.min[2] ||
					z > bounds.max[2])
			)
				continue;
			const index = indices[local];
			if (index === undefined) continue;
			if (match !== undefined && match !== index) return UNRESOLVED;
			match = index;
		}
		return match ?? UNRESOLVED;
	}

	create_lazy_chunk_iterator(
		...args: [
			...Parameters<SchematicWrapper["create_lazy_chunk_iterator"]>,
			FluidStateFilter["bounds"]?,
		]
	) {
		const [w, h, d, strategy, cameraX, cameraY, cameraZ, clip] = args;
		const window = clip?.enabled
			? {
					min: [clip.min.x, clip.min.y, clip.min.z].map(Math.ceil) as BlockPosition,
					max: [clip.max.x, clip.max.y, clip.max.z].map(
						(value) => Math.ceil(value) - 1
					) as BlockPosition,
				}
			: undefined;
		if (this.hasOccupiedZero && typeof this.schematic.get_chunk_blocks_indices === "function") {
			// Native lazy chunk discovery omits index zero even when occupied.
			// Read each actual region's intersecting chunks to recover those cells.
			const names = this.schematic.get_region_names?.() ?? [];
			const native = names.map((name, i) => nativeRegionBounds(this.schematic, name, i === 0));
			const boxes =
				native.length && native.every((box) => box !== undefined)
					? (native as BlockBounds[])
					: new NucleationSnapshot(this.schematic).regions;
			const all: BlockBounds = window ?? {
				min: [-Infinity, -Infinity, -Infinity],
				max: [Infinity, Infinity, Infinity],
			};
			return this.clippedChunks(boxes, [w, h, d], all);
		}
		if (
			window &&
			typeof this.schematic.get_chunk_blocks_indices === "function" &&
			strategy === "bottom_up"
		) {
			const names = this.schematic.get_region_names?.() ?? [];
			const boxes = names.map((name, i) => nativeRegionBounds(this.schematic, name, i === 0));
			if (boxes.length && boxes.every((box) => box !== undefined)) {
				const regionBoxes = boxes as BlockBounds[];
				const min = this.schematic.get_tight_bounds_min();
				const max = this.schematic.get_tight_bounds_max();
				const scanBoxes =
					min && max
						? [{ min: position(min), max: position(max) }, ...regionBoxes.slice(1)]
						: regionBoxes;
				let total = 0;
				let inside = 0;
				for (const box of scanBoxes) {
					total += box.min.reduce((cells, value, i) => cells * (box.max[i] - value + 1), 1);
					inside += box.min.reduce(
						(cells, value, i) =>
							cells *
							Math.max(0, Math.min(box.max[i], window.max[i]) - Math.max(value, window.min[i]) + 1),
						1
					);
				}
				// Native chunk reads copy one JS row per cell. The typed iterator
				// is faster when the clip keeps a substantial part of the schematic.
				if (inside * 4 < total) return this.clippedChunks(regionBoxes, [w, h, d], window);
			}
		}
		const iterator = this.schematic.create_lazy_chunk_iterator(
			w,
			h,
			d,
			strategy,
			cameraX,
			cameraY,
			cameraZ
		);
		if (!this.regions && !window) return iterator;
		return {
			has_next: () => iterator.has_next(),
			total_chunks: () => iterator.total_chunks(),
			next: () => {
				for (;;) {
					const chunk = iterator.next();
					if (!chunk) return undefined;
					const chunk_x = chunk.chunk_x ?? chunk.chunkX;
					const chunk_y = chunk.chunk_y ?? chunk.chunkY;
					const chunk_z = chunk.chunk_z ?? chunk.chunkZ;
					const origin: BlockPosition = [chunk_x * w, chunk_y * h, chunk_z * d];
					let blocks = chunk.blocks;
					if (window) {
						const end = [origin[0] + w - 1, origin[1] + h - 1, origin[2] + d - 1];
						if (origin.some((value, i) => value > window.max[i] || end[i] < window.min[i])) {
							if (iterator.has_next()) continue;
							return undefined;
						}
						if (origin.some((value, i) => value < window.min[i] || end[i] > window.max[i])) {
							const selected = new Int32Array(
								Array.isArray(blocks) ? blocks.length * 4 : blocks.length
							);
							let offset = 0;
							forEachIndexedBlock(blocks, (x, y, z, index) => {
								if (!containsCell(window, x, y, z)) return;
								selected[offset++] = x;
								selected[offset++] = y;
								selected[offset++] = z;
								selected[offset++] = index;
							});
							blocks = selected.subarray(0, offset);
						}
					}
					return {
						chunk_x,
						chunk_y,
						chunk_z,
						blocks: this.regions ? this.readChunk(origin, [w, h, d], blocks) : blocks,
					};
				}
			},
			free: () => iterator.free?.(),
		};
	}

	private clippedChunks(boxes: BlockBounds[], size: BlockPosition, clip: BlockBounds) {
		const { min: clipMin } = clip;
		const clipMax = clip.max.map((value) => value + 1);
		const coords = new Map<string, BlockPosition>();
		for (const { min, max } of boxes) {
			const low = min.map((value, i) => Math.max(value, clipMin[i]));
			const high = max.map((value, i) => Math.min(value + 1, clipMax[i]));
			if (low.some((value, i) => value >= high[i])) continue;
			const first = low.map((value, i) => Math.floor(value / size[i]));
			const last = high.map((value, i) => Math.floor((value - 1) / size[i]));
			for (let y = first[1]; y <= last[1]; y++)
				for (let z = first[2]; z <= last[2]; z++)
					for (let x = first[0]; x <= last[0]; x++) coords.set(`${x},${y},${z}`, [x, y, z]);
		}
		const chunks = [...coords.values()].sort((a, b) => a[1] - b[1]);
		let index = 0;
		return {
			total_chunks: () => chunks.length,
			has_next: () => index < chunks.length,
			next: () => {
				if (index >= chunks.length) return undefined;
				const [x, y, z] = chunks[index++];
				const start = [x * size[0], y * size[1], z * size[2]];
				const origin = start.map((value, i) => Math.max(value, clipMin[i])) as BlockPosition;
				const extent = start.map(
					(value, i) => Math.min(value + size[i], clipMax[i]) - origin[i]
				) as BlockPosition;
				return { chunk_x: x, chunk_y: y, chunk_z: z, blocks: this.readChunk(origin, extent) };
			},
			free: () => {},
		};
	}

	forEachBlock(
		read: ReadBlock,
		source: Pick<SchematicBlocks, "create_lazy_chunk_iterator"> = this,
		bounds?: FluidStateFilter["bounds"]
	): void {
		const iterator = source.create_lazy_chunk_iterator(16, 16, 16, "bottom_up", 0, 0, 0, bounds);
		try {
			while (iterator.has_next()) {
				const blocks = iterator.next()?.blocks;
				if (blocks) forEachIndexedBlock(blocks, read);
			}
		} finally {
			iterator.free();
		}
	}

	readBounds(bounds?: FluidStateFilter["bounds"]): (BlockBounds & { blockCount: number }) | null {
		const min: BlockPosition = [Infinity, Infinity, Infinity];
		const max: BlockPosition = [-Infinity, -Infinity, -Infinity];
		let blockCount = 0;
		// The sparse WASM iterator already skips minecraft:air. Use its indices
		// directly unless we need to filter other air variants by region palette.
		this.forEachBlock(
			(x, y, z, index) => {
				if (!this.regions && this.hasOtherAir) {
					const entry = this.palette[index];
					if (isAirBlock(entry?.name ?? entry?.Name ?? "")) return;
				}
				min[0] = Math.min(min[0], x);
				min[1] = Math.min(min[1], y);
				min[2] = Math.min(min[2], z);
				max[0] = Math.max(max[0], x);
				max[1] = Math.max(max[1], y);
				max[2] = Math.max(max[2], z);
				blockCount++;
			},
			bounds?.enabled || this.hasOtherAir || this.hasOccupiedZero ? this : this.schematic,
			bounds
		);
		return blockCount ? { min, max, blockCount } : null;
	}
}
