import * as THREE from "three";
import init, { SchematicWrapper } from "nucleation";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { applyDisplayTransform, decodeEntityNbt, modelName } from "./EntityData";
import { SchematicEntities } from "./SchematicEntities";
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
