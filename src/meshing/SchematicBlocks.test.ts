import { EventEmitter } from "node:events";
import * as THREE from "three";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import init, { SchematicWrapper } from "nucleation";
import { SchematicObject } from "../managers/SchematicObject";
import { SchematicRenderer } from "../SchematicRenderer";
import { SlicerOverlay } from "../ui/SlicerOverlay";
import { SchematicViewer } from "../viewer";
import { canMeshDenseVolume, fluidPaletteStates, SchematicBlocks } from "./SchematicBlocks";
import { buildSchematicFluidMeshes } from "./SchematicFluids";
import { disposeFluidMeshes } from "./WaterMesher";
import { extractVisibleGrid } from "./VisibleGrid";

vi.unmock("nucleation");
vi.mock("../workers/MeshBuilder.worker?worker&inline", () => ({ default: class {} }));
vi.mock("../workers/MeshBuilderWasm.worker?worker&inline", () => ({ default: class {} }));

const wrappers: SchematicWrapper[] = [];
const objects: SchematicObject[] = [];
const fluids: THREE.Mesh[] = [];

beforeAll(async () => {
	await init();
});

afterEach(async () => {
	await Promise.all(objects.splice(0).map((object) => object.dispose()));
	for (const wrapper of wrappers.splice(0)) wrapper.free();
	disposeFluidMeshes(fluids.splice(0));
	vi.restoreAllMocks();
});

function wrapper() {
	const handle = new SchematicWrapper();
	wrappers.push(handle);
	return handle;
}

function roundTrip(source: SchematicWrapper) {
	const result = wrapper();
	result.from_litematic(source.to_litematic());
	return result;
}

function readStates(source: SchematicBlocks) {
	const states = fluidPaletteStates(source.palette);
	const blocks = new Map<string, string>();
	source.forEachBlock((x, y, z, index) => blocks.set(`${x},${y},${z}`, states[index]));
	return blocks;
}

function scene() {
	const schematics = new Map<string, SchematicObject>();
	const renderer = {
		eventEmitter: new EventEmitter(),
		worldMeshBuilder: {},
		options: { chunkSideLength: 16 },
		invalidate: vi.fn(),
		schematicManager: {
			getAllSchematics: () => [...schematics.values()],
			getSchematic: (name: string) => schematics.get(name),
		},
		sceneManager: {
			add: vi.fn(),
			schematicRenderer: {
				options: {},
				invalidate: vi.fn(),
				schematicManager: { getSchematic: (name: string) => schematics.get(name) },
			},
		},
	} as unknown as SchematicRenderer;
	return {
		renderer,
		add(name: string, schematic: SchematicWrapper) {
			const object = new SchematicObject(renderer, name, schematic, { visible: false });
			schematics.set(name, object);
			objects.push(object);
			return object;
		},
	};
}

describe("real multi-region schematics", () => {
	it("keeps secondary blocks behind default-region air and picks one state for overlaps", () => {
		const original = wrapper();
		original.set_block(0, 0, 0, "minecraft:stone");
		original.set_block(2, 0, 0, "minecraft:stone");
		original.set_block_in_region("detail", 1, 0, 0, "minecraft:gold_block");
		original.set_block_in_region("detail", 2, 0, 0, "minecraft:gold_block");
		expect(original.get_block_string(1, 0, 0)).toBe("minecraft:air");

		for (const schematic of [original, roundTrip(original)]) {
			const source = new SchematicBlocks(schematic);
			const blocks = readStates(source);
			expect(blocks.size).toBe(3);
			expect(blocks.get("1,0,0")).toBe("minecraft:gold_block");
			expect(blocks.get("2,0,0")).toBe(schematic.get_block_string(2, 0, 0));

			const grid = extractVisibleGrid(source, source.palette, 3, 1, 1).grid;
			expect(source.palette[grid[1]].name).toBe("minecraft:gold_block");

			const viewer = Object.assign(Object.create(SchematicViewer.prototype), {
				source: { schematicWrapper: schematic },
			}) as SchematicViewer;
			expect(viewer.getMaterials().find(({ id }) => id === "minecraft:gold_block")?.count).toBe(
				[...blocks.values()].filter((state) => state === "minecraft:gold_block").length
			);
		}
	});

	it("only reads full states at ambiguous positions with different region palettes", () => {
		const schematic = wrapper();
		schematic.set_block_with_properties(0, 0, 0, "minecraft:oak_fence", {
			west: "true",
			north: "false",
			south: "true",
			waterlogged: "false",
			east: "true",
		});
		schematic.set_block(2, 0, 0, "minecraft:stone");
		schematic.set_block_in_region("detail", 0, 0, 0, "minecraft:gold_block");
		schematic.set_block_in_region("detail", 1, 0, 0, "minecraft:gold_block");
		schematic.set_block_in_region("distant", -17, 0, 0, "minecraft:diamond_block");
		const pointRead = vi.spyOn(schematic, "get_block_string");
		const richRead = vi.spyOn(schematic, "get_chunk_blocks");
		const states = readStates(new SchematicBlocks(schematic));
		expect(states.get("0,0,0")).toBe(
			"minecraft:oak_fence[east=true,north=false,south=true,waterlogged=false,west=true]"
		);
		expect(states.get("-17,0,0")).toBe("minecraft:diamond_block");
		expect(pointRead).toHaveBeenCalledWith(0, 0, 0);
		expect(richRead).toHaveBeenCalledExactlyOnceWith(1, 0, 0, 1, 1, 1);
	});

	it("deduplicates overlaps and fills holes using only shared palette indices", () => {
		const original = wrapper();
		original.set_block(0, 0, 0, "minecraft:stone");
		original.set_block(4, 0, 0, "minecraft:stone");
		original.set_block_in_region("detail", 1, 0, 0, "minecraft:stone");
		original.set_block_in_region("detail", 4, 0, 0, "minecraft:stone");
		const schematic = roundTrip(original);
		const richRead = vi.spyOn(schematic, "get_chunk_blocks");
		expect(readStates(new SchematicBlocks(schematic))).toEqual(
			new Map([
				["0,0,0", "minecraft:stone"],
				["1,0,0", "minecraft:stone"],
				["4,0,0", "minecraft:stone"],
			])
		);
		expect(richRead).not.toHaveBeenCalled();
	});

	it("excludes cave air and void air from occupied bounds after a litematic round trip", () => {
		const original = wrapper();
		original.set_block(0, 0, 0, "minecraft:stone");
		original.set_block_in_region("cave", 64, 15, 64, "minecraft:cave_air");
		original.set_block_in_region("void", -64, 10, -64, "minecraft:void_air");
		const schematic = roundTrip(original);
		const source = new SchematicBlocks(schematic);
		expect(source.readBounds()).toEqual({ min: [0, 0, 0], max: [0, 0, 0], blockCount: 1 });
		expect(readStates(source)).toEqual(new Map([["0,0,0", "minecraft:stone"]]));
	});

	it("meshes sparse fluids across tile boundaries and respects hidden neighbors", () => {
		const original = wrapper();
		original.set_block(30, 0, 0, "minecraft:stone");
		original.set_block(31, 0, 0, "minecraft:bubble_column[drag=true]");
		original.set_block(32, 0, 0, "minecraft:water[level=0]");
		original.set_block_in_region("distant", 4096, 255, 4096, "minecraft:gold_block");
		const flatten = vi.spyOn(original, "get_palette");
		const source = new SchematicBlocks(original);
		const size: [number, number, number] = [4067, 256, 4097];
		const textures = () => ({});
		expect(canMeshDenseVolume(size, 4)).toBe(false);
		const sparse = buildSchematicFluidMeshes(source, [30, 0, 0], size, {}, textures, 4);
		const dense = buildSchematicFluidMeshes(source, [30, 0, 0], [3, 1, 1], {}, textures);
		const clipped = buildSchematicFluidMeshes(
			source,
			[30, 0, 0],
			size,
			{ hiddenCells: new Set(["32,0,0"]) },
			textures,
			4
		);
		fluids.push(...sparse.meshes, ...dense.meshes, ...clipped.meshes);
		const indexCount = (meshes: THREE.Mesh[]) =>
			meshes.reduce((sum, mesh) => sum + mesh.geometry.index!.count, 0);
		expect(sparse.cells).toBe(2);
		expect(sparse.bubbleCells).toEqual([{ x: 31, y: 0, z: 0, downward: true }]);
		expect(indexCount(dense.meshes)).toBe(54);
		expect(indexCount(sparse.meshes)).toBe(indexCount(dense.meshes));
		expect(sparse.meshes[0].material).toBe(sparse.meshes[1].material);
		expect(flatten).not.toHaveBeenCalled();
		expect(clipped.cells).toBe(1);
		expect(indexCount(clipped.meshes)).toBe(30);
	});

	it("routes sparse multi-region GPU requests to the batched renderer before allocating a grid", async () => {
		const schematic = wrapper();
		schematic.set_block(0, 0, 0, "minecraft:stone");
		schematic.set_block_in_region("distant", 4096, 255, 4096, "minecraft:gold_block");
		const object = scene().add("sparse", schematic);
		const batched = vi.spyOn(object, "buildSchematicMeshesBatched").mockResolvedValue({
			meshes: [],
			chunkMap: new Map(),
		});
		const gpu = vi.spyOn(object as any, "getGpuMeshBuilder");

		await object.buildSchematicMeshes(object, undefined, "gpu-pull");
		expect(batched).toHaveBeenCalledOnce();
		expect(gpu).not.toHaveBeenCalled();
	});

	it("keeps the slicer and coordinate queries aligned with offset region bounds", async () => {
		const schematic = wrapper();
		schematic.set_block_in_region("first", 10, 2, -1, "minecraft:stone");
		schematic.set_block_in_region("second", 12, 2, -1, "minecraft:gold_block");
		const { renderer, add } = scene();
		const object = add("offset", schematic);
		const overlay = new SlicerOverlay(renderer, { debounceMs: 0, showHelperByDefault: false });
		try {
			expect(object.getDimensions()).toEqual([3, 1, 1]);
			expect(
				object
					.getAllBlocks()
					.map(({ x }) => x)
					.sort()
			).toEqual([10, 12]);
			expect(object.containsPosition(object.group.localToWorld(new THREE.Vector3(12, 2, -1)))).toBe(
				true
			);

			const [xMin, xMax] = document.querySelectorAll<HTMLInputElement>(".slicer-axis input");
			expect([xMin.min, xMin.value, xMax.max, xMax.value]).toEqual(["10", "10", "13", "13"]);
			xMax.value = "12";
			xMax.dispatchEvent(new Event("input"));
			await vi.waitFor(() => expect(object.renderingBounds.max.x).toBe(12));
			expect(object.renderingBounds.min.x).toBe(10);
			object.resetRenderingBounds();
			expect(object.renderingBounds.max.toArray()).toEqual([13, 3, 0]);
			expect(object.renderingBounds.min.toArray()).toEqual([10, 2, -1]);
		} finally {
			overlay.dispose();
		}
	});

	it("copies an offset source and refreshes public dimension queries without rebuilding", async () => {
		const input = wrapper();
		input.set_block_in_region("first", 10, 0, 0, "minecraft:stone");
		input.set_block_in_region("second", 12, 0, 0, "minecraft:gold_block");
		const output = wrapper();
		output.set_block(0, 0, 0, "minecraft:stone");
		output.set_block_in_region("detail", 2, 0, 0, "minecraft:iron_block");

		const { renderer, add } = scene();
		add("source", input);
		const target = add("target", output);
		const dimensions = () =>
			SchematicRenderer.prototype.getSchematicDimensions.call(renderer, "target");
		expect(dimensions()).toEqual([3, 1, 1]);
		const rebuild = vi.spyOn(target, "rebuildMesh");
		await target.copyRegionFromSchematic("source", undefined, undefined, [25, 0, 0]);
		expect(rebuild).not.toHaveBeenCalled();
		expect(output.get_block_string(25, 0, 0)).toBe("minecraft:stone");
		expect(output.get_block_string(27, 0, 0)).toBe("minecraft:gold_block");
		expect(dimensions()).toEqual([28, 1, 1]);
	});
});
