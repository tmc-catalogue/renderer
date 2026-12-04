import type { SchematicWrapper } from "../nucleationExports";
import { fluidPaletteStates, type PaletteEntry } from "./FluidStateLookup";

export type BlockPosition = [number, number, number];
export type IndexedBlock = [number, number, number, number];
type IndexedBlocks = Int32Array | Uint32Array | IndexedBlock[];

export function hasMultipleRegions(schematic: SchematicWrapper): boolean {
	return (schematic.get_region_names?.().length ?? 0) > 1;
}

/** Nucleation's indexed reads return region-local indices without identifying the
 * region of each block. Keep its sparse coordinate stream and resolve multi-region
 * cells by position against a single renderer palette. */
export class SchematicBlocks {
	readonly palette: PaletteEntry[];
	private readonly indices?: Map<string, number>;

	constructor(private readonly schematic: SchematicWrapper) {
		const multiRegion = hasMultipleRegions(schematic);
		this.palette = multiRegion
			? schematic.get_palette()
			: (schematic.get_all_palettes?.().default ?? schematic.get_palette());
		if (multiRegion)
			this.indices = new Map(fluidPaletteStates(this.palette).map((state, i) => [state, i]));
	}

	remap(blocks: IndexedBlock[]): IndexedBlock[];
	remap(blocks: Int32Array | Uint32Array): Int32Array;
	remap(blocks: IndexedBlocks): Int32Array | IndexedBlock[];
	remap(blocks: IndexedBlocks): Int32Array | IndexedBlock[] {
		const indices = this.indices;
		if (!indices) return blocks instanceof Uint32Array ? Int32Array.from(blocks) : blocks;
		// Overlapping regions can supply the same coordinate more than once.
		const seen = new Set<string>();
		const resolve = (x: number, y: number, z: number) => {
			const key = `${x},${y},${z}`;
			if (seen.has(key)) return;
			seen.add(key);
			return indices.get(this.schematic.get_block_string(x, y, z) ?? "");
		};
		if (Array.isArray(blocks)) {
			const result: IndexedBlock[] = [];
			for (const [x, y, z] of blocks) {
				const index = resolve(x, y, z);
				if (index !== undefined) result.push([x, y, z, index]);
			}
			return result;
		}
		const result = new Int32Array(blocks.length);
		let size = 0;
		for (let i = 0; i < blocks.length; i += 4) {
			const x = blocks[i],
				y = blocks[i + 1],
				z = blocks[i + 2];
			const index = resolve(x, y, z);
			if (index === undefined) continue;
			result[size++] = x;
			result[size++] = y;
			result[size++] = z;
			result[size++] = index;
		}
		return result.subarray(0, size);
	}

	create_lazy_chunk_iterator(...args: Parameters<SchematicWrapper["create_lazy_chunk_iterator"]>) {
		const iterator = this.schematic.create_lazy_chunk_iterator(...args);
		if (!this.indices) return iterator;
		return {
			has_next: () => iterator.has_next(),
			total_chunks: () => iterator.total_chunks(),
			next: () => {
				const chunk = iterator.next();
				return chunk ? { ...chunk, blocks: this.remap(chunk.blocks) } : chunk;
			},
			free: () => iterator.free(),
		};
	}
}

/** The wrapper's tight bounds describe one region. The sparse iterator covers
 * every region and excludes empty cells, including padding in the file. */
export function readMultiRegionBounds(schematic: SchematicWrapper): {
	min: BlockPosition;
	max: BlockPosition;
} | null {
	const min: BlockPosition = [Infinity, Infinity, Infinity];
	const max: BlockPosition = [-Infinity, -Infinity, -Infinity];
	const include = (x: number, y: number, z: number) => {
		min[0] = Math.min(min[0], x);
		min[1] = Math.min(min[1], y);
		min[2] = Math.min(min[2], z);
		max[0] = Math.max(max[0], x);
		max[1] = Math.max(max[1], y);
		max[2] = Math.max(max[2], z);
	};
	const iterator = schematic.create_lazy_chunk_iterator(16, 16, 16, "bottom_up", 0, 0, 0);
	try {
		while (iterator.has_next()) {
			const blocks: IndexedBlocks | undefined = iterator.next()?.blocks;
			if (!blocks) continue;
			if (Array.isArray(blocks)) {
				for (const [x, y, z] of blocks) include(x, y, z);
			} else {
				for (let i = 0; i < blocks.length; i += 4) include(blocks[i], blocks[i + 1], blocks[i + 2]);
			}
		}
	} finally {
		iterator.free();
	}
	return Number.isFinite(min[0]) ? { min, max } : null;
}
