import type { SchematicWrapper } from "../nucleationExports";

export type BlockPosition = [number, number, number];
export type IndexedBlock = [number, number, number, number];
export type IndexedBlocks = Int32Array | Uint32Array | IndexedBlock[];
export type BlockBounds = { min: BlockPosition; max: BlockPosition };

export interface PaletteEntry {
	name?: string;
	Name?: string;
	properties?: Record<string, string>;
	Properties?: Record<string, string>;
}

function paletteState(entry: PaletteEntry): string {
	const name = entry.name || entry.Name || "";
	const props = entry.properties || entry.Properties || {};
	const keys = Object.keys(props).sort();
	return keys.length ? `${name}[${keys.map((key) => `${key}=${props[key]}`).join(",")}]` : name;
}

export function fluidPaletteStates(palette: readonly PaletteEntry[]): string[] {
	return palette.map(paletteState);
}

/** A dense grid is fast for compact builds. Bound its memory and the work spent scanning air. */
export function canMeshDenseVolume([x, y, z]: BlockPosition, occupied: number): boolean {
	const cells = x * y * z;
	return cells <= 16 * 1024 * 1024 && cells <= Math.max(64 ** 3, occupied * 16);
}

type Region = { bounds?: BlockBounds; indices: Int32Array };
const AIR = -1;
const UNRESOLVED = -2;

type ReadBlock = (x: number, y: number, z: number, index: number) => void;

export const isAirBlock = (name: string) => /^(?:minecraft:)?(?:air|cave_air|void_air)$/.test(name);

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
	private readonly hasOtherAir = false;

	constructor(private readonly schematic: SchematicWrapper) {
		const palettes = schematic.get_all_palettes?.();
		const multiRegion = (schematic.get_region_names?.().length ?? 0) > 1;
		if (!multiRegion) {
			this.palette = palettes?.default ?? schematic.get_palette();
			return;
		}

		// Merge only the palettes. WASM's get_palette() can flatten the regions
		// first, which allocates across the gap between disjoint regions.
		this.palette = [];
		const indices = new Map<string, number>();
		this.indices = indices;
		let hasOtherAir = false;
		const translations = new Map<string, Int32Array>();
		const region = (palette: PaletteEntry[], bounds?: BlockBounds): Region => {
			const table = Int32Array.from(palette, (entry) => {
				const name = entry.name ?? entry.Name ?? "";
				if (isAirBlock(name)) {
					if (name !== "minecraft:air") hasOtherAir = true;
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
			if (shared) return { bounds, indices: shared };
			translations.set(key, table);
			return { bounds, indices: table };
		};
		this.regions = [];
		// Preserve air at zero for the renderer's dense grid and palette consumers.
		this.palette.push({ name: "minecraft:air" });
		// The default region isn't exposed via get_region_bounding_box. Its tight
		// bounds are sufficient because padding must never mask other regions.
		const min = schematic.get_tight_bounds_min();
		const max = schematic.get_tight_bounds_max();
		if (min && max)
			this.regions.push(region(palettes.default, { min: position(min), max: position(max) }));
		for (const name of Object.keys(palettes.regions).sort())
			this.regions.push(
				region(palettes.regions[name], schematic.get_region_bounding_box(name) ?? undefined)
			);
		this.hasOtherAir = hasOtherAir;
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
			const index = sameTable ? undefined : this.readPointIndex(bx, by, bz);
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
		const state = this.schematic.get_block_string(x, y, z);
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

	create_lazy_chunk_iterator(...args: Parameters<SchematicWrapper["create_lazy_chunk_iterator"]>) {
		const iterator = this.schematic.create_lazy_chunk_iterator(...args);
		if (!this.regions) return iterator;
		const [w, h, d] = args;
		return {
			has_next: () => iterator.has_next(),
			total_chunks: () => iterator.total_chunks(),
			next: () => {
				const chunk = iterator.next();
				if (!chunk || !chunk.blocks.length) return chunk;
				const origin: BlockPosition = [chunk.chunk_x * w, chunk.chunk_y * h, chunk.chunk_z * d];
				return { ...chunk, blocks: this.readChunk(origin, [w, h, d], chunk.blocks) };
			},
			free: () => iterator.free(),
		};
	}

	forEachBlock(
		read: ReadBlock,
		source: Pick<SchematicBlocks, "create_lazy_chunk_iterator"> = this
	): void {
		const iterator = source.create_lazy_chunk_iterator(16, 16, 16, "bottom_up", 0, 0, 0);
		try {
			while (iterator.has_next()) {
				const blocks = iterator.next()?.blocks;
				if (blocks) forEachIndexedBlock(blocks, read);
			}
		} finally {
			iterator.free();
		}
	}

	readBounds(): (BlockBounds & { blockCount: number }) | null {
		const min: BlockPosition = [Infinity, Infinity, Infinity];
		const max: BlockPosition = [-Infinity, -Infinity, -Infinity];
		let blockCount = 0;
		// The sparse WASM iterator already skips minecraft:air. Use its indices
		// directly unless we need to filter other air variants by region palette.
		this.forEachBlock(
			(x, y, z) => {
				min[0] = Math.min(min[0], x);
				min[1] = Math.min(min[1], y);
				min[2] = Math.min(min[2], z);
				max[0] = Math.max(max[0], x);
				max[1] = Math.max(max[1], y);
				max[2] = Math.max(max[2], z);
				blockCount++;
			},
			this.hasOtherAir ? this : this.schematic
		);
		return blockCount ? { min, max, blockCount } : null;
	}
}
