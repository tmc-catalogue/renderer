import { EventEmitter } from "node:events";
import * as THREE from "three";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import init, { SchematicWrapper } from "nucleation";
import { SchematicObject } from "../managers/SchematicObject";
import { SchematicRenderer } from "../SchematicRenderer";
import { SchematicBlocks } from "../meshing/SchematicBlocks";
import { SchematicViewer } from "../viewer";

vi.unmock("nucleation");
vi.mock("../workers/MeshBuilder.worker?worker&inline", () => ({ default: class {} }));
vi.mock("../workers/MeshBuilderWasm.worker?worker&inline", () => ({ default: class {} }));

const wrappers: SchematicWrapper[] = [];
const objects: SchematicObject[] = [];

beforeAll(async () => {
	await init();
});

afterEach(async () => {
	await Promise.all(objects.splice(0).map((object) => object.dispose()));
	for (const wrapper of wrappers.splice(0)) wrapper.free();
	vi.restoreAllMocks();
});

function wrapper() {
	const handle = new SchematicWrapper();
	wrappers.push(handle);
	return handle;
}

const definitions: Record<string, unknown> = {
	oak_stairs: { variants: { "facing=east,half=top,shape=straight": {} } },
	spruce_stairs: { variants: { "facing=east,half=top,shape=straight": {} } },
	oak_planks: { variants: { "": {} } },
	chest: { variants: { "facing=north,type=single": {} } },
	barrel: { variants: { "facing=up,open=false": {} } },
};

function scene() {
	const schematics = new Map<string, SchematicObject>();
	const rendererStub = {
		eventEmitter: new EventEmitter(),
		worldMeshBuilder: {
			getBlockModel: vi.fn(async () => null),
			precomputePaletteGeometries: vi.fn(),
			processChunksBatched: vi.fn(async () => []),
			buildSignMeshes: vi.fn(async () => []),
		},
		cubane: {
			getAssetLoader: () => ({
				getFluidTextures: () => ({}),
				getBlockState: async (id: string) => definitions[id.replace(/^minecraft:/, "")] ?? {},
			}),
		},
		options: { chunkSideLength: 16, meshBuildingMode: "batched" },
		setEntitiesVisible: SchematicRenderer.prototype.setEntitiesVisible,
		setEntityHitboxesVisible: SchematicRenderer.prototype.setEntityHitboxesVisible,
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
	const renderer = rendererStub as unknown as SchematicRenderer;
	return { renderer, schematics };
}

async function open(schematic: SchematicWrapper) {
	const { renderer, schematics } = scene();
	const source = new SchematicObject(renderer, "build", schematic, { visible: false });
	schematics.set("build", source);
	objects.push(source);
	source.visible = true;
	await source.updateMesh();
	const viewer = Object.assign(Object.create(SchematicViewer.prototype), {
		renderer,
		options: {},
		source,
		layerGen: 0,
		layerChain: Promise.resolve(),
		loadChain: Promise.resolve(),
	}) as SchematicViewer;
	return { viewer, source, schematics, renderer };
}

async function openForPicking(schematic: SchematicWrapper) {
	const { viewer, source, renderer } = await open(schematic);
	source.setPosition(new THREE.Vector3());
	const camera = new THREE.OrthographicCamera(-1, 1, 1, -1);
	camera.position.z = 5;
	camera.updateMatrixWorld();
	Object.assign(renderer, { cameraManager: { activeCamera: { camera } } });
	const canvas = document.createElement("canvas");
	vi.spyOn(canvas, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 100, 100));
	Object.assign(viewer, { canvas });
	return { viewer, source, pick: () => viewer.pickBlock(50, 50) };
}

const state = (schematic: SchematicWrapper, x: number, y: number, z: number) =>
	new SchematicBlocks(schematic).readState(x, y, z);
const count = (viewer: SchematicViewer, id: string) =>
	viewer.getMaterials().find((material) => material.id === id)?.count ?? 0;

function stairsBuild() {
	const schematic = wrapper();
	for (let x = 0; x < 4; x++) schematic.set_block(x, 0, 0, "minecraft:stone");
	schematic.set_block_from_string(
		0,
		1,
		0,
		"minecraft:oak_stairs[facing=east,half=top,shape=straight,waterlogged=true]"
	);
	schematic.set_block_from_string(
		1,
		1,
		0,
		"minecraft:oak_stairs[facing=east,half=bottom,shape=straight,waterlogged=false]"
	);
	return schematic;
}

describe("SchematicViewer.pickBlock", () => {
	it("reads live states and entities without copying palettes for single-region picks or highlights", async () => {
		const schematic = wrapper();
		schematic.setBlockWithNbt(0, 0, 0, "minecraft:chest[facing=north]", { Probe: "1" });
		schematic.set_block(0, 0, 2, "minecraft:stone");
		const { viewer, source, pick } = await openForPicking(schematic);
		const palettes = vi.spyOn(schematic, "get_all_palettes");
		const palette = vi.spyOn(schematic, "get_palette");
		const snapshot = vi.spyOn(schematic, "toSnapshot");
		expect(pick()?.id).toBe("minecraft:stone");
		source.hiddenCells.add("0,0,2");
		const position = { x: 0, y: 0, z: 0 };
		expect(pick()).toMatchObject({
			position,
			id: "minecraft:chest",
			properties: { facing: "north" },
			blockEntity: { nbt: { Probe: 1 } },
		});
		viewer.highlightBlock(position);
		schematic.setBlockEntity(0, 0, 0, "minecraft:chest", "{Probe:2}");
		expect(pick()?.blockEntity).toMatchObject({ nbt: { Probe: 2 } });
		schematic.set_block(0, 0, 1, "minecraft:diamond_block");
		expect(pick()).toMatchObject({ id: "minecraft:diamond_block", blockEntity: undefined });
		expect(palettes).not.toHaveBeenCalled();
		expect(palette).not.toHaveBeenCalled();
		expect(snapshot).not.toHaveBeenCalled();
	});

	it("resolves overlapping regions added directly after a single-region pick", async () => {
		const schematic = wrapper();
		schematic.set_block(0, 0, 0, "minecraft:stone");
		schematic.set_block(0, 0, 2, "minecraft:stone");
		const { source, pick } = await openForPicking(schematic);
		source.hiddenCells.add("0,0,2");
		expect(pick()?.id).toBe("minecraft:stone");
		schematic.set_block_in_region("detail", 0, 0, 1, "minecraft:gold_block");
		expect(schematic.get_block_string(0, 0, 1)).toBe("minecraft:air");
		expect(pick()?.id).toBe("minecraft:gold_block");
	});

	it("follows the displayed layer through replacement and undo", async () => {
		const schematic = wrapper();
		schematic.set_block(0, 0, 0, "minecraft:stone");
		schematic.set_block(0, 0, 1, "minecraft:gold_block");
		const { viewer, pick } = await openForPicking(schematic);
		expect(pick()?.id).toBe("minecraft:gold_block");
		await viewer.setLayerView({ axis: "z", top: 0, single: true });
		expect(pick()?.id).toBe("minecraft:stone");
		await viewer.replaceBlockAt({ x: 0, y: 0, z: 0 }, "dirt");
		expect(pick()?.id).toBe("minecraft:dirt");
		await viewer.undoReplace();
		expect(pick()?.id).toBe("minecraft:stone");
	});
});

describe("SchematicViewer entity inspection", () => {
	it("keeps identical frames distinct, picks the nearest surface and respects visibility and layers", async () => {
		const schematic = wrapper();
		schematic.set_block(0, 0, 0, "minecraft:stone");
		schematic.set_block(0, 1, 0, "minecraft:stone");
		for (const z of [1.03125, 2.03125])
			schematic.addEntityFromSnbt(`{id:"minecraft:item_frame",Pos:[0.5d,0.5d,${z}d],Facing:3b}`);
		const { viewer, source, pick } = await openForPicking(schematic);
		const nearest = viewer.pick(50, 50);
		expect(nearest).toMatchObject({
			kind: "entity",
			id: "minecraft:item_frame",
			position: { x: 0.5, y: 0.5, z: 2.03125 },
			nbt: { Facing: 3 },
		});
		if (nearest?.kind !== "entity") throw new Error("missing frame");
		viewer.highlightEntity(nearest);
		expect((viewer as any).highlight.visible).toBe(true);
		expect(
			source
				.entityBounds(nearest)!
				.getSize(new THREE.Vector3())
				.toArray()
				.map((n: number) => +n.toFixed(5))
		).toEqual([0.75, 0.75, 0.0625]);
		expect(pick()?.id).toBe("minecraft:stone");
		viewer.setEntityHitboxesVisible(true);
		const instances = source.group.children.filter((child) => child instanceof THREE.InstancedMesh);
		expect(instances.length).toBeGreaterThan(0);
		viewer.setEntitiesVisible(false);
		expect(viewer.entitiesVisible).toBe(false);
		expect(source.group.getObjectByName("EntityHitboxes")?.visible).toBe(false);
		expect(instances.every((part) => !part.visible)).toBe(true);
		expect(viewer.pick(50, 50)).toMatchObject({ kind: "block", id: "minecraft:stone" });
		viewer.setEntitiesVisible(true);
		expect(instances.every((part) => part.visible)).toBe(true);
		expect(source.group.getObjectByName("EntityHitboxes")?.visible).toBe(true);
		expect(viewer.pick(50, 50)).toBe(nearest);
		await viewer.setLayerView({ top: 1, single: true });
		expect(viewer.pick(50, 50)).toBeNull();
		viewer.highlightEntity(nearest);
		expect((viewer as any).highlight.visible).toBe(false);
	});

	it("occludes an unbatched entity behind a wall and picks it through a hidden block", async () => {
		const schematic = wrapper();
		schematic.set_block(0, 0, 1, "minecraft:stone");
		schematic.addEntityFromSnbt('{id:"minecraft:experience_orb",Pos:[0.5d,0.5d,0.5d]}');
		const { viewer, source } = await openForPicking(schematic);
		expect(viewer.pick(50, 50)).toMatchObject({ kind: "block", id: "minecraft:stone" });
		source.hiddenCells.add("0,0,1");
		expect(viewer.pick(50, 50)).toMatchObject({ kind: "entity", id: "minecraft:experience_orb" });
	});

	it("counts frames and passengers once in the full source, including when hidden or rebuilt", async () => {
		const schematic = stairsBuild();
		schematic.set_block_in_region("detail", 6, 0, 0, "minecraft:diamond_block");
		for (const y of [0, 1])
			schematic.addEntityFromSnbt(`{id:"minecraft:item_frame",Pos:[0.5d,${y}.5d,0.5d],Facing:3b}`);
		schematic.addEntityFromSnbt(
			'{id:"minecraft:glow_item_frame",Pos:[2.5d,1.5d,0.5d],Passengers:[{id:"minecraft:vindicator",Invisible:1b}]}'
		);
		schematic.addEntityFromSnbt('{id:"minecraft:vindicator",Pos:[1.5d,1.5d,0.5d],Invisible:1b}');
		const { viewer } = await open(schematic);
		const verify = () => {
			const { items, notes } = viewer.getMaterialList();
			expect(items).toEqual(
				expect.arrayContaining([
					expect.objectContaining({ id: "minecraft:item_frame", count: 2 }),
					expect.objectContaining({ id: "minecraft:glow_item_frame", count: 1 }),
				])
			);
			expect(notes).toContainEqual(
				expect.objectContaining({ id: "minecraft:vindicator", count: 2 })
			);
			expect(count(viewer, "minecraft:item_frame")).toBe(0);
			expect(viewer.getInfo()?.blockCount).toBe(7);
		};
		verify();
		viewer.setEntitiesVisible(false);
		await viewer.setLayerView({ top: 0, single: true });
		verify();
		await viewer.replaceBlocks("stone", "dirt");
		verify();
		await viewer.undoReplace();
		verify();
	});
});

describe("SchematicViewer.setEntityHitboxesVisible", () => {
	it("toggles one helper without remeshing and follows viewer layer changes", async () => {
		const schematic = stairsBuild();
		for (const y of [0, 1])
			schematic.addEntityFromSnbt(`{id:"minecraft:item_frame",Pos:[1.5d,${y}.5d,0.5d],Facing:3b}`);
		const { viewer, source } = await open(schematic);
		const helper = (object: SchematicObject) =>
			object.group.getObjectByName("EntityHitboxes") as THREE.LineSegments<
				THREE.BufferGeometry,
				THREE.LineBasicMaterial
			>;
		const rebuild = vi.spyOn(source, "updateMesh");
		expect(viewer.entityHitboxesVisible).toBe(false);
		expect(helper(source)).toBeUndefined();
		expect(source.entityInstancingStats?.batches).toBeGreaterThan(0);

		viewer.setEntityHitboxesVisible(true);
		const lines = helper(source);
		expect(viewer.entityHitboxesVisible).toBe(true);
		expect(lines.geometry.index?.count).toBe(48);
		viewer.setEntityHitboxesVisible(true);
		expect(helper(source)).toBe(lines);
		expect(rebuild).not.toHaveBeenCalled();
		await viewer.setLayerView({ top: 0, single: true });
		const layer = (viewer as any).slice as SchematicObject;
		expect(helper(layer).geometry.index?.count).toBe(24);
		const dispose = vi.spyOn(helper(layer).geometry, "dispose");
		await viewer.setLayerView(null);
		expect(dispose).toHaveBeenCalledOnce();
		const release = vi.spyOn(lines.material, "dispose");
		viewer.setEntityHitboxesVisible(false);
		expect(release).toHaveBeenCalledOnce();
		expect(helper(source)).toBeUndefined();
	});
});

describe("SchematicViewer.replaceBlocks", () => {
	it("replaces every match, follows in materials and swaps in a fresh view", async () => {
		const schematic = stairsBuild();
		const { viewer, source, schematics } = await open(schematic);
		const items = viewer.getMaterialItems();
		expect(items.find(({ id }) => id === "minecraft:stone")?.count).toBe(4);

		const rebuild = vi.spyOn(source, "refreshOutdatedMeshes");
		const result = await viewer.replaceBlocks("stone", "minecraft:dirt");
		expect(result).toEqual({ from: "minecraft:stone", to: "minecraft:dirt", count: 4 });
		expect(state(schematic, 2, 0, 0)).toBe("minecraft:dirt");
		expect(count(viewer, "minecraft:stone")).toBe(0);
		expect(count(viewer, "minecraft:dirt")).toBe(4);
		expect(viewer.getMaterialItems().find(({ id }) => id === "minecraft:dirt")?.count).toBe(4);
		// the source kept its old meshes on screen until the copy was ready
		expect(rebuild).not.toHaveBeenCalled();
		const view = (viewer as any).slice as SchematicObject;
		expect(view).not.toBeNull();
		expect(view.schematicWrapper).toBe(schematic);
		expect(view.hasOutdatedMeshes).toBe(false);
		expect(view.group.visible).toBe(true);
		expect(source.group.visible).toBe(false);
		expect(viewer.replacements).toEqual([result]);
		expect(viewer.hasReplacements).toBe(true);

		// the next edit rebuilds the hidden source and swaps back, dropping the copy
		await viewer.replaceBlocks("dirt", "gold_block");
		expect((viewer as any).slice).toBeNull();
		expect(source.group.visible).toBe(true);
		expect(source.hasOutdatedMeshes).toBe(false);
		expect(schematics.has(view.name)).toBe(false);
		expect(count(viewer, "minecraft:gold_block")).toBe(4);
	});

	it("matches block states and carries properties over", async () => {
		const schematic = stairsBuild();
		const { viewer } = await open(schematic);

		const top = await viewer.replaceBlocks("oak_stairs[half=top]", "spruce_stairs");
		expect(top.count).toBe(1);
		expect(state(schematic, 0, 1, 0)).toBe(
			"minecraft:spruce_stairs[facing=east,half=top,shape=straight,waterlogged=true]"
		);
		expect(state(schematic, 1, 1, 0)).toMatch(/^minecraft:oak_stairs\[/);

		await viewer.replaceBlocks("oak_stairs", "oak_planks");
		expect(state(schematic, 1, 1, 0)).toBe("minecraft:oak_planks");

		await viewer.replaceBlocks("spruce_stairs", "oak_stairs[half=bottom]", {
			keepProperties: false,
		});
		expect(state(schematic, 0, 1, 0)).toBe("minecraft:oak_stairs[half=bottom]");
	});

	it("limits replacement to picked positions or a box", async () => {
		const schematic = stairsBuild();
		const { viewer } = await open(schematic);

		const one = await viewer.replaceBlockAt({ x: 3, y: 0, z: 0 }, "diamond_block");
		expect(one).toEqual({ from: "minecraft:stone", to: "minecraft:diamond_block", count: 1 });
		expect(count(viewer, "minecraft:stone")).toBe(3);

		const picked = await viewer.replaceBlocks("stone", "glass", {
			positions: [
				{ x: 0, y: 0, z: 0 },
				{ x: 0, y: 0, z: 0 },
				{ x: 3, y: 0, z: 0 },
			],
		});
		expect(picked.count).toBe(1);

		const boxed = await viewer.replaceBlocks("stone", "glass", {
			bounds: { min: [2, 0, 0], max: [2, 5, 5] },
		});
		expect(boxed.count).toBe(1);
		expect(state(schematic, 1, 0, 0)).toBe("minecraft:stone");
		expect(await viewer.replaceBlockAt({ x: 9, y: 9, z: 9 }, "glass")).toMatchObject({
			count: 0,
		});
	});

	it("undoes, resets and restores block entity data", async () => {
		const schematic = stairsBuild();
		schematic.setBlockWithNbt(3, 1, 0, "minecraft:chest[facing=north,type=single]", {
			CustomName: '"loot"',
		});
		const { viewer } = await open(schematic);

		await viewer.replaceBlocks("chest", "barrel");
		expect(state(schematic, 3, 1, 0)).toBe("minecraft:barrel[facing=north]");
		expect(schematic.get_block_entity(3, 1, 0)).toBeFalsy();
		await viewer.replaceBlocks("stone", "dirt");
		expect(viewer.replacements.map(({ to }) => to)).toEqual(["minecraft:barrel", "minecraft:dirt"]);

		expect(await viewer.undoReplace()).toBe(true);
		expect(count(viewer, "minecraft:stone")).toBe(4);
		expect(viewer.replacements).toHaveLength(1);
		expect(viewer.hasReplacements).toBe(true);

		await viewer.replaceBlocks("stone", "glass");
		expect(await viewer.resetReplacements()).toBe(true);
		expect(state(schematic, 3, 1, 0)).toBe("minecraft:chest[facing=north,type=single]");
		expect(schematic.get_block_entity(3, 1, 0)?.nbt?.CustomName).toBe('"loot"');
		expect(count(viewer, "minecraft:stone")).toBe(4);
		expect(count(viewer, "minecraft:glass")).toBe(0);
		expect(viewer.replacements).toEqual([]);
		expect(viewer.hasReplacements).toBe(false);
		expect(await viewer.undoReplace()).toBe(false);
		expect(await viewer.resetReplacements()).toBe(false);

		// undoing back to the loaded file clears the reset point too
		await viewer.replaceBlocks("stone", "glass");
		await viewer.undoReplace();
		expect(viewer.hasReplacements).toBe(false);
	});

	it("replaces blocks in every region of a multi-region build", async () => {
		const original = wrapper();
		original.set_block(0, 0, 0, "minecraft:stone");
		original.set_block_in_region("upper", 1, 2, 0, "minecraft:stone");
		original.set_block_in_region("upper", 2, 2, 0, "minecraft:gold_block");
		const schematic = wrapper();
		schematic.from_litematic(original.to_litematic());
		const { viewer } = await open(schematic);

		expect((await viewer.replaceBlocks("stone", "dirt")).count).toBe(2);
		expect(count(viewer, "minecraft:dirt")).toBe(2);
		expect(count(viewer, "minecraft:gold_block")).toBe(1);
		const exported = wrapper();
		const { blob } = viewer.exportAs("litematic");
		exported.from_litematic(new Uint8Array(await blob.arrayBuffer()));
		expect(state(exported, 1, 2, 0)).toBe("minecraft:dirt");
	});

	it("keeps a layer view and rebuilds only the visible layers", async () => {
		const schematic = stairsBuild();
		const { viewer, source } = await open(schematic);
		await viewer.setLayerView({ top: 0, single: true });
		const layer = (viewer as any).slice as SchematicObject;
		expect(layer.getMeshRenderingBounds().max.y).toBe(1);

		await viewer.replaceBlocks("stone", "dirt");
		const next = (viewer as any).slice as SchematicObject;
		expect(next).not.toBe(layer);
		expect(next.getMeshRenderingBounds().max.y).toBe(1);
		expect(next.hasOutdatedMeshes).toBe(false);
		expect(viewer.layerView).toEqual({ top: 0, single: true });
		expect(source.group.visible).toBe(false);

		await viewer.setLayerView(null);
		expect(source.group.visible).toBe(true);
		expect(source.hasOutdatedMeshes).toBe(false);
	});

	it("refuses unknown blocks and air as the block to replace", async () => {
		const { viewer } = await open(stairsBuild());
		await expect(viewer.replaceBlocks("stone", "stnoe")).rejects.toThrow(/unknown block/);
		await expect(viewer.replaceBlocks("air", "stone")).rejects.toThrow(/air/);
		await expect(viewer.replaceBlocks("stone[", "dirt")).rejects.toThrow(/not a block state/);
		// air as the target removes blocks
		expect((await viewer.replaceBlocks("stone", "air")).count).toBe(4);
		expect(count(viewer, "minecraft:stone")).toBe(0);
		// a failed edit doesn't block later ones
		expect((await viewer.replaceBlocks("oak_stairs", "oak_planks")).count).toBe(2);
		expect(await viewer.replaceBlocks("bedrock", "dirt")).toMatchObject({ count: 0 });
		expect(viewer.replacements).toHaveLength(2);
	});
});

describe("SchematicViewer material list", () => {
	it("matches legacy boat wood to inventory items and keeps unsupported vehicles in notes", async () => {
		const schematic = wrapper();
		schematic.set_block(0, 0, 0, "minecraft:stone");
		const { viewer } = await open(schematic);
		vi.spyOn(schematic, "get_entities").mockReturnValue([
			{ id: "minecraft:spawner_minecart" },
			{ id: "minecraft:chest_boat" },
			{ id: "minecraft:chest_boat", nbt: { Type: { String: "spruce" } } },
			{
				id: "boat",
				nbt: { Type: "bamboo", Passengers: [{ id: "boat", Type: "minecraft:dark_oak" }] },
			},
			{ id: "minecraft:dark_oak_boat" },
			{ id: "minecraft:chest_minecart" },
		]);
		const { items, notes } = viewer.getMaterialList();
		expect(items.filter(({ id }) => /(?:boat|minecart|raft)$/.test(id))).toMatchObject([
			{ id: "minecraft:dark_oak_boat", count: 2 },
			{ id: "minecraft:bamboo_raft", count: 1 },
			{ id: "minecraft:chest_minecart", count: 1 },
			{ id: "minecraft:spruce_chest_boat", count: 1 },
		]);
		expect(notes).toMatchObject([
			{ id: "minecraft:chest_boat", count: 1 },
			{ id: "minecraft:spawner_minecart", count: 1 },
		]);
	});

	it("counts using palette states, bookshelf contents and the full source after edits", async () => {
		const schematic = wrapper();
		const states = [
			[0, 0, "minecraft:oak_door[half=lower]"],
			[0, 1, "minecraft:oak_door[half=upper]"],
			[1, 1, "minecraft:oak_door[half=upper]"],
			[2, 0, "minecraft:oak_door[half=lower]"],
			[3, 0, "minecraft:stone_slab[type=double]"],
			[4, 0, "minecraft:water[level=0]"],
			[5, 0, "minecraft:water[level=8]"],
			[6, 0, "minecraft:bubble_column[drag=true]"],
			[7, 0, "minecraft:chiseled_bookshelf"],
			[8, 0, "minecraft:red_bed[part=foot]"],
			[9, 0, "minecraft:cyan_bed[part=foot,facing=east]"],
			[10, 0, "minecraft:cyan_bed[part=head,facing=east]"],
		] as const;
		for (const [x, y, state] of states) schematic.set_block_from_string(x, y, 0, state);
		schematic.set_block_from_string(8, 0, -1, "minecraft:red_bed[part=head]");
		schematic.setBlockEntity(
			7,
			0,
			0,
			"minecraft:chiseled_bookshelf",
			'{Items:[{Slot:0b,id:"minecraft:book",count:1},{Slot:1b,id:"minecraft:written_book",Count:1b}]}'
		);

		const { viewer } = await open(schematic);
		const list = viewer.getMaterialList();
		expect(list.items).toMatchObject([
			{ id: "minecraft:oak_door", count: 2 },
			{ id: "minecraft:stone_slab", count: 2 },
			{ id: "minecraft:water", count: 2 },
			{ id: "minecraft:book", count: 1 },
			{ id: "minecraft:chiseled_bookshelf", count: 1 },
			{ id: "minecraft:cyan_bed", count: 1 },
			{ id: "minecraft:red_bed", count: 1 },
			{ id: "minecraft:written_book", count: 1 },
		]);
		expect(list.notes).toMatchObject([{ id: "minecraft:oak_door", count: 2 }]);
		expect(viewer.getMaterialItems()).toEqual(list.items);
		list.items[0].count = 123;
		list.notes[0].count = 123;
		const fresh = viewer.getMaterialList();
		expect(fresh.items[0].count).toBe(2);
		expect(fresh.notes[0].count).toBe(2);
		expect(viewer.getInfo()?.blockCount).toBe(13);
		expect(count(viewer, "minecraft:oak_door")).toBe(4);
		expect(count(viewer, "minecraft:stone_slab")).toBe(1);
		expect(count(viewer, "minecraft:bubble_column")).toBe(1);

		await viewer.setLayerView({ top: 0, single: true });
		expect(viewer.getMaterialList()).toEqual(fresh);
		await viewer.replaceBlocks("chiseled_bookshelf", "stone");
		expect(viewer.getMaterialItems()).toEqual(
			expect.arrayContaining([expect.objectContaining({ id: "minecraft:stone", count: 1 })])
		);
		expect(viewer.getMaterialItems().some(({ id }) => id === "minecraft:book")).toBe(false);
	});
	it("refreshes cached counts when the source changes at the same revision", async () => {
		const first = wrapper();
		first.set_block(0, 0, 0, "minecraft:stone");
		const second = wrapper();
		second.set_block(0, 0, 0, "minecraft:dirt");
		const { viewer, source } = await open(first);
		const other = await open(second);
		expect(other.source.schematicRevision).toBe(source.schematicRevision);
		expect(viewer.getMaterialItems()).toMatchObject([{ id: "minecraft:stone", count: 1 }]);

		Object.assign(viewer, { source: other.source });
		expect(viewer.getMaterials()).toEqual([{ id: "minecraft:dirt", count: 1 }]);
		expect(viewer.getMaterialItems()).toMatchObject([{ id: "minecraft:dirt", count: 1 }]);
	});
});
