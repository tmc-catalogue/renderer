import {
	forEachIndexedBlock,
	type BlockPosition,
	type IndexedBlocks,
	type SchematicBlocks,
} from "./SchematicBlocks";

import type { GetBlock } from "./WaterMesher";

export { fluidPaletteStates } from "./SchematicBlocks";

export interface FluidStateFilter {
	bounds?: {
		enabled?: boolean;
		min: { x: number; y: number; z: number };
		max: { x: number; y: number; z: number };
	};
	hiddenCells?: ReadonlySet<string>;
}

type ReadCells = (read: (x: number, y: number, z: number, index: number) => void) => void;

/** Build the fluid scan's lookup with chunk-level WASM calls. */
export function createFluidStateLookup(
	schematic: Pick<SchematicBlocks, "create_lazy_chunk_iterator">,
	states: readonly string[],
	sx: number,
	sy: number,
	sz: number,
	filter: FluidStateFilter = {},
	origin: BlockPosition = [0, 0, 0]
): GetBlock {
	return buildFluidStateLookup(states, [sx, sy, sz], filter, origin, (read) => {
		const iterator = schematic.create_lazy_chunk_iterator(
			16,
			16,
			16,
			"bottom_up",
			0,
			0,
			0,
			filter.bounds
		);
		try {
			while (iterator.has_next()) {
				const blocks = iterator.next()?.blocks;
				if (blocks) forEachIndexedBlock(blocks, read);
			}
		} finally {
			iterator.free();
		}
	});
}

export function createFluidTileLookup(
	blocks: IndexedBlocks,
	states: readonly string[],
	size: BlockPosition,
	filter: FluidStateFilter,
	origin: BlockPosition
): GetBlock {
	const { bounds, hiddenCells } = filter;
	return buildFluidStateLookup(states, size, { bounds }, origin, (read) => {
		if (!hiddenCells?.size) {
			forEachIndexedBlock(blocks, read);
		} else {
			forEachIndexedBlock(blocks, (x, y, z, index) => {
				if (!hiddenCells.has(`${x},${y},${z}`)) read(x, y, z, index);
			});
		}
	});
}

function buildFluidStateLookup(
	states: readonly string[],
	[sx, sy, sz]: BlockPosition,
	{ bounds, hiddenCells }: FluidStateFilter,
	[ox, oy, oz]: BlockPosition,
	populate: ReadCells
): GetBlock {
	// Zero means missing/air, independently of where air appears in the palette.
	// Most palettes fit in one or two bytes per cell; large palettes retain full indices.
	const Grid = states.length < 256 ? Uint8Array : states.length < 65536 ? Uint16Array : Uint32Array;
	const grid = new Grid(sx * sy * sz);
	const inside = (x: number, y: number, z: number) =>
		x >= 0 && y >= 0 && z >= 0 && x < sx && y < sy && z < sz;
	const put = (x: number, y: number, z: number, index: number) => {
		if (index < 0 || index >= states.length) return;
		if (
			bounds?.enabled &&
			(x < bounds.min.x ||
				y < bounds.min.y ||
				z < bounds.min.z ||
				x >= bounds.max.x ||
				y >= bounds.max.y ||
				z >= bounds.max.z)
		)
			return;
		const gx = x - ox,
			gy = y - oy,
			gz = z - oz;
		if (inside(gx, gy, gz)) grid[(gy * sz + gz) * sx + gx] = index + 1;
	};
	populate(put);
	// Filter hidden cells once, instead of allocating a coordinate string per scanned cell.
	for (const cell of hiddenCells ?? []) {
		const [x, y, z] = cell.split(",").map(Number);
		if (inside(x - ox, y - oy, z - oz)) grid[((y - oy) * sz + (z - oz)) * sx + (x - ox)] = 0;
	}
	return (x, y, z) => (inside(x, y, z) ? states[grid[(y * sz + z) * sx + x] - 1] || "" : "");
}
