import { describe, expect, it, vi } from "vitest";
import type { SchematicWrapper } from "../nucleationExports";
import { createFluidStateLookup, fluidPaletteStates, type PaletteEntry } from "./FluidStateLookup";
import { SchematicBlocks, readMultiRegionBounds } from "./SchematicBlocks";
import { readSurfaceIndex } from "./SurfaceIndex";
import { extractVisibleGrid } from "./VisibleGrid";

const pane = "minecraft:white_stained_glass_pane";
const obsidian = "minecraft:obsidian";
const sourcePalette: PaletteEntry[] = [
	{ name: "minecraft:air" },
	{ name: pane },
	{ name: obsidian },
	{ name: "minecraft:nether_portal", properties: { axis: "z" } },
	{ name: "minecraft:lava", properties: { level: "0" } },
];

function fixture(multiRegion: boolean) {
	const first = new Int32Array([-16, -3, 8, 1]);
	const second = [
		[-15, 1, 8, 1],
		[-14, 1, 8, 2],
		[-13, 1, 8, 3],
	];
	const free = vi.fn();
	const states = fluidPaletteStates(sourcePalette);
	const get_block_string = vi.fn((x: number) => states[x + 17]);
	const wrapper = {
		get_region_names: () => (multiRegion ? ["one", "two"] : ["one"]),
		get_all_palettes: () => ({ default: sourcePalette.slice(0, 2) }),
		get_palette: () => sourcePalette,
		get_block_string,
		create_lazy_chunk_iterator: () => {
			const chunks = [first, second].map((blocks) => ({ blocks }));
			return {
				has_next: () => chunks.length > 0,
				next: () => chunks.shift(),
				total_chunks: () => 2,
				free,
			};
		},
	} as unknown as SchematicWrapper;
	return { wrapper, first, free, get_block_string };
}

describe("multi-region schematic block reads", () => {
	it("uses full states for repeated local indices and includes outlying regions", async () => {
		const { wrapper, free } = fixture(true);
		const source = new SchematicBlocks(wrapper);
		const bounds = readMultiRegionBounds(wrapper)!;
		expect(bounds).toEqual({ min: [-16, -3, 8], max: [-13, 1, 8] });
		const states = fluidPaletteStates(source.palette);
		expect(
			source.remap([
				[-15, 1, 8, 1],
				[-15, 1, 8, 4],
			])
		).toEqual([[-15, 1, 8, 2]]);

		const surfaces = await readSurfaceIndex(source, states, {});
		expect(surfaces.getBlock(-16, -3, 8)).toBe(pane);
		expect(surfaces.getBlock(-15, 1, 8)).toBe("");
		expect(surfaces.getBlock(-14, 1, 8)).toBe("minecraft:nether_portal[axis=z]");

		const fluids = createFluidStateLookup(source, states, 4, 5, 1, {}, bounds.min);
		expect(fluids(1, 4, 0)).toBe(obsidian);
		expect(fluids(3, 4, 0)).toBe("minecraft:lava[level=0]");

		const { grid } = extractVisibleGrid(source, source.palette, 4, 5, 1, {}, bounds.min);
		expect(grid[0]).toBe(1);
		expect(grid.slice(16)).toEqual(new Uint32Array([0, 2, 3, 0]));
		expect(free).toHaveBeenCalledTimes(4);
	});

	it("preserves the indexed fast path for single-region schematics", () => {
		const { wrapper, first, get_block_string } = fixture(false);
		const source = new SchematicBlocks(wrapper);
		const iterator = source.create_lazy_chunk_iterator(16, 16, 16, "bottom_up", 0, 0, 0);
		expect(source.palette).toEqual(sourcePalette.slice(0, 2));
		expect(iterator.next()?.blocks).toBe(first);
		expect(get_block_string).not.toHaveBeenCalled();
		iterator.free();
	});
});
