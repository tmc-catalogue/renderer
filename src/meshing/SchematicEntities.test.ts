import * as THREE from "three";
import init, { SchematicWrapper } from "nucleation";
import { assert, beforeAll, describe, expect, it, vi } from "vitest";
import { applyDisplayTransform, decodeEntityNbt, modelName } from "./EntityData";
import { SchematicEntities } from "./SchematicEntities";
import { instanceEntityMeshes } from "./EntityInstancing";
import { hasEntityModel } from "../cubane/EntityRenderer";
import metadata from "../viewer/minecraftMetadata.json";

vi.unmock("nucleation");
beforeAll(async () => {
	await init();
});

const bounds = { enabled: false, min: new THREE.Vector3(), max: new THREE.Vector3(2, 2, 2) };
const active = () => false;
function setup() {
	const block = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial());
	const assets = {
		block: vi.fn(async () => block),
		texture: vi.fn(async () => new THREE.Texture()),
	};
	return { builder: new SchematicEntities(assets), block, assets };
}

describe("schematic entities", () => {
	it.each([false, true])(
		"picks through transparent sprite pixels, instanced=%s",
		async (instanced) => {
			const pixels = new Uint8ClampedArray(2 * 2 * 4);
			pixels[3] = 255; // Only the upper left texel is visible.
			const texture = new THREE.Texture(new Image(2, 2));
			const getImageData = vi.fn(() => ({ data: pixels, width: 2, height: 2 }));
			const prototype: { getContext(id: "2d"): CanvasRenderingContext2D | null } =
				HTMLCanvasElement.prototype;
			const canvas = vi.spyOn(prototype, "getContext").mockReturnValue({
				drawImage: vi.fn(),
				getImageData,
			} as unknown as CanvasRenderingContext2D);
			const load = vi.spyOn(THREE.TextureLoader.prototype, "loadAsync").mockResolvedValue(texture);
			try {
				const { builder, assets } = setup();
				assets.block.mockResolvedValue(
					new THREE.Mesh(new THREE.BoxGeometry(0.75, 0.75, 1 / 16).translate(0, 0, 15 / 32))
				);
				const roots = await builder.build(
					[0, 1].map((x) => ({
						id: "item_frame",
						position: [x + 0.5, 0.5, 0.5],
						nbt: { Item: { id: "minecraft:diamond" }, Facing: 3, Invisible: x === 0 },
					})),
					bounds,
					active
				);
				const objects = instanced ? instanceEntityMeshes(roots, 2, builder.picking).objects : roots;
				const pick = (x: number, y: number) =>
					builder.picking.pick(
						objects,
						new THREE.Raycaster(new THREE.Vector3(x, y, 1), new THREE.Vector3(0, 0, -1))
					);
				expect(pick(-0.15, 0.15)?.entity.position.x).toBe(0.5);
				expect(pick(0.15, 0.15)).toBeUndefined();
				expect(pick(-0.15, -0.15)).toBeUndefined();
				// The second item has a real board visible through the sprite.
				expect(pick(1.15, 0.15)?.entity.position.x).toBe(1.5);
				expect(pick(1.15, 0.15)?.distance).toBeCloseTo(1 - 1 / 32);
				expect(getImageData).toHaveBeenCalledOnce();
			} finally {
				canvas.mockRestore();
				load.mockRestore();
			}
		}
	);

	it("uses axis-aligned game sizes including invisible mobs, interactions and hanging frames", async () => {
		const { builder } = setup();
		const position = [1.5, 1.5, 1.5];
		await builder.build(
			[
				{ id: "pig", position, nbt: { Invisible: 1, Rotation: [45, 0], Age: -12 } },
				{ id: "armor_stand", position, nbt: { Invisible: 1, Small: 1 } },
				{ id: "armor_stand", position, nbt: { Invisible: 1, Marker: 1 } },
				{ id: "interaction", position, nbt: { width: 2, height: 0.25 } },
				{ id: "item_frame", position, nbt: { Facing: 5 } },
				{ id: "item", position, nbt: { Age: -32768 } },
				{ id: "sulfur_cube", position, nbt: { Invisible: 1, Size: 1 } },
				{ id: "block_display", position },
				{ id: "unknown", position },
			],
			bounds,
			active
		);
		const lines = builder.hitboxes?.build();
		assert.isDefined(lines);
		const points = lines.geometry.getAttribute("position");
		expect(points.count).toBe(6 * 8);
		const boxes = Array.from({ length: 6 }, (_, i) =>
			new THREE.Box3().setFromArray(points.array.slice(i * 24, (i + 1) * 24))
		);
		const sizes = boxes.map((box) =>
			box
				.getSize(new THREE.Vector3())
				.toArray()
				.map((n) => +n.toFixed(5))
		);
		expect(sizes).toEqual([
			[0.45, 0.45, 0.45],
			[0.25, 0.9875, 0.25],
			[2, 0.25, 2],
			[1 / 16, 0.75, 0.75],
			[0.25, 0.25, 0.25],
			[0.98, 0.98, 0.98],
		]);
		expect(boxes[0].min.y).toBe(1);
		expect(boxes[3].getCenter(new THREE.Vector3()).toArray()).toEqual([1, 1, 1]);
	});

	it("places riders at their rendered positions and omits out-of-layer hitboxes", async () => {
		const { builder } = setup();
		const [root] = await builder.build(
			[
				{
					id: "item_frame",
					position: [1, 1, 1],
					nbt: { Facing: 4, Passengers: [{ id: "experience_orb" }] },
				},
				{ id: "item_frame", position: [1, 2, 1] },
			],
			{ ...bounds, enabled: true },
			active
		);
		const lines = builder.hitboxes?.build();
		assert.isDefined(lines);
		const points = lines.geometry.getAttribute("position");
		expect(points.count).toBe(16);
		const rider = root.getObjectByName("entity:experience_orb");
		assert.isDefined(rider);
		const box = new THREE.Box3().setFromArray(points.array.slice(0, 24));
		const feet = box.getCenter(new THREE.Vector3()).setY(box.min.y);
		expect(feet.distanceTo(rider.getWorldPosition(new THREE.Vector3()))).toBeLessThan(1e-6);
	});

	it("uses native fractional positions, typed NBT and all six frame facings", async () => {
		const wrapper = new SchematicWrapper();
		try {
			for (let i = 0; i < 6; i++)
				wrapper.addEntityFromSnbt(
					`{id:"minecraft:item_frame",Pos:[1.25d,1.5d,0.03125d],Facing:${i}b,Rotation:[90f,0f]}`
				);
			const { builder } = setup();
			const frames = await builder.build(wrapper.get_entities(), bounds, active);
			expect(frames).toHaveLength(6);
			const normals = frames.map((frame) =>
				new THREE.Vector3(0, 0, 1)
					.applyQuaternion(frame.quaternion)
					.toArray()
					.map((n) => Math.round(n) || 0)
			);
			expect(normals).toEqual([
				[0, -1, 0],
				[0, 1, 0],
				[0, 0, -1],
				[0, 0, 1],
				[-1, 0, 0],
				[1, 0, 0],
			]);
			expect(frames[0].position.toArray()).toEqual([0.75, 1, -0.46875]);
		} finally {
			wrapper.free();
		}
	});

	it("clips by source cell before centering and skips invalid or modded records", async () => {
		const { builder } = setup();
		const records = [-1, 0, 1.999, 2, NaN].map((x) => ({
			id: "minecraft:experience_orb",
			position: [x, 0, 0],
		}));
		records.push({ id: "mod:experience_orb", position: [0, 0, 0] });
		const result = await builder.build(records, { ...bounds, enabled: true }, active);
		expect(result.map((r) => r.position.x)).toEqual([-0.5, 1.499]);
		expect(await builder.build(records, bounds, () => true)).toEqual([]);
	});

	it("preserves NBT passengers and item compounds", () => {
		expect(
			decodeEntityNbt(
				'{"Passengers":{"List":[{"Compound":{"id":{"String":"minecraft:pig"}}}]},"Item":{"Compound":{"id":{"String":"minecraft:stone"}}}}'
			)
		).toEqual({ Passengers: [{ id: "minecraft:pig" }], Item: { id: "minecraft:stone" } });
	});

	it("uses the block state and isolates cached geometry and material", async () => {
		const { builder, block, assets } = setup();
		const record = {
			id: "block_display",
			position: [1, 2, 3],
			nbt: {
				block_state: { Name: "minecraft:oak_log", Properties: { axis: "x" } },
				transformation: { translation: [1, 2, 3], scale: [2, 1, 1] },
			},
		};
		const roots = await builder.build([record, record], bounds, active);
		expect(assets.block).toHaveBeenCalledWith("minecraft:oak_log[axis=x]");
		expect(assets.block).toHaveBeenCalledTimes(1);
		const mesh = roots[0].children[0].children[0] as THREE.Mesh;
		expect(mesh.geometry).not.toBe(block.geometry);
		expect(mesh.material).not.toBe(block.material);
		expect(mesh.getWorldPosition(new THREE.Vector3()).toArray()).toEqual([2.5, 4, 6]);
	});
	it("keeps row-major matrix translation and right rotation after scaling", () => {
		const group = new THREE.Group();
		applyDisplayTransform(group, [1, 0, 0, 3, 0, 1, 0, 4, 0, 0, 1, 5, 0, 0, 0, 1]);
		expect(new THREE.Vector3().applyMatrix4(group.matrix).toArray()).toEqual([3, 4, 5]);
		applyDisplayTransform(group, {
			scale: [2, 1, 1],
			right_rotation: { axis: [0, 0, 1], angle: Math.PI / 2 },
		});
		expect(new THREE.Vector3(1, 0, 0).applyMatrix4(group.matrix).y).toBeCloseTo(1);
	});
	it("shares item textures within one build and releases them exactly once", async () => {
		const texture = new THREE.Texture(document.createElement("img"));
		const dispose = vi.spyOn(texture, "dispose");
		const load = vi.spyOn(THREE.TextureLoader.prototype, "loadAsync").mockResolvedValue(texture);
		try {
			const { builder } = setup();
			const record = {
				id: "glow_item_frame",
				position: [0, 0, 0],
				nbt: { Item: { id: "minecraft:shulker_shell" }, Invisible: 1, ItemRotation: 2 },
			};
			const frames = await builder.build([record, record], bounds, active);
			expect(frames[0].children).toHaveLength(1);
			expect(frames[0].children[0].rotation.z).toBeCloseTo(-Math.PI / 2);
			expect(load).toHaveBeenCalledTimes(1);
			builder.dispose();
			builder.dispose();
			expect(dispose).toHaveBeenCalledTimes(1);
		} finally {
			load.mockRestore();
		}
	});
	it("uses the pack's regular and map frame models and centers the board on its anchor", async () => {
		const { builder, assets, block } = setup();
		block.geometry = new THREE.BoxGeometry(0.75, 0.75, 1 / 16).translate(0, 0, 15 / 32);
		const icon = vi
			.spyOn(THREE.TextureLoader.prototype, "loadAsync")
			.mockResolvedValue(new THREE.Texture());
		try {
			const position = [0.5, 0.5, 0.5];
			const [frame, map] = await builder.build(
				[
					{ id: "item_frame", position, nbt: { Facing: 3 } },
					{
						id: "glow_item_frame",
						position,
						nbt: { Facing: 5, Item: { id: "minecraft:filled_map" } },
					},
				],
				bounds,
				active
			);
			expect(assets.block).toHaveBeenCalledWith("minecraft:item_frame[map=false]");
			expect(assets.block).toHaveBeenCalledWith("minecraft:glow_item_frame[map=true]");
			for (const root of [frame, map]) {
				const box = new THREE.Box3().setFromObject(root.children[0]);
				expect(box.getCenter(new THREE.Vector3()).length()).toBeCloseTo(0);
			}
		} finally {
			icon.mockRestore();
		}
	});
	it("seats humanoid riders at the game's height and leaves other mobs standing", async () => {
		const { builder } = setup();
		const position = [0.5, 0.5, 0.5];
		const roots = await builder.build(
			["oak_boat", "minecart"].flatMap((id) =>
				["zombie", "villager"].map((rider) => ({
					id,
					position,
					nbt: { Passengers: [{ id: rider }] },
				}))
			),
			bounds,
			active
		);
		const riders = roots.map((root) => root.children.find((c) => c.userData.entityId)!);
		expect(riders.map((rider) => +rider.position.y.toFixed(4))).toEqual([
			-0.5125, 0.1875, -0.5125, 0.1875,
		]);
		const bent = riders.map((rider) => {
			let angle = 0;
			rider.traverse((part) => {
				if (part.children.length && /^left_leg/.test(part.name)) angle = part.rotation.x;
			});
			return angle > 1;
		});
		expect(bent).toEqual([true, false, true, false]);
	});
	it("keeps held items on the arm of a seated mob", async () => {
		const { builder } = setup();
		const zombie = { id: "zombie", HandItems: [{ id: "minecraft:iron_sword" }, {}] };
		const [standing, vehicle] = await builder.build(
			[
				{ id: "zombie", position: [0.5, 0.5, 0.5], nbt: zombie },
				{ id: "oak_boat", position: [0.5, 0.5, 0.5], nbt: { Passengers: [zombie] } },
			],
			bounds,
			active
		);
		const held = (root: THREE.Object3D) => {
			let item: THREE.Object3D | undefined;
			root.traverse((part) => {
				if (part.children.length && /^right_arm/.test(part.name))
					item ??= part.children.find(
						(child) => (child as THREE.Mesh).geometry?.type === "PlaneGeometry"
					);
			});
			assert.isDefined(item);
			root.updateWorldMatrix(true, true);
			return root.worldToLocal(item.getWorldPosition(new THREE.Vector3()));
		};
		const rest = held(standing);
		expect(rest.toArray().map((n) => +n.toFixed(2))).toEqual([-0.38, 0.85, 0.32]);
		const rider = vehicle.children.find((child) => child.userData.entityId)!;
		expect(held(rider).distanceTo(rest)).toBeGreaterThan(0.2);
	});
	it("uses the item's own model in frames at half size", async () => {
		const { assets } = setup();
		const item = vi.fn(async () => new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.5, 0.5)));
		const builder = new SchematicEntities({ ...assets, item });
		const [root] = await builder.build(
			[
				{
					id: "item_frame",
					position: [0.5, 0.5, 0.5],
					nbt: { Facing: 3, Invisible: 1, Item: { id: "minecraft:stone" } },
				},
			],
			bounds,
			active
		);
		expect(item).toHaveBeenCalledWith("stone");
		const size = new THREE.Box3().setFromObject(root).getSize(new THREE.Vector3());
		expect(size.toArray().map((n) => +n.toFixed(4))).toEqual([0.25, 0.25, 0.25]);
	});
	it("resolves bundled mob models, baby variants and custom geometry", () => {
		const ids = Object.keys(metadata.items)
			.filter((k) => k.endsWith("_spawn_egg"))
			.map((k) => k.slice(0, -10));
		expect(ids.filter((id) => !hasEntityModel(modelName(id, {}))).sort()).toEqual([
			"copper_golem",
			"nautilus",
			"zombie_nautilus",
		]);
		expect(modelName("pig", { variant: "minecraft:cold", Age: -1 })).toBe("cold_pig_baby");
		expect(modelName("pufferfish", { PuffState: 2 })).toBe("puffer_fish_big");
	});
});
