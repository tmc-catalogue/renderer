import type { FluidStateFilter } from "./FluidStateLookup";
import type { BlockPosition } from "./SchematicBlocks";

/** Extract the same half-open, cell-aligned volume used by the surface passes.
 * Zero is reserved by the GPU mesher; remap palette indices if zero isn't air. */
export function extractVisibleGrid(
	schematic: { create_lazy_chunk_iterator: (...args: any[]) => any },
	palette: ReadonlyArray<{ name?: string; Name?: string }>,
	sx: number,
	sy: number,
	sz: number,
	{ bounds, hiddenCells }: FluidStateFilter = {},
	[ox, oy, oz]: BlockPosition = [0, 0, 0]
): { grid: Uint32Array; indexOffset: number } {
	const excluded = new Set<number>();
	palette.forEach((entry, i) => {
		if (
			/^(?:minecraft:)?(?:air|cave_air|void_air|water|lava|bubble_column)$/.test(
				entry.name || entry.Name || ""
			)
		)
			excluded.add(i);
	});
	const indexOffset = excluded.has(0) ? 0 : 1;
	const grid = new Uint32Array(sx * sy * sz);
	const minX = bounds?.enabled ? Math.max(ox, bounds.min.x) : ox;
	const minY = bounds?.enabled ? Math.max(oy, bounds.min.y) : oy;
	const minZ = bounds?.enabled ? Math.max(oz, bounds.min.z) : oz;
	const maxX = bounds?.enabled ? Math.min(ox + sx, bounds.max.x) : ox + sx;
	const maxY = bounds?.enabled ? Math.min(oy + sy, bounds.max.y) : oy + sy;
	const maxZ = bounds?.enabled ? Math.min(oz + sz, bounds.max.z) : oz + sz;
	const put = (x: number, y: number, z: number, p: number) => {
		if (!excluded.has(p) && x >= minX && y >= minY && z >= minZ && x < maxX && y < maxY && z < maxZ)
			grid[((y - oy) * sz + (z - oz)) * sx + (x - ox)] = p + indexOffset;
	};
	const iterator = schematic.create_lazy_chunk_iterator(16, 16, 16, "bottom_up", 0, 0, 0, bounds);
	try {
		while (iterator.has_next()) {
			const blocks = iterator.next()?.blocks;
			if (blocks instanceof Int32Array || blocks instanceof Uint32Array) {
				for (let i = 0; i + 3 < blocks.length; i += 4)
					put(blocks[i], blocks[i + 1], blocks[i + 2], blocks[i + 3]);
			} else if (blocks) {
				for (const [x, y, z, p] of blocks) put(x, y, z, p);
			}
		}
	} finally {
		iterator.free?.();
	}
	// Sparse edits: avoid building a string key for every cell of a large volume.
	for (const key of hiddenCells ?? []) {
		const [wx, wy, wz] = key.split(",").map(Number);
		const x = wx - ox,
			y = wy - oy,
			z = wz - oz;
		if (x >= 0 && y >= 0 && z >= 0 && x < sx && y < sy && z < sz) grid[(y * sz + z) * sx + x] = 0;
	}
	return { grid, indexOffset };
}
