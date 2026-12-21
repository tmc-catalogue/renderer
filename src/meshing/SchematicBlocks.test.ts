import { EventEmitter } from "node:events";
import { readFileSync } from "node:fs";
import * as THREE from "three";
import { afterEach, assert, beforeAll, describe, expect, it, vi } from "vitest";
import init, { SchematicWrapper } from "nucleation";
import { SchematicObject } from "../managers/SchematicObject";
import { SchematicManager } from "../managers/SchematicManager";
import { SchematicRenderer } from "../SchematicRenderer";
import { SlicerOverlay } from "../ui/SlicerOverlay";
import { SchematicViewer } from "../viewer";
import { WorldMeshBuilder } from "../WorldMeshBuilder";
import { nativeLoadRevision } from "./RegionOrder";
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
	const rendererStub = {
		eventEmitter: new EventEmitter(),
		worldMeshBuilder: {
			precomputePaletteGeometries: vi.fn(),
			processChunksBatched: vi.fn(async () => []),
			buildSignMeshes: vi.fn(async () => []),
		},
		cubane: { getAssetLoader: () => ({ getFluidTextures: () => ({}) }) },
		options: { chunkSideLength: 16, meshBuildingMode: "batched" },
		invalidate: vi.fn(),
		schematicManager: {
			getAllSchematics: () => [...schematics.values()],
			getSchematic: (name: string) => schematics.get(name),
			addSchematic: (object: SchematicObject) => {
				schematics.set(object.name, object);
				objects.push(object);
			},
			removeSchematic: async (name: string) => {
				await schematics.get(name)?.dispose();
				schematics.delete(name);
			},
		},
		sceneManager: {
			add: vi.fn(),
			scene: new THREE.Scene(),
			schematicRenderer: {
				options: {},
				invalidate: vi.fn(),
				schematicManager: { getSchematic: (name: string) => schematics.get(name) },
			},
		},
	};
	const renderer = rendererStub as unknown as SchematicRenderer &
		Pick<typeof rendererStub, "schematicManager" | "worldMeshBuilder">;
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

	it("renders occupied palette index zero in detached regions and resolves duplicate air slots", () => {
		const sparse = wrapper();
		sparse.from_litematic(readFileSync("test/fixtures/occupied-zero-palette.litematic"));
		const sparseBlocks = new SchematicBlocks(sparse);
		expect(sparseBlocks.readBounds()?.blockCount).toBe(3);
		expect(readStates(sparseBlocks).get("33,0,0")).toBe("minecraft:water");

		const duplicate = wrapper();
		duplicate.from_litematic(readFileSync("test/fixtures/duplicate-air-palette.litematic"));
		const blocks = new SchematicBlocks(duplicate);
		expect(duplicate.get_chunk_blocks_indices(1, 0, 0, 1, 1, 1)).toHaveLength(2);
		expect(blocks.readState(1, 0, 0)).toBe("minecraft:water");
		expect(readStates(blocks).get("1,0,0")).toBe("minecraft:water");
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

		for (const build of [object.buildSchematicMeshesGpu, object.buildSchematicMeshesGpuPull])
			await build.call(object, object);
		expect(batched).toHaveBeenCalledTimes(3);
		expect(gpu).not.toHaveBeenCalled();
		expect(object.gpuBuilt).toBe(false);
	});

	it("makes a distant empty build with unused fluid palette entries a zero-volume build", async () => {
		const schematic = wrapper();
		schematic.set_block_in_region("high", 512, 512, 512, "minecraft:water");
		schematic.set_block_in_region("high", 512, 512, 512, "minecraft:cave_air");
		schematic.set_block_in_region("low", -512, -512, -512, "minecraft:void_air");
		expect(schematic.get_palette_from_region("high")).toContainEqual(
			expect.objectContaining({ name: "minecraft:water" })
		);
		const object = scene().add("empty", schematic);
		expect(object.getDimensions()).toEqual([0, 0, 0]);
		expect(object.getTightBounds()).toBeNull();
		const getTextures = vi.fn(() => ({}));
		const readChunk = vi.spyOn(schematic, "get_chunk_blocks_indices");
		const build = await (object as any).buildFluidSurface(object);
		expect(build).toEqual([]);
		expect(
			buildSchematicFluidMeshes(
				new SchematicBlocks(schematic),
				[0, 0, 0],
				[1025, 1025, 1025],
				{},
				getTextures,
				0
			).meshes
		).toEqual([]);
		expect(getTextures).not.toHaveBeenCalled();
		expect(readChunk).not.toHaveBeenCalled();
	});

	it("rechecks sparse bounds at every direct GPU entry after an initially empty wrapper is edited", async () => {
		const schematic = wrapper();
		const { add } = scene();
		const object = add("native mutations", schematic);
		const driver = add("driver", wrapper());
		const batched = vi.spyOn(driver, "buildSchematicMeshesBatched").mockResolvedValue({
			meshes: [],
			chunkMap: new Map(),
		});
		const gpu = vi.spyOn(driver as any, "getGpuMeshBuilder");
		schematic.set_block_in_region("near", 0, 0, 0, "minecraft:stone");
		schematic.set_block_in_region("far", 4096, 4096, 4096, "minecraft:water");
		await driver.buildSchematicMeshesGpu(object);
		await driver.buildSchematicMeshesGpuPull(object);
		await driver.buildSchematicMeshes(object, undefined, "gpu-pull");
		expect(batched).toHaveBeenCalledTimes(3);
		expect(gpu).not.toHaveBeenCalled();
	});

	it("uses live fluid bounds when dispatching a CPU build after a native edit", async () => {
		const schematic = wrapper();
		schematic.set_block(0, 0, 0, "minecraft:stone");
		const object = scene().add("CPU update", schematic);
		schematic.set_block_in_region("water", 32, 0, 0, "minecraft:water");
		for (const build of [
			() => object.buildSchematicMeshesBatched(object),
			() => object.buildSchematicMeshes(object, undefined, "batched"),
		]) {
			const { meshes } = await build();
			const water = meshes.filter((mesh) => mesh.userData.fluidMesh) as THREE.Mesh[];
			expect(water).toHaveLength(1);
			fluids.push(...water);
		}
	});

	it("unloads a partially uploaded batch when the next frame is suspended", async () => {
		vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
		let frame = 0;
		const cancel = vi.fn();
		vi.stubGlobal("requestAnimationFrame", () => ++frame);
		vi.stubGlobal("cancelAnimationFrame", cancel);
		try {
			const schematic = wrapper();
			schematic.set_block(0, 0, 0, "minecraft:stone");
			const { renderer } = scene();
			const meshes = Array.from({ length: 8 }, () => new THREE.Mesh());
			const releases = meshes.map((mesh) => vi.spyOn(mesh.geometry, "dispose"));
			const builder: WorldMeshBuilder = renderer.worldMeshBuilder;
			vi.spyOn(builder, "processChunksBatched").mockResolvedValue(meshes);
			const object = new SchematicObject(renderer, "partial upload", schematic, { visible: true });
			objects.push(object);
			await vi.advanceTimersByTimeAsync(0);
			expect(object.group.children).toHaveLength(2);
			const uploadFrame = frame;
			const unload = object.dispose();
			await vi.advanceTimersByTimeAsync(50);
			await unload;
			expect(frame).toBe(uploadFrame);
			expect(cancel).toHaveBeenCalledWith(uploadFrame);
			expect(object.group.children).toHaveLength(0);
			for (const release of releases) expect(release).toHaveBeenCalledOnce();
		} finally {
			vi.unstubAllGlobals();
			vi.useRealTimers();
		}
	});

	it("cancels pending batched render completion events when the schematic is disposed", async () => {
		vi.useFakeTimers();
		const onComplete = vi.fn();
		window.addEventListener("schematicRenderComplete", onComplete);
		try {
			const schematic = wrapper();
			schematic.set_block(0, 0, 0, "minecraft:stone");
			const object = scene().add("batched completion", schematic);

			await object.buildSchematicMeshesBatched(object);
			await vi.advanceTimersByTimeAsync(99);
			expect(onComplete).not.toHaveBeenCalled();
			await vi.advanceTimersByTimeAsync(1);
			expect(onComplete).toHaveBeenCalledExactlyOnceWith(
				expect.objectContaining({
					detail: expect.objectContaining({ schematicId: object.id, batched: true }),
				})
			);

			await object.buildSchematicMeshesBatched(object);
			await object.buildSchematicMeshesBatched(object);
			await object.dispose();
			await vi.advanceTimersByTimeAsync(100);
			expect(onComplete).toHaveBeenCalledTimes(1);
		} finally {
			window.removeEventListener("schematicRenderComplete", onComplete);
			vi.useRealTimers();
		}
	});

	it("reads a broad clip through the typed iterator and still filters its boundary cells", () => {
		const schematic = wrapper();
		schematic.set_block(0, 0, 0, "minecraft:stone");
		schematic.set_block(0, 1, 0, "minecraft:stone");
		schematic.set_block(0, 2, 0, "minecraft:stone");
		schematic.set_block_in_region("detail", 3, 0, 0, "minecraft:glass");
		const source = new SchematicBlocks(schematic);
		const typed = vi.spyOn(schematic, "create_lazy_chunk_iterator");
		const tuples = vi.spyOn(schematic, "get_chunk_blocks_indices");
		const actual: number[] = [];
		source.forEachBlock((_x, y) => actual.push(y), source, {
			enabled: true,
			min: { x: 0, y: 0, z: 0 },
			max: { x: 4, y: 2, z: 1 },
		});
		expect(actual.sort()).toEqual([0, 0, 1]);
		expect(typed).toHaveBeenCalledOnce();
		expect(tuples).not.toHaveBeenCalled();
	});

	it("enumerates a litematic region whose name is inherited by JavaScript objects", () => {
		const original = wrapper();
		original.set_block(0, 0, 0, "minecraft:stone");
		original.set_block_in_region("__proto__", -3, 0, 0, "minecraft:water");
		original.set_block_in_region("constructor", 8, 0, 0, "minecraft:gold_block");
		for (const schematic of [original, roundTrip(original)]) {
			expect(readStates(new SchematicBlocks(schematic))).toEqual(
				new Map([
					["-3,0,0", "minecraft:water"],
					["0,0,0", "minecraft:stone"],
					["8,0,0", "minecraft:gold_block"],
				])
			);
		}
	});

	it("reads direct native edits immediately and invalidates meshing bounds on updateMesh", async () => {
		const schematic = wrapper();
		schematic.set_block(0, 0, 0, "minecraft:stone");
		const { add } = scene();
		const object = add("mutated", schematic);
		schematic.set_block_in_region("far", 23, -4, 5, "minecraft:water");
		expect(object.getDimensions()).toEqual([24, 5, 6]);
		expect(object.getFullRenderingBounds()).toEqual({ min: [0, -4, 0], max: [24, 1, 6] });
		object.visible = true;
		await object.updateMesh();
		expect((await object.getMeshes()).filter((mesh) => mesh.userData.fluidMesh)).toHaveLength(1);
		object.visible = false;
		schematic.set_block_in_region("far", 23, -4, 5, "minecraft:void_air");
		expect(object.getTightBounds()).toEqual({ min: [0, 0, 0], max: [0, 0, 0] });
	});

	it("uses cached occupied bounds for camera framing and a single live read for the public world box", () => {
		const schematic = wrapper();
		schematic.set_block(0, 0, 0, "minecraft:stone");
		schematic.set_block_in_region("far", 128, 2, 3, "minecraft:gold_block");
		const object = scene().add("camera", schematic);
		const iterator = vi.spyOn(schematic, "create_lazy_chunk_iterator");
		const manager = Object.assign(Object.create(SchematicManager.prototype), {
			schematics: new Map([[object.name, object]]),
		}) as SchematicManager;
		const global = manager.getGlobalTightWorldBox();
		expect(iterator).not.toHaveBeenCalled();
		expect(global?.equals(object.getTightWorldBox())).toBe(true);
		expect(iterator).toHaveBeenCalledOnce();
	});

	it("refreshes cached bounds after a native reload before any snapshot edits", async () => {
		const schematic = wrapper();
		schematic.set_block(0, 0, 0, "minecraft:stone");
		schematic.set_block_in_region("Detail", 2, 1, 1, "minecraft:gold_block");
		const object = scene().add("reload before edits", schematic);
		object.visible = true;
		await object.updateMesh();
		expect(object.getTightBounds(true)?.max).toEqual([2, 1, 1]);
		expect(object.hasOutdatedMeshes).toBe(false);
		const revision = object.schematicRevision;
		const replacement = wrapper();
		replacement.set_block(0, 0, 0, "minecraft:stone");
		replacement.set_block_in_region("Detail", 128, 1, 1, "minecraft:gold_block");
		schematic.from_litematic(replacement.to_litematic());
		expect(object.schematicRevision).toBeGreaterThan(revision);
		expect(object.getTightBounds(true)?.max).toEqual([128, 1, 1]);
		expect(object.hasOutdatedMeshes).toBe(true);
	});

	it("counts the actual occupancy of a wide sparse layer before choosing dense GPU and fluid paths", async () => {
		const schematic = wrapper();
		for (let y = 0; y < 17; y++)
			for (let z = 0; z < 32; z++)
				for (let x = 0; x < 32; x++) schematic.set_block(x, y, z, "minecraft:stone");
		schematic.set_block_in_region("water near", 0, 100, 0, "minecraft:water");
		schematic.set_block_in_region("water far", 512, 100, 512, "minecraft:water");
		const object = scene().add("sparse layer", schematic);
		object.renderingBounds.enabled = true;
		object.renderingBounds.min.set(0, 100, 0);
		object.renderingBounds.max.set(513, 101, 513);
		expect((object as any).getVisibleGridVolume()).toMatchObject({
			size: [513, 1, 513],
			occupied: 2,
		});
		const batched = vi
			.spyOn(object, "buildSchematicMeshesBatched")
			.mockResolvedValue({ meshes: [], chunkMap: new Map() });
		await object.buildSchematicMeshesGpuPull(object);
		expect(batched).toHaveBeenCalledOnce();
		const waterMeshes = await (object as any).buildFluidSurface(object);
		expect(waterMeshes).toHaveLength(2);
		fluids.push(...waterMeshes);
	});

	it("copies far-apart native regions without filling the gap and preserves states and typed NBT", async () => {
		const input = wrapper();
		input.set_block(0, 0, 0, "minecraft:chest[facing=east,type=single,waterlogged=true]");
		input.setBlockEntity(
			0,
			0,
			0,
			"minecraft:chest",
			'{CustomName:"Sparse source",Probe:9007199254740993L}'
		);
		input.addEntityFromSnbt(
			'{id:"minecraft:armor_stand",Pos:[0.5d,0.5d,0.5d],Probe:9007199254740993L}'
		);
		input.set_block_in_region("far", 4096, 255, 4096, "minecraft:water");
		const output = wrapper();
		output.set_block(2048, 120, 2048, "minecraft:gold_block");
		output.setSourceDataVersion(3953);
		const nativeCopy = vi.spyOn(output, "copy_region");
		const { add } = scene();
		add("source", input);
		const target = add("target", output);
		await target.copyRegionFromSchematic("source", undefined, undefined, [10, 5, 20]);
		expect(nativeCopy).not.toHaveBeenCalled();
		expect(target.getBlock([2048, 120, 2048])).toBe("minecraft:gold_block");
		expect(target.getBlock([4106, 260, 4116])).toBe("minecraft:water");
		expect(new SchematicBlocks(output).readState(10, 5, 20)).toContain("waterlogged=true");
		expect(output.getBlockEntitySnbt(10, 5, 20)).toContain("9007199254740993");
		expect(output.getEntitiesSnbt().join()).toContain("9007199254740993");
		expect(output.get_entities()[0].position).toEqual([10.5, 5.5, 20.5]);
		expect(output.getSourceDataVersion()).toBe(3953);
		expect(output.get_region_names()).toHaveLength(3);
		for (const name of output.get_region_names().slice(1)) {
			const { min, max } = output.get_region_bounding_box(name);
			expect(min).toEqual(max);
		}
		await target.copyRegionFromSchematic(
			"target",
			[10, 5, 20],
			[10, 5, 20],
			[11, 5, 20],
			["minecraft:chest[waterlogged=true,facing=east,type=single]"]
		);
		expect(target.getBlock([11, 5, 20])).toBe("minecraft:air");
		expect(output.getBlockEntitySnbt(11, 5, 20)).toContain("9007199254740993");
	});

	it("uses native copy for bounded single-region writes and preserves hidden layers during solid paste", async () => {
		const { add } = scene();
		const source = wrapper();
		source.set_block(0, 0, 0, "minecraft:dirt");
		add("source", source);
		const simple = wrapper();
		const target = add("single", simple);
		const copy = vi.spyOn(simple, "copy_region");
		await target.copyRegionFromSchematic("source");
		expect(copy).toHaveBeenCalledOnce();
		expect(simple.get_region_names()).toHaveLength(1);
		source.set_block_in_region("disjoint", 0, 2, 0, "minecraft:glass");
		await target.copyRegionFromSchematic("source");
		expect(copy).toHaveBeenCalledTimes(2);
		expect(simple.get_region_names()).toHaveLength(1);

		const stacked = wrapper();
		stacked.set_block(0, 0, 0, "minecraft:stone");
		stacked.set_block_in_region("underlay", 0, 0, 0, "minecraft:gold_block");
		await add("stacked", stacked).copyRegionFromSchematic("source");
		expect(stacked.get_chunk_blocks(0, 0, 0, 1, 1, 1).map(({ name }) => name)).toEqual([
			"minecraft:dirt",
			"minecraft:gold_block",
		]);
	});

	it("copies the typed entity behind Main padding along with its named block", async () => {
		const source = wrapper();
		source.set_block(0, 0, 0, "minecraft:stone");
		source.set_block(2, 0, 0, "minecraft:stone");
		source.set_block_in_region("named", 1, 0, 0, "minecraft:chest");
		source.setBlockEntity(1, 0, 0, "minecraft:chest", "{Probe:9007199254740993L}");
		const target = wrapper();
		const { add } = scene();
		add("container", source);
		const object = add("copied", target);
		await object.copyRegionFromSchematic("container", [1, 0, 0], [1, 0, 0], [20, 0, 0]);
		expect(object.getBlock([20, 0, 0])).toBe("minecraft:chest");
		expect(target.getBlockEntitySnbt(20, 0, 0)).toContain("9007199254740993");
	});

	it("preserves explicit cave air in a sparse paste and clears overlapping destination solids", async () => {
		const source = wrapper();
		source.set_block(0, 0, 0, "minecraft:cave_air");
		source.set_block_in_region("far", 4096, 255, 4096, "minecraft:stone");
		const target = wrapper();
		target.set_block(8, 0, 0, "minecraft:stone");
		target.set_block_in_region("underlay", 8, 0, 0, "minecraft:gold_block");
		const { add } = scene();
		add("source", source);
		const object = add("target", target);
		await object.copyRegionFromSchematic("source", [0, 0, 0], [0, 0, 0], [8, 0, 0]);
		expect(target.get_chunk_blocks(8, 0, 0, 1, 1, 1).map(({ name }) => name)).toEqual([
			"minecraft:cave_air",
			"minecraft:air",
		]);
		expect(object.getTightBounds()).toBeNull();
	});

	it("copies canonical air and independent typed NBT into an existing named region", async () => {
		const source = wrapper();
		source.set_block(0, 0, 0, "minecraft:stone");
		source.set_block(3, 0, 0, "minecraft:stone");
		source.setBlockEntity(2, 0, 0, "minecraft:chest", "{Probe:9007199254740993L}");
		const target = wrapper();
		target.set_block(50, 0, 0, "minecraft:stone");
		target.set_block_in_region("cavity", 7, 0, 0, "minecraft:cave_air");
		target.set_block_in_region("cavity", 8, 0, 0, "minecraft:void_air");
		const { add } = scene();
		add("source", source);
		const object = add("target", target);
		await object.copyRegionFromSchematic("source", [1, 0, 0], [2, 0, 0], [7, 0, 0]);
		expect(object.getBlock([7, 0, 0])).toBe("minecraft:air");
		expect(object.getBlock([8, 0, 0])).toBe("minecraft:air");
		expect(target.getBlockEntitySnbt(8, 0, 0)).toBe("{Probe:9007199254740993L}");
	});

	it("bounds native copy allocation even when the native growth strategy would pad each axis", async () => {
		const source = wrapper();
		source.set_block(0, 0, 0, "minecraft:stone");
		const target = wrapper();
		target.set_block(0, 0, 0, "minecraft:gold_block");
		const { add } = scene();
		add("source", source);
		const object = add("target", target);
		await object.copyRegionFromSchematic("source", undefined, undefined, [63, 63, 63]);
		expect(object.getBlock([0, 0, 0])).toBe("minecraft:gold_block");
		expect(object.getBlock([63, 63, 63])).toBe("minecraft:stone");
		expect(target.get_region_bounding_box("default")).toEqual({
			min: [0, 0, 0],
			max: [63, 63, 63],
		});
	});

	it("retains typed block entities when an excluded source block is copied as air", async () => {
		const source = wrapper();
		source.set_block(0, 0, 0, "minecraft:chest");
		source.setBlockEntity(0, 0, 0, "minecraft:chest", "{Probe:9007199254740993L}");
		const { add } = scene();
		add("source", source);
		for (const sparse of [false, true]) {
			const target = wrapper();
			target.set_block(0, 0, 0, "minecraft:stone");
			if (sparse) target.set_block_in_region("remote", 4096, 0, 0, "minecraft:gold_block");
			const object = add(sparse ? "sparse target" : "dense target", target);
			await object.copyRegionFromSchematic(
				"source",
				[0, 0, 0],
				[0, 0, 0],
				[0, 0, 0],
				["minecraft:chest"]
			);
			expect(object.getBlock([0, 0, 0])).toBe("minecraft:air");
			expect(target.getBlockEntitySnbt(0, 0, 0)).toBe("{Probe:9007199254740993L}");
		}
	});

	it("bases paste allocation on the selection and relocates a pristine destination without padding", async () => {
		const source = wrapper();
		const positions = [];
		for (let y = 0; y < 33; y++)
			for (let z = 0; z < 32; z++) for (let x = 0; x < 32; x++) positions.push(x, y, z);
		source.set_blocks(Int32Array.from(positions), "minecraft:stone");
		const { add } = scene();
		add("source", source);
		const existing = wrapper();
		existing.set_block(0, 0, 0, "minecraft:gold_block");
		const target = add("target", existing);
		await target.copyRegionFromSchematic("source", [0, 0, 0], [0, 0, 0], [80, 80, 80]);
		expect(existing.get_region_bounding_box("default")).toEqual({ min: [0, 0, 0], max: [0, 0, 0] });
		expect(target.getBlock([80, 80, 80])).toBe("minecraft:stone");

		const empty = wrapper();
		await add("empty", empty).copyRegionFromSchematic("source", [0, 0, 0], [0, 0, 0], [63, 63, 63]);
		expect(empty.get_region_names()).toHaveLength(1);
		expect(empty.get_region_bounding_box("default")).toEqual({
			min: [63, 63, 63],
			max: [63, 63, 63],
		});
		expect(empty.get_block_string(0, 0, 0)).toBeUndefined();
	});

	it("uses occupied source cells rather than padding to admit a dense paste", async () => {
		const source = wrapper();
		const positions = [];
		for (let y = 0; y < 32; y++)
			for (let z = 0; z < 32; z++) for (let x = 0; x < 32; x++) positions.push(x, y, z);
		source.set_blocks(Int32Array.from(positions), "minecraft:stone");
		source.set_block(63, 31, 31, "minecraft:emerald_block");
		const target = wrapper();
		target.set_block(0, 0, 0, "minecraft:gold_block");
		const { add } = scene();
		add("source", source);
		const object = add("destination", target);
		await object.copyRegionFromSchematic("source", [32, 0, 0], [63, 31, 31], [44, 44, 44]);
		expect(target.get_region_bounding_box("default")).toEqual({ min: [0, 0, 0], max: [0, 0, 0] });
		expect(object.getBlock([75, 75, 75])).toBe("minecraft:emerald_block");
	});

	it("copies standalone block entities and mobile entities even when a build has no occupied blocks", async () => {
		const source = wrapper();
		source.setBlockEntity(0, 0, 0, "minecraft:chest", "{Probe:9007199254740993L}");
		source.addEntityFromSnbt('{id:"minecraft:armor_stand",Pos:[0.5d,0.5d,0.5d]}');
		source.set_block_in_region("empty detail", 32, 0, 0, "minecraft:air");
		const target = wrapper();
		const { add } = scene();
		const empty = add("empty", source);
		expect(empty.getTightBounds()).toBeNull();
		await add("destination", target).copyRegionFromSchematic(
			"empty",
			undefined,
			undefined,
			[8, 0, 0]
		);
		expect(target.getBlockEntitySnbt(8, 0, 0)).toBe("{Probe:9007199254740993L}");
		expect(target.get_entities()[0].position).toEqual([8.5, 0.5, 0.5]);
	});

	it("takes the sparse copy path for many disjoint regions in a mostly empty cuboid", async () => {
		const source = wrapper();
		for (let z = 0; z < 16; z++)
			for (let x = 0; x < 16; x++)
				source.set_block_in_region(`Tile ${x},${z}`, x * 4 + 1, 1, z * 4 + 1, "minecraft:stone");
		const destination = wrapper();
		const nativeCopy = vi.spyOn(destination, "copy_region");
		const { add } = scene();
		add("tiled", source);
		await add("copy", destination).copyRegionFromSchematic("tiled", [0, 0, 0], [63, 63, 63]);
		expect(nativeCopy).not.toHaveBeenCalled();
		expect(new SchematicBlocks(destination).readBounds()?.blockCount).toBe(256);
	});

	it("captures automatic self-copy bounds after earlier queued edits", async () => {
		const schematic = wrapper();
		schematic.set_block(0, 0, 0, "minecraft:stone");
		schematic.set_block_in_region("secondary", 2, 0, 0, "minecraft:glass");
		const object = scene().add("self", schematic);
		const edit = object.setBlocks([
			[[0, 0, 0], "minecraft:diamond_block"],
			[[100, 0, 0], "minecraft:gold_block"],
		]);
		await Promise.all([
			edit,
			object.copyRegionFromSchematic("self", undefined, undefined, [1000, 0, 0]),
		]);
		expect(object.getBlock([1000, 0, 0])).toBe("minecraft:diamond_block");
		expect(object.getBlock([1100, 0, 0])).toBe("minecraft:gold_block");
	});

	it("replaces stale padding NBT when editing and pasting its visible named block", async () => {
		const target = wrapper();
		target.set_block(0, 0, 0, "minecraft:stone");
		target.set_block(2, 0, 0, "minecraft:stone");
		target.set_block_in_region("named", 1, 0, 0, "minecraft:chest");
		target.setBlockEntity(1, 0, 0, "minecraft:chest", "{Probe:67L}");
		const { add } = scene();
		const object = add("target", target);
		await object.setBlockWithNbt([1, 0, 0], "minecraft:chest", { Probe: "99" });
		expect(target.getBlockEntitySnbt(1, 0, 0)).toBe("{Probe:99}");
		const source = wrapper();
		source.set_block(0, 0, 0, "minecraft:chest");
		source.setBlockEntity(0, 0, 0, "minecraft:chest", "{Probe:100L}");
		add("source", source);
		await object.copyRegionFromSchematic("source", undefined, undefined, [1, 0, 0]);
		expect(target.getBlockEntitySnbt(1, 0, 0)).toBe("{Probe:100L}");
	});

	it("rebuilds a secondary fluid changed behind default-region padding and edits named blocks", async () => {
		const schematic = wrapper();
		schematic.set_block(0, 0, 0, "minecraft:stone");
		schematic.set_block(3, 0, 0, "minecraft:stone");
		schematic.set_block_in_region("detail", 1, 0, 0, "minecraft:water");
		schematic.set_block_in_region("detail", 2, 0, 0, "minecraft:gold_block");
		const object = scene().add("edits", schematic);
		object.visible = true;
		await object.updateMesh();
		expect((await object.getMeshes()).filter((mesh) => mesh.userData.fluidMesh)).toHaveLength(1);
		await object.setBlock([1, 0, 0], "minecraft:glass");
		expect((await object.getMeshes()).filter((mesh) => mesh.userData.fluidMesh)).toHaveLength(0);
		expect(object.getBlock([1, 0, 0])).toBe("minecraft:glass");
		await object.replaceBlock("minecraft:gold_block", "minecraft:air");
		expect(readStates(new SchematicBlocks(schematic)).has("2,0,0")).toBe(false);
		await object.setBlockNoRebuild([4096, 255, 4096], "minecraft:oak_stairs[facing=east]");
		expect(new SchematicBlocks(schematic).readState(4096, 255, 4096)).toBe(
			"minecraft:oak_stairs[facing=east]"
		);
	});

	it("retains secondary overlap precedence across a regional edit", async () => {
		const schematic = wrapper();
		for (const [name, state] of [
			["name0", "minecraft:stone"],
			["name1", "minecraft:gold_block"],
			["name2", "minecraft:water"],
		])
			schematic.set_block_in_region(name, 0, 0, 0, state);
		const initial = new SchematicBlocks(schematic).readState(0, 0, 0);
		const object = scene().add("precedence", schematic);
		await object.setBlockNoRebuild([-30, 1, 41], "minecraft:oak_stairs[facing=east]");
		const after = new SchematicBlocks(schematic);
		expect(after.readState(0, 0, 0)).toBe(initial);
		expect(readStates(after).get("0,0,0")).toBe(initial);
		schematic.set_block_in_region("Default", 0, 0, 0, "minecraft:lava");
		const rich = vi.spyOn(schematic, "get_chunk_blocks");
		const updated = new SchematicBlocks(schematic);
		expect(updated.readState(0, 0, 0)).toBe(initial);
		expect(readStates(updated).get("0,0,0")).toBe(initial);
		expect(rich.mock.calls.length).toBeLessThanOrEqual(2);
	});

	it("preserves the reloaded Litematic's native primary region after further edits", async () => {
		for (let attempt = 0; attempt < 4; attempt++) {
			const schematic = wrapper();
			schematic.set_block(0, 0, 0, "minecraft:stone");
			schematic.set_block_in_region("Other", 1, 0, 0, "minecraft:glass");
			const saved = schematic.to_litematic();
			const object = scene().add("reloaded", schematic);
			await object.setBlockNoRebuild([1, 0, 0], "minecraft:oak_stairs[facing=east]");
			schematic.from_litematic(saved);
			const primary = schematic.get_region_names()[0];
			await object.setBlockNoRebuild([1, 0, 0], "minecraft:oak_stairs[facing=west]");
			expect(schematic.get_region_names()[0]).toBe(primary);
			expect(new Set(schematic.get_region_names())).toEqual(new Set(["Main", "Other"]));
			expect(object.getBlockState({ x: 0, y: 0, z: 0 })).toBe("minecraft:stone");
			expect(object.getBlockState({ x: 1, y: 0, z: 0 })).toBe("minecraft:oak_stairs[facing=west]");
		}
	});

	it("clears edited overlap precedence on native reload even when the primary name is unchanged", async () => {
		for (let attempt = 0; attempt < 8; attempt++) {
			const schematic = wrapper();
			schematic.set_block(0, 0, 0, "minecraft:stone");
			schematic.set_block(2, 0, 0, "minecraft:stone");
			schematic.set_block_in_region("Water", 1, 0, 0, "minecraft:water");
			schematic.set_block_in_region("Gold", 1, 0, 0, "minecraft:gold_block");
			const saved = schematic.to_litematic();
			const object = scene().add("reload overlap", schematic);
			await object.setBlockNoRebuild([2, 0, 0], "minecraft:oak_stairs[facing=east]");
			const revision = nativeLoadRevision(schematic);
			schematic.from_litematic(saved);
			expect(nativeLoadRevision(schematic)).toBeGreaterThan(revision);
			const rows = schematic.get_chunk_blocks(1, 0, 0, 1, 1, 1);
			const visible = rows.find(({ name }) => name !== "minecraft:air")?.name;
			expect(object.getBlockState({ x: 1, y: 0, z: 0 })).toBe(visible);
		}
	});

	it("preserves typed NBT when consecutive writes change the same pending block's properties", async () => {
		const schematic = wrapper();
		schematic.set_block(0, 0, 0, "minecraft:stone");
		schematic.set_block_in_region("Other", 16, 0, 0, "minecraft:stone");
		const object = scene().add("pending chest", schematic);
		await object.setBlocks([
			[[4096, 0, 0], "minecraft:chest[facing=east]{Probe:9007199254740993L}"],
			[[4096, 0, 0], "minecraft:chest[facing=west]"],
		]);
		expect(object.getBlockState({ x: 4096, y: 0, z: 0 })).toBe("minecraft:chest[facing=west]");
		expect(schematic.getBlockEntitySnbt(4096, 0, 0)).toBe("{Probe:9007199254740993L}");
	});

	it("replaces only effective air within allocated regions and preserves explicit air states", async () => {
		const schematic = wrapper();
		schematic.set_block(0, 0, 0, "minecraft:stone");
		schematic.set_block(3, 0, 0, "minecraft:stone");
		schematic.set_block_in_region("overlay", 1, 0, 0, "minecraft:water");
		schematic.set_block_in_region("far", 4096, 255, 4096, "minecraft:gold_block");
		const { add } = scene();
		const object = add("air edit", schematic);
		await object.replaceBlock("minecraft:air", "minecraft:glass");
		expect(object.getBlock([1, 0, 0])).toBe("minecraft:water");
		expect(object.getBlock([2, 0, 0])).toBe("minecraft:glass");
		expect(object.getBlock([2048, 80, 2048])).toBeUndefined();
		await object.setBlockNoRebuild([1, 0, 0], "minecraft:cave_air");
		const names = schematic.get_chunk_blocks(1, 0, 0, 1, 1, 1).map(({ name }) => name);
		expect(names).toEqual(["minecraft:air", "minecraft:cave_air"]);
	});

	it("reuses one tightly bounded region during repeated one-cell writes into a sparse tile", async () => {
		const schematic = wrapper();
		schematic.set_block(0, 0, 0, "minecraft:stone");
		schematic.set_block_in_region("remote", -128, 0, -128, "minecraft:gold_block");
		const object = scene().add("sparse edits", schematic);
		await object.setBlockNoRebuild([4096, 1, 4096], "minecraft:oak_stairs[facing=east]");
		for (let z = 4096; z < 4112; z++)
			for (let x = 4096; x < 4112; x++)
				if (x !== 4096 || z !== 4096) await object.setBlockNoRebuild([x, 1, z], "minecraft:stone");
		const names = schematic.get_region_names();
		expect(names).toHaveLength(3);
		const edited = names.find((name) => name.startsWith("Renderer"));
		assert.isDefined(edited, "Expected a renderer-managed region");
		expect(schematic.get_region_bounding_box(edited)).toEqual({
			min: [4096, 1, 4096],
			max: [4111, 1, 4111],
		});
		expect(object.getBlockState({ x: 4096, y: 1, z: 4096 })).toBe(
			"minecraft:oak_stairs[facing=east]"
		);
	});

	it("preserves localized glass updates and renders a named sign through Main padding", async () => {
		const schematic = wrapper();
		schematic.set_block(0, 0, 0, "minecraft:stone");
		schematic.set_block(3, 0, 0, "minecraft:stone");
		schematic.set_block_in_region("detail", 1, 0, 0, "minecraft:glass");
		schematic.set_block_in_region("detail", 2, 0, 0, "minecraft:glass");
		const object = scene().add("sign and glass", schematic);
		const rebuild = vi.spyOn(object as any, "rebuildMeshNow");
		const refresh = vi.spyOn(object as any, "refreshSurfaceCells").mockResolvedValue(undefined);
		await object.setBlock([1, 0, 0], "minecraft:white_stained_glass");
		expect(refresh).toHaveBeenCalledOnce();
		expect(rebuild).not.toHaveBeenCalled();
		await object.setBlockWithNbt([2, 0, 0], "minecraft:oak_sign[rotation=3]", {
			Text1: '"Signed"',
		});
		const getBlockMesh = vi.fn(async () => new THREE.Group());
		const signs = await WorldMeshBuilder.prototype.buildSignMeshes.call(
			{ cubane: { getBlockMesh } },
			object
		);
		expect(signs).toHaveLength(1);
		expect(getBlockMesh).toHaveBeenCalledWith(
			"minecraft:oak_sign[rotation=3]",
			"plains",
			false,
			expect.anything()
		);
	});

	it("batches resolved point reads when editing hundreds of masked glass blocks", async () => {
		const schematic = wrapper();
		schematic.set_block(0, 0, 0, "minecraft:stone");
		schematic.set_block(63, 24, 63, "minecraft:stone");
		const changes: [number[], string][] = [];
		for (let z = 1; z <= 16; z++)
			for (let x = 1; x <= 16; x++) {
				schematic.set_block_in_region("glass layer", x, 3, z, "minecraft:glass");
				changes.push([[x, 3, z], "minecraft:tinted_glass"]);
			}
		const object = scene().add("glass layer", schematic);
		vi.spyOn(object as any, "refreshSurfaceCells").mockResolvedValue(undefined);
		const rich = vi.spyOn(schematic, "get_chunk_blocks");
		await object.setBlocks(changes);
		expect(object.getBlock([1, 3, 1])).toBe("minecraft:tinted_glass");
		expect(rich).not.toHaveBeenCalled();
	});

	it("passes Unicode text through a litematic with a legacy sign block-entity ID", async () => {
		const original = wrapper();
		const nbt = { Text1: "发射器填充1个骨粉" };
		original.set_block(0, 0, 0, "minecraft:oak_sign[rotation=3]");
		original.setBlockEntity(0, 0, 0, "Sign", JSON.stringify(nbt));
		original.set_block_in_region("details", 4, 0, 0, "minecraft:stone");
		const object = scene().add("legacy sign", roundTrip(original));
		const getBlockMesh = vi.fn(async () => new THREE.Group());
		const signs = await WorldMeshBuilder.prototype.buildSignMeshes.call(
			{ cubane: { getBlockMesh } },
			object
		);
		expect(signs).toHaveLength(1);
		expect(getBlockMesh).toHaveBeenCalledExactlyOnceWith(
			"minecraft:oak_sign[rotation=3]",
			"plains",
			false,
			expect.objectContaining(nbt)
		);
	});

	it("defers sign textures once for a schematic and skips the gate for a schematic without signs", async () => {
		const original = wrapper();
		original.set_block(0, 0, 0, "minecraft:stone");
		const object = scene().add("sign bake gate", original);
		const beforeBake = vi.fn(async () => {});
		const getBlockMesh = vi.fn(async () => {
			expect(beforeBake).toHaveBeenCalledOnce();
			return new THREE.Group();
		});
		const builder = { cubane: { getBlockMesh } };
		const build = () =>
			WorldMeshBuilder.prototype.buildSignMeshes.call(builder, object, { beforeBake });
		expect(await build()).toHaveLength(0);
		expect(beforeBake).not.toHaveBeenCalled();
		for (const x of [1, 2]) {
			original.set_block_from_string(x, 0, 0, "minecraft:oak_sign[rotation=0]");
			original.setBlockEntity(x, 0, 0, "minecraft:sign", '{front_text:{messages:["骨"]}}');
		}
		expect(await build()).toHaveLength(2);
		expect(getBlockMesh).toHaveBeenCalledTimes(2);
	});

	it.each(["litematic", "schem"])(
		"passes both Unicode sign faces through a %s round trip",
		async (format) => {
			const original = wrapper();
			const nbt = {
				front_text: {
					messages: ["发射器填充1个骨粉", "fill one bone meal", "in the dispenser", ""],
				},
				back_text: { messages: ["𠮷 👩🏽‍🔧", "مرحبا 12", "café e\u0301", ""] },
			};
			const state = "minecraft:cherry_wall_sign[facing=north,waterlogged=false]";
			original.set_block_from_string(0, 0, 0, state);
			original.setBlockEntity(0, 0, 0, "minecraft:sign", JSON.stringify(nbt));
			const loaded = wrapper();
			loaded.from_data(format === "litematic" ? original.to_litematic() : original.to_schematic());
			const object = scene().add("multilingual sign", loaded);
			const getBlockMesh = vi.fn(async () => new THREE.Group());
			const signs = await WorldMeshBuilder.prototype.buildSignMeshes.call(
				{ cubane: { getBlockMesh } },
				object
			);
			expect(signs).toHaveLength(1);
			expect(getBlockMesh).toHaveBeenCalledExactlyOnceWith(
				state,
				"plains",
				false,
				expect.objectContaining(nbt)
			);
		}
	);

	it("uses the visible sign's entity when a hidden block has NBT at the same position", async () => {
		const schematic = wrapper();
		schematic.set_block(0, 0, 0, "minecraft:stone");
		schematic.set_block(2, 0, 0, "minecraft:stone");
		schematic.set_block_in_region("underlay", 1, 0, 0, "minecraft:chest");
		const object = scene().add("overlapping sign", schematic);
		await object.setBlockWithNbt([1, 0, 0], "minecraft:chest", { CustomName: '"hidden chest"' });
		schematic.set_block_from_string(1, 0, 0, "minecraft:oak_sign[rotation=3]");
		schematic.setBlockEntity(1, 0, 0, "Sign", '{Text1:"visible sign"}');
		const getBlockMesh = vi.fn(async () => new THREE.Group());
		const signs = await WorldMeshBuilder.prototype.buildSignMeshes.call(
			{ cubane: { getBlockMesh } },
			object
		);
		expect(signs).toHaveLength(1);
		expect(getBlockMesh).toHaveBeenCalledWith("minecraft:oak_sign[rotation=3]", "plains", false, {
			Text1: "visible sign",
		});
	});

	it("slices and picks a displaced fluid layer through default-region padding", async () => {
		const schematic = wrapper();
		schematic.set_block(0, 0, 0, "minecraft:stone");
		schematic.set_block(17, 0, 17, "minecraft:stone");
		schematic.set_block(16, 15, 16, "minecraft:stone");
		schematic.set_block_in_region("above", 16, 1, 16, "minecraft:water");
		schematic.set_block_in_region("overlap", 16, 1, 16, "minecraft:water");
		schematic.set_block_in_region("far", 4096, 255, 4096, "minecraft:gold_block");
		const { renderer, add } = scene();
		renderer.sceneManager.schematicRenderer.options.showRenderingBoundsHelper = true;
		const source = add("layer", schematic);
		source.visible = true;
		source.setPosition(new THREE.Vector3(5, 0, 10));
		await source.updateMesh();
		expect((await source.getMeshes()).some((mesh) => mesh.userData.fluidMesh)).toBe(true);
		const camera = new THREE.OrthographicCamera(-1, 1, 1, -1);
		camera.position.set(21, 30, 26);
		camera.up.set(0, 0, -1);
		camera.lookAt(21, 1, 26);
		camera.updateMatrixWorld();
		(renderer as any).cameraManager = { activeCamera: { camera } };
		const canvas = document.createElement("canvas");
		vi.spyOn(canvas, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 100, 100));
		const viewer = Object.assign(Object.create(SchematicViewer.prototype), {
			renderer,
			source,
			canvas,
			layerGen: 0,
			layerChain: Promise.resolve(),
		}) as SchematicViewer;
		const nativeCopy = vi.spyOn(schematic, "copy_region");
		const lazy = vi.spyOn(schematic, "create_lazy_chunk_iterator");
		const addSlice = vi.spyOn(renderer.schematicManager, "addSchematic");
		await viewer.setLayerView({ top: 1, single: true });
		let slice = (viewer as any).slice as SchematicObject;
		expect(nativeCopy).not.toHaveBeenCalled();
		expect(lazy).not.toHaveBeenCalled();
		expect(addSlice).toHaveBeenCalledWith(slice, false);
		expect(slice.schematicWrapper).toBe(schematic);
		expect(slice.group.position.toArray()).toEqual(source.group.position.toArray());
		expect(slice.getMeshRenderingBounds().min.y).toBe(1);
		expect((await slice.getMeshes()).filter((mesh) => mesh.userData.fluidMesh)).toHaveLength(1);
		const snapshot = vi.spyOn(schematic, "toSnapshot");
		// fluids are never targeted: the ray passes through the only visible layer
		expect(viewer.pickBlock(50, 50)).toBeNull();
		expect(snapshot).not.toHaveBeenCalled();
		expect(viewer.getMaterials().some(({ id }) => id === "minecraft:water")).toBe(true);
		await source.setBlock([16, 1, 16], "minecraft:stone");
		await (viewer as any).layerChain;
		slice = (viewer as any).slice;
		expect((await slice.getMeshes()).some((mesh) => mesh.userData.fluidMesh)).toBe(false);
		expect(source.group.visible).toBe(false);
		expect(viewer.getMaterials().some(({ id }) => id === "minecraft:water")).toBe(false);
		const { min, max } = slice.getFullRenderingBounds();
		slice.setRenderingBounds(min, max);
		await slice.getMeshes();
		const helper = slice.renderingBounds.helper!;
		const geometryDisposed = vi.fn();
		const materialDisposed = vi.fn();
		helper.geometry.addEventListener("dispose", geometryDisposed);
		(helper.material as THREE.Material).addEventListener("dispose", materialDisposed);
		const edit = slice.setBlock([16, 0, 16], "minecraft:water");
		await Promise.all([edit, viewer.setLayerView(null)]);
		expect(geometryDisposed).toHaveBeenCalledOnce();
		expect(materialDisposed).toHaveBeenCalledOnce();
		expect(source.group.visible).toBe(true);
		expect((await source.getMeshes()).some((mesh) => mesh.userData.fluidMesh)).toBe(true);
	});

	it("keeps registered layer queries and edits local to the selected cells", async () => {
		const original = wrapper();
		original.set_block(0, 0, 0, "minecraft:stone");
		original.set_block_in_region("upper", 1, 2, 0, "minecraft:gold_block");
		original.set_block_in_region("upper", 2, 2, 0, "minecraft:stone");
		const schematic = roundTrip(original);
		const { renderer, add } = scene();
		const source = add("source", schematic);
		const viewer = Object.assign(Object.create(SchematicViewer.prototype), {
			renderer,
			source,
			layerGen: 0,
			layerChain: Promise.resolve(),
		}) as SchematicViewer;
		await viewer.setLayerView({ top: 2, single: true });
		const slice = (viewer as any).slice as SchematicObject;
		expect(slice.getBlock([1, 0, 0])).toBe("minecraft:gold_block");
		expect(slice.getBlock([0, -2, 0])).toBeUndefined();
		expect(slice.getBlock([0, 0, 0])).not.toBe("minecraft:stone");
		expect(slice.getTightDimensions()).toEqual([2, 1, 1]);
		expect(slice.getTightBounds()).toEqual({ min: [1, 0, 0], max: [2, 0, 0] });
		expect(slice.getAllBlocks().map(({ x, y, z, name }) => [x, y, z, name])).toEqual([
			[1, 0, 0, "minecraft:gold_block"],
			[2, 0, 0, "minecraft:stone"],
		]);
		await slice.replaceBlock("minecraft:stone", "minecraft:dirt");
		await slice.setBlock([0, -2, 0], "minecraft:glass");
		expect(slice.getBlock([2, 0, 0])).toBe("minecraft:dirt");
		expect(source.getBlock([0, 0, 0])).toBe("minecraft:stone");

		const paste = wrapper();
		paste.set_block(0, 0, 0, "minecraft:emerald_block");
		paste.set_block(0, 1, 0, "minecraft:diamond_block");
		add("paste", paste);
		await slice.copyRegionFromSchematic("paste", undefined, undefined, [1, -1, 0]);
		expect(slice.getBlock([1, 0, 0])).toBe("minecraft:diamond_block");
		expect(source.getBlock([1, 1, 0])).not.toBe("minecraft:emerald_block");
		await viewer.setLayerView(null);
	});

	it("keeps the layer selection when its local rendering crop changes or is disabled", async () => {
		const original = wrapper();
		original.set_block(4, 0, 3, "minecraft:lava");
		original.set_block_in_region("upper", 5, 2, 3, "minecraft:stone");
		original.set_block_in_region("upper", 6, 2, 3, "minecraft:water");
		const { renderer, add } = scene();
		const source = add("source", roundTrip(original));
		const viewer = Object.assign(Object.create(SchematicViewer.prototype), {
			renderer,
			source,
			layerGen: 0,
			layerChain: Promise.resolve(),
		}) as SchematicViewer;
		await viewer.setLayerView({ top: 2, single: true });
		const slice = (viewer as any).slice as SchematicObject;
		const full = slice.getFullRenderingBounds();
		slice.setRenderingBounds(full.min, full.max, false);
		await slice.getMeshes();
		expect(slice.getBlock([0, 0, 0])).not.toBe("minecraft:lava");
		expect(slice.getBlock([1, 0, 0])).toBe("minecraft:stone");

		slice.setRenderingBounds([1, 0, 0], [2, 1, 1], false);
		expect((await slice.getMeshes()).some((mesh) => mesh.userData.fluidMesh)).toBe(false);
		expect(slice.getBlock([2, 0, 0])).toBe("minecraft:water");
		await slice.replaceBlock("minecraft:lava", "minecraft:dirt");
		expect(source.getBlock([4, 0, 3])).toBe("minecraft:lava");

		slice.setRenderingBounds([8, 0, 0], [9, 1, 1]);
		expect(slice.renderingBounds.helper).toBeUndefined();
		expect((await slice.getMeshes()).some((mesh) => mesh instanceof THREE.Box3Helper)).toBe(false);
		slice.setRenderingBounds([1.1, 0, 0], [1.5, 1, 1]);
		expect(slice.renderingBounds.helper).toBeUndefined();
		SchematicRenderer.prototype.resetRenderingBounds.call(renderer, slice.id, false);
		await slice.getMeshes();
		const helper = slice.renderingBounds.helper!;
		expect(helper.box.min.toArray()).toEqual([3.5, 1.5, 2.5]);
		const disposed = vi.fn();
		helper.geometry.addEventListener("dispose", disposed);
		SchematicRenderer.prototype.resetRenderingBounds.call(renderer, slice.id);
		expect(slice.renderingBounds.enabled).toBe(false);
		expect(slice.renderingBounds.helper).toBeUndefined();
		expect(disposed).toHaveBeenCalledOnce();
		const fluidMeshes = (await slice.getMeshes()).filter((mesh) => mesh.userData.fluidMesh);
		expect(fluidMeshes).toHaveLength(1);
		expect(slice.renderingBounds.helper).toBeUndefined();
		const fluidBox = new THREE.Box3().setFromObject(fluidMeshes[0]);
		expect(fluidBox.min.y).toBeGreaterThan(1);
		expect(slice.getMeshRenderingBounds().min.toArray()).toEqual([4, 2, 3]);

		const overlay = new SlicerOverlay(renderer);
		try {
			renderer.eventEmitter.emit("schematicLoaded", { id: slice.id });
			const toggle = document.querySelector<HTMLElement>(".slicer-toggle")!;
			const reset = document.querySelector<HTMLButtonElement>(".slicer-reset")!;
			expect(toggle.classList.contains("on")).toBe(true);
			expect(slice.renderingBounds.helper).toBeDefined();
			reset.click();
			expect(toggle.classList.contains("on")).toBe(false);
			expect(slice.renderingBounds.helper).toBeUndefined();
			toggle.click();
			expect(toggle.classList.contains("on")).toBe(true);
			expect(slice.renderingBounds.helper).toBeDefined();
		} finally {
			overlay.dispose();
		}
		await viewer.setLayerView(null);
	});

	it("keeps an active cumulative cutoff when the formerly complete source grows", async () => {
		const original = wrapper();
		original.set_block(0, 0, 0, "minecraft:stone");
		original.set_block_in_region("upper", 1, 2, 0, "minecraft:gold_block");
		const { renderer, add } = scene();
		const source = add("source", roundTrip(original));
		source.visible = true;
		const viewer = Object.assign(Object.create(SchematicViewer.prototype), {
			renderer,
			source,
			layerGen: 0,
			layerChain: Promise.resolve(),
		}) as SchematicViewer;
		await viewer.setLayerView({ top: 2 });
		expect((viewer as any).slice).toBeNull();
		await source.setBlock([1, 3, 0], "minecraft:diamond_block");
		await (viewer as any).layerChain;
		const slice = (viewer as any).slice as SchematicObject;
		expect(source.group.visible).toBe(false);
		expect(slice.getMeshRenderingBounds().max.y).toBe(3);
		expect(slice.getBlock([1, 2, 0])).toBe("minecraft:gold_block");
		expect(slice.getBlock([1, 3, 0])).toBeUndefined();
		await viewer.setLayerView(null);
	});

	it.each([
		["x", 0],
		["z", 2],
	] as const)("meshes and picks inclusive %s slices in either direction", async (axis, index) => {
		const original = wrapper();
		const position = (layer: number): [number, number, number] => {
			const cell: [number, number, number] = [4, 5, 6];
			cell[index] = layer;
			return cell;
		};
		for (const [layer, name] of [
			[-3, "stone"],
			[-1, "gold_block"],
			[1, "diamond_block"],
			[4, "water"],
		] as const)
			original.set_block(...position(layer), `minecraft:${name}`);

		const { renderer, add } = scene();
		const source = add("horizontal slice", roundTrip(original));
		source.visible = true;
		source.setPosition(new THREE.Vector3(4, 5, 6));

		const camera = new THREE.OrthographicCamera(-1, 1, 1, -1);
		camera.position.set(...position(-10)).add(source.group.position);
		camera.lookAt(new THREE.Vector3(...position(-1)).add(source.group.position));
		camera.updateMatrixWorld();
		(renderer as any).cameraManager = { activeCamera: { camera } };

		const canvas = document.createElement("canvas");
		vi.spyOn(canvas, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 100, 100));
		const viewer = Object.assign(Object.create(SchematicViewer.prototype), {
			renderer,
			source,
			canvas,
			layerGen: 0,
			layerChain: Promise.resolve(),
		}) as SchematicViewer;
		const slice = () => (viewer as any).slice as SchematicObject | null;
		const visibleBlocks = () =>
			slice()
				?.getAllBlocks()
				.map(({ name }) => name)
				.sort();
		expect(viewer.getLayerRange(axis)).toEqual({ min: -3, max: 4 });
		expect(viewer.layerRange).toEqual({ min: 5, max: 5 });

		await viewer.setLayerView({ axis, top: -1.5, direction: "above" });
		expect(source.group.visible).toBe(false);
		expect(slice()?.getMeshRenderingBounds().min.getComponent(index)).toBe(-1);
		expect(visibleBlocks()).toEqual([
			"minecraft:diamond_block",
			"minecraft:gold_block",
			"minecraft:water",
		]);
		expect((await slice()?.getMeshes())?.some((mesh) => mesh.userData.fluidMesh)).toBe(true);
		const [x, y, z] = position(-1);
		expect(viewer.pickBlock(50, 50)).toMatchObject({
			id: "minecraft:gold_block",
			position: { x, y, z },
		});
		viewer.highlightBlock({ x, y, z });
		const highlight = (viewer as any).highlight as THREE.LineSegments;
		expect(highlight.visible).toBe(true);
		const [hiddenX, hiddenY, hiddenZ] = position(-3);
		viewer.highlightBlock({ x: hiddenX, y: hiddenY, z: hiddenZ });
		expect(highlight.visible).toBe(false);

		await viewer.setLayerView({ axis, top: -1.5 });
		expect(visibleBlocks()).toEqual(["minecraft:gold_block", "minecraft:stone"]);
		expect((await slice()?.getMeshes())?.some((mesh) => mesh.userData.fluidMesh)).toBe(false);
		expect(viewer.pickBlock(50, 50)?.id).toBe("minecraft:stone");

		await viewer.setLayerView({ axis, top: -1.5, direction: "above", single: true });
		expect(visibleBlocks()).toEqual(["minecraft:gold_block"]);

		await viewer.setLayerView({ axis, top: -3, direction: "above" });
		expect(slice()).toBeNull();
		expect(source.group.visible).toBe(true);
		await source.setBlock(position(-4), "minecraft:emerald_block");
		await (viewer as any).layerChain;
		expect(source.group.visible).toBe(false);
		expect(visibleBlocks()).toHaveLength(4);
		expect(visibleBlocks()).not.toContain("minecraft:emerald_block");
		await viewer.setLayerView(null);
		expect(source.group.visible).toBe(true);
	});

	it("applies native integer layer cutoffs for single and cumulative views", async () => {
		const original = wrapper();
		original.set_block(0, -2, 0, "minecraft:stone");
		for (const [y, name] of [
			[-1, "gold_block"],
			[0, "diamond_block"],
			[1, "glass"],
			[2, "lapis_block"],
		] as const)
			original.set_block_in_region("upper", 0, y, 0, `minecraft:${name}`);
		const { renderer, add } = scene();
		const source = add("source", roundTrip(original));
		const viewer = Object.assign(Object.create(SchematicViewer.prototype), {
			renderer,
			source,
			layerGen: 0,
			layerChain: Promise.resolve(),
		}) as SchematicViewer;
		for (const [top, y, block] of [
			[1.5, 1, "glass"],
			[-1.5, -1, "gold_block"],
		] as const) {
			for (const single of [false, true]) {
				await viewer.setLayerView({ top, single });
				const slice = (viewer as any).slice as SchematicObject;
				expect(slice.getMeshTightBounds()?.max[1]).toBe(y);
				expect(slice.getBlock([0, single ? 0 : y + 2, 0])).toBe(`minecraft:${block}`);
			}
		}
		await viewer.setLayerView(null);
	});

	it("normalizes fractional public reads before resolving ambiguous region ownership", () => {
		const original = wrapper();
		original.set_block(0, 0, 0, "minecraft:stone");
		original.set_block(4, 0, 0, "minecraft:stone");
		original.set_block_in_region("Default", 1, 0, 0, "minecraft:glass");
		original.set_block_in_region("Default", 3, 0, 0, "minecraft:water");
		const object = scene().add("ambiguous", roundTrip(original));
		expect(object.getBlock([1.5, 0, 0])).toBe("minecraft:glass");
		expect(object.getBlock([2.875, 0, 0])).toBe("minecraft:air");
		expect(object.getBlockState(new THREE.Vector3(3.25, 0, 0))).toBe("minecraft:water");
	});

	it("leaves the destination intact when explicit or inferred copy bounds are inverted", async () => {
		const original = wrapper();
		original.set_block(0, 0, 0, "minecraft:stone");
		original.set_block_in_region("upper", 0, 2, 0, "minecraft:gold_block");
		const { add } = scene();
		add("source", roundTrip(original));
		const output = wrapper();
		output.set_block(0, 0, 0, "minecraft:emerald_block");
		const target = add("target", output);
		await target.copyRegionFromSchematic("source", [0, 4, 0]);
		await target.copyRegionFromSchematic("source", [0, 2, 0], [0, 0, 0]);
		expect(target.getBlock([0, 0, 0])).toBe("minecraft:emerald_block");
	});

	it("publishes a slice only after source edits during consecutive candidate builds are visible", async () => {
		const schematic = wrapper();
		schematic.set_block(0, 0, 0, "minecraft:stone");
		schematic.set_block_in_region("water", 0, 1, 0, "minecraft:water");
		const { renderer, add } = scene();
		const source = add("source", schematic);
		source.visible = true;
		await source.updateMesh();
		vi.mocked(renderer.worldMeshBuilder.processChunksBatched)
			.mockImplementationOnce(async () => {
				await source.setBlockNoRebuild([0, 1, 0], "minecraft:stone");
				return [];
			})
			.mockImplementationOnce(async () => {
				await source.setBlockNoRebuild([0, 1, 0], "minecraft:water");
				return [];
			});
		const viewer = Object.assign(Object.create(SchematicViewer.prototype), {
			renderer,
			source,
			layerGen: 0,
			layerChain: Promise.resolve(),
		}) as SchematicViewer;
		await viewer.setLayerView({ top: 1, single: true });
		const slice = (viewer as any).slice as SchematicObject;
		expect(slice.hasOutdatedMeshes).toBe(false);
		expect((await slice.getMeshes()).some((mesh) => mesh.userData.fluidMesh)).toBe(true);
		const target = wrapper();
		await add("copy", target).copyRegionFromSchematic(slice.id);
		expect(readStates(new SchematicBlocks(target))).toEqual(
			new Map([["0,0,0", "minecraft:water"]])
		);
		const explicit = wrapper();
		await add("bounded copy", explicit).copyRegionFromSchematic(slice.id, [0, 0, 0], [0, 0, 0]);
		expect(readStates(new SchematicBlocks(explicit))).toEqual(
			new Map([["0,0,0", "minecraft:water"]])
		);
		const fractional = wrapper();
		await add("fractional copy", fractional).copyRegionFromSchematic(
			slice.id,
			[0, -0.5, 0],
			[0, -0.5, 0]
		);
		expect(readStates(new SchematicBlocks(fractional))).toEqual(
			new Map([["0,0,0", "minecraft:water"]])
		);
		await viewer.setLayerView(null);
	});

	it.each([false, true])(
		"retries a layer when its source wrapper changes (edit event %s)",
		async (edit) => {
			const lowerAndUpper = (state: string) => {
				const original = wrapper();
				original.set_block(0, 0, 0, "minecraft:stone");
				original.set_block_in_region("upper", 1, 2, 0, state);
				original.set_block_in_region("upper", 2, 2, 0, "minecraft:stone");
				return roundTrip(original);
			};
			const { renderer, add } = scene();
			const original = lowerAndUpper("minecraft:gold_block");
			const replacement = lowerAndUpper("minecraft:diamond_block");
			const source = add("source", original);
			const viewer = Object.assign(Object.create(SchematicViewer.prototype), {
				renderer,
				source,
				layerGen: 0,
				layerChain: Promise.resolve(),
			}) as SchematicViewer;
			await viewer.setLayerView({ top: 2, single: true });
			const previous = (viewer as any).slice as SchematicObject;
			vi.mocked(renderer.worldMeshBuilder.processChunksBatched)
				.mockImplementationOnce(async () => {
					source.schematicWrapper = replacement;
					if (edit) await source.setBlockNoRebuild([2, 2, 0], "minecraft:iron_block");
					return [];
				})
				.mockImplementationOnce(async () => {
					expect((viewer as any).slice).toBe(previous);
					expect(previous.group.visible).toBe(true);
					return [];
				});
			await viewer.setLayerView({ top: 2, single: true });
			const slice = (viewer as any).slice as SchematicObject;
			expect(slice.schematicWrapper).toBe(replacement);
			expect(slice.getBlock([1, 0, 0])).toBe("minecraft:diamond_block");
			expect(slice.getBlock([2, 0, 0])).toBe(edit ? "minecraft:iron_block" : "minecraft:stone");
			expect(renderer.schematicManager.getAllSchematics()).toEqual([source, slice]);
			await viewer.setLayerView(null);
		}
	);

	it("copies the air gap enclosed by disjoint regions in a registered layer", async () => {
		const schematic = wrapper();
		schematic.set_block(0, 0, 0, "minecraft:stone");
		schematic.set_block_in_region("Water", 0, 1, 0, "minecraft:water");
		schematic.set_block_in_region("Lava", 2, 1, 0, "minecraft:lava");
		const { renderer, add } = scene();
		const source = add("source", schematic);
		const viewer = Object.assign(Object.create(SchematicViewer.prototype), {
			renderer,
			source,
			layerGen: 0,
			layerChain: Promise.resolve(),
		}) as SchematicViewer;
		await viewer.setLayerView({ top: 1, single: true });
		const slice = (viewer as any).slice as SchematicObject;
		const output = wrapper();
		output.set_block(1, 0, 0, "minecraft:dirt");
		const target = add("destination", output);
		await target.copyRegionFromSchematic(slice.id);
		expect(target.getBlock([0, 0, 0])).toBe("minecraft:water");
		expect(target.getBlock([1, 0, 0])).toBe("minecraft:air");
		expect(target.getBlock([2, 0, 0])).toBe("minecraft:lava");
		await viewer.setLayerView(null);
	});

	it("reads and replaces enclosed air in a Litematic layer while leaving exterior gaps empty", async () => {
		const original = wrapper();
		original.set_block(-1, 0, 0, "minecraft:stone");
		original.set_block_in_region("lower edge", 4, 0, 0, "minecraft:stone");
		original.set_block_in_region("Water", 0, 1, 0, "minecraft:water");
		original.set_block_in_region("Lava", 3, 1, 0, "minecraft:lava");
		const schematic = roundTrip(original);
		const { renderer, add } = scene();
		const source = add("source", schematic);
		const viewer = Object.assign(Object.create(SchematicViewer.prototype), {
			renderer,
			source,
			layerGen: 0,
			layerChain: Promise.resolve(),
		}) as SchematicViewer;
		await viewer.setLayerView({ top: 1, single: true });
		const slice = (viewer as any).slice as SchematicObject;
		expect(slice.getBlock([2, 0, 0])).toBe("minecraft:air");
		expect(slice.getBlockState(new THREE.Vector3(3, 0, 0))).toBe("minecraft:air");
		expect(slice.getBlock([0, 0, 0])).toBeUndefined();
		expect(slice.getBlock([5, 0, 0])).toBeUndefined();
		await slice.replaceBlock("minecraft:air", "minecraft:glass");
		expect(readStates(new SchematicBlocks(schematic))).toEqual(
			new Map([
				["-1,0,0", "minecraft:stone"],
				["4,0,0", "minecraft:stone"],
				["0,1,0", "minecraft:water"],
				["1,1,0", "minecraft:glass"],
				["2,1,0", "minecraft:glass"],
				["3,1,0", "minecraft:lava"],
			])
		);
		await viewer.setLayerView(null);
	});

	it("skips virtual air when replacing sparse layer air with itself", async () => {
		const schematic = wrapper();
		schematic.from_litematic(readFileSync("test/fixtures/sparse-layer-air-noop.litematic"));
		const { renderer, add } = scene();
		const source = add("source", schematic);
		const viewer = Object.assign(Object.create(SchematicViewer.prototype), {
			renderer,
			source,
			layerGen: 0,
			layerChain: Promise.resolve(),
		}) as SchematicViewer;
		await viewer.setLayerView({ top: 2, single: true });
		const slice = (viewer as any).slice as SchematicObject;
		const reload = vi.spyOn(schematic, "fromSnapshot");
		const rebuild = vi.mocked(renderer.worldMeshBuilder.processChunksBatched).mockClear();
		const revision = source.schematicRevision;
		await slice.replaceBlock("minecraft:air", "minecraft:air");
		expect(reload).not.toHaveBeenCalled();
		expect(rebuild).not.toHaveBeenCalled();
		expect(source.schematicRevision).toBe(revision);
		expect(slice.getBlock([2048, 0, 2048])).toBe("minecraft:air");

		// Standalone block entity data on allocated air is still removed by the edit.
		schematic.setBlockEntity(1, 2, 0, "minecraft:chest", "{Probe:19L}");
		expect(schematic.getBlockEntitySnbt(1, 2, 0)).toContain("Probe:19L");
		await slice.replaceBlock("minecraft:air", "minecraft:air");
		expect(schematic.getBlockEntitySnbt(1, 2, 0)).toBeNull();
		expect(reload).toHaveBeenCalledOnce();
		await viewer.setLayerView(null);
	});

	it("reuses layer gap bounds for a reserved region name and refreshes after native changes", async () => {
		const fixture = readFileSync("test/fixtures/reserved-region-layer-gap.litematic");
		const schematic = wrapper();
		schematic.from_litematic(fixture);
		expect(schematic.get_region_names().slice(1)).toContain("Default");
		const { renderer, add } = scene();
		const source = add("source", schematic);
		const viewer = Object.assign(Object.create(SchematicViewer.prototype), {
			renderer,
			source,
			layerGen: 0,
			layerChain: Promise.resolve(),
		}) as SchematicViewer;
		await viewer.setLayerView({ top: 128, single: true });
		const slice = (viewer as any).slice as SchematicObject;
		const snapshot = vi.spyOn(schematic, "toSnapshot");
		for (let i = 0; i < 20; i++) {
			expect(slice.getBlock([1, 0, 0])).toBe("minecraft:air");
			expect(slice.getBlockState(new THREE.Vector3(1, 0, 2))).toBeUndefined();
		}
		expect(snapshot).toHaveBeenCalledOnce();

		const volume = schematic.get_volume();
		schematic.rotate_region_y("Default", 90);
		expect(schematic.get_volume()).toBe(volume);
		expect(slice.getBlock([1, 0, 2])).toBe("minecraft:air");
		expect(snapshot).toHaveBeenCalledTimes(2);

		schematic.from_litematic(fixture);
		expect(schematic.get_volume()).toBe(volume);
		expect(slice.getBlock([1, 0, 2])).toBeUndefined();
		expect(snapshot).toHaveBeenCalledTimes(3);

		schematic.set_block_in_region("Default", 2, 128, 5, "minecraft:iron_block");
		expect(slice.getBlock([1, 0, 5])).toBe("minecraft:air");
		expect(snapshot).toHaveBeenCalledTimes(4);
		await viewer.setLayerView(null);
	});

	it.each(["sealed wrapper", "pre-bound rotation"])(
		"copies current layer gaps after a rotation through a %s",
		async (kind) => {
			const schematic = wrapper();
			schematic.from_litematic(readFileSync("test/fixtures/reserved-region-layer-gap.litematic"));
			const rotate = schematic.rotate_region_y.bind(schematic);
			if (kind === "sealed wrapper") Object.seal(schematic);
			const { add, renderer } = scene();
			const source = add("source", schematic);
			const viewer = Object.assign(Object.create(SchematicViewer.prototype), {
				renderer,
				source,
				layerGen: 0,
				layerChain: Promise.resolve(),
			}) as SchematicViewer;
			await viewer.setLayerView({ top: 128, single: true });
			const slice = (viewer as any).slice as SchematicObject;
			expect(slice.getBlock([1, 0, 2])).toBeUndefined();
			rotate("Default", 90);
			if (kind === "sealed wrapper") expect(slice.getBlock([1, 0, 2])).toBe("minecraft:air");

			const output = wrapper();
			output.set_blocks(Int32Array.of(3, 0, 0, 1, 0, 2), "minecraft:diamond_block");
			const target = add("destination", output);
			await target.copyRegionFromSchematic(slice.id);
			expect(target.getBlock([3, 0, 0])).toBe("minecraft:diamond_block");
			expect(target.getBlock([1, 0, 2])).toBe("minecraft:air");

			await slice.updateMesh();
			expect(slice.getBlock([1, 0, 2])).toBe("minecraft:air");
			await viewer.setLayerView(null);
		}
	);

	it("picks a committed layer at its displayed transform after its source rotates", async () => {
		const schematic = wrapper();
		schematic.set_block(0, 0, 0, "minecraft:stone");
		schematic.set_block_in_region(
			"water",
			3,
			1,
			0,
			"minecraft:prismarine_slab[type=double,waterlogged=true]"
		);
		const { renderer, add } = scene();
		const source = add("source", schematic);
		source.visible = true;
		source.setPosition(new THREE.Vector3());
		await source.updateMesh();
		const camera = new THREE.OrthographicCamera(-1, 1, 1, -1);
		camera.position.set(3, 5, 0);
		camera.up.set(0, 0, -1);
		camera.lookAt(3, 1, 0);
		camera.updateMatrixWorld();
		(renderer as any).cameraManager = { activeCamera: { camera } };
		const canvas = document.createElement("canvas");
		vi.spyOn(canvas, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 100, 100));
		const viewer = Object.assign(Object.create(SchematicViewer.prototype), {
			renderer,
			source,
			canvas,
			layerGen: 0,
			layerChain: Promise.resolve(),
		}) as SchematicViewer;
		await viewer.setLayerView({ top: 1, single: true });
		const original = viewer.pickBlock(50, 50);
		expect(original?.id).toBe("minecraft:prismarine_slab");
		source.setRotation(new THREE.Euler(0, Math.PI / 2, 0));
		(source as any).updateTransform();
		expect(viewer.pickBlock(50, 50)).toEqual(original);
		viewer.highlightBlock({ x: 3, y: 1, z: 0 });
		const highlight = (viewer as any).highlight as THREE.LineSegments;
		expect(highlight.getWorldPosition(new THREE.Vector3()).toArray()).toEqual([3, 1, 0]);
		await viewer.setLayerView(null);
	});

	it("reuses a compact entity index for repeated picks until the schematic changes", async () => {
		const schematic = wrapper();
		schematic.set_block(0, 0, 0, "minecraft:chest");
		schematic.setBlockEntity(0, 0, 0, "minecraft:chest", "{Probe:67}");
		schematic.set_block_in_region("underlay", 0, 0, 0, "minecraft:gold_block");
		const { renderer, add } = scene();
		const source = add("picked chest", schematic);
		source.setPosition(new THREE.Vector3());
		const camera = new THREE.OrthographicCamera(-1, 1, 1, -1);
		camera.position.set(0, 10, 0);
		camera.up.set(0, 0, -1);
		camera.lookAt(0, 0, 0);
		camera.updateMatrixWorld();
		(renderer as any).cameraManager = { activeCamera: { camera } };
		const canvas = document.createElement("canvas");
		vi.spyOn(canvas, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 100, 100));
		const viewer = Object.assign(Object.create(SchematicViewer.prototype), {
			renderer,
			source,
			canvas,
		}) as SchematicViewer;
		const snapshot = vi.spyOn(schematic, "toSnapshot");
		for (let i = 0; i < 3; i++)
			expect(viewer.pickBlock(50, 50)?.blockEntity).toMatchObject({ nbt: { Probe: 67 } });
		expect(snapshot).toHaveBeenCalledOnce();
		await source.setBlockWithNbt([0, 0, 0], "minecraft:chest", { Probe: "99" });
		snapshot.mockClear();
		expect(viewer.pickBlock(50, 50)?.blockEntity).toMatchObject({ nbt: { Probe: 99 } });
		expect(snapshot).toHaveBeenCalledOnce();
	});

	it("highlights the picked cell using the schematic's rotation and scale", () => {
		const schematic = wrapper();
		schematic.set_block(0, 0, 0, "minecraft:stone");
		schematic.set_block_in_region("detail", 2, 1, 0, "minecraft:gold_block");
		const { renderer, add } = scene();
		const object = add("transformed", schematic);
		object.group.position.set(4, 2, 3);
		object.group.rotation.y = Math.PI / 2;
		object.group.scale.set(2, 1, 1);
		const viewer = Object.assign(Object.create(SchematicViewer.prototype), {
			renderer,
			source: object,
		}) as SchematicViewer;
		const cell = new THREE.Vector3(2, 1, 0);
		viewer.highlightBlock(cell);
		const highlight = (viewer as any).highlight as THREE.LineSegments;
		expect(
			highlight.getWorldPosition(new THREE.Vector3()).distanceTo(object.group.localToWorld(cell))
		).toBeCloseTo(0);
		expect(highlight.getWorldScale(new THREE.Vector3()).toArray()).toEqual([2, 1, 1]);
		highlight.geometry.dispose();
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
