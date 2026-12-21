import * as THREE from "three";
import init, { SchematicWrapper } from "nucleation";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { customName, decodeEntityNbt, hitboxHeight, isUpsideDown } from "./EntityData";
import { instanceEntityMeshes } from "./EntityInstancing";
import { SchematicEntities } from "./SchematicEntities";
import metadata from "../viewer/minecraftMetadata.json";

vi.unmock("nucleation");
// Bundled GLB models need a browser to decode their textures; a stand-in body is enough
// here. Clones share geometry and material, as the real templates do.
vi.mock("../cubane/EntityRenderer", () => {
	const geometry = new THREE.BoxGeometry(0.6, 0.8, 1).translate(0, 0.4, 0);
	const material = new THREE.MeshLambertMaterial();
	return {
		hasEntityModel: (name: string) => name === "pig" || name === "cow",
		loadEntityModelData: () => null,
		loadEntityModel: async () => {
			const scene = new THREE.Group();
			scene.add(new THREE.Mesh(geometry, material));
			return scene;
		},
	};
});
beforeAll(async () => {
	await init();
});

const bounds = { enabled: false, min: new THREE.Vector3(), max: new THREE.Vector3() };
const active = () => false;
function builder() {
	const block = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial());
	return new SchematicEntities({
		block: async () => block,
		texture: async () => new THREE.Texture(),
	});
}
/** World up of the first mesh under an entity root. */
function meshUp(root: THREE.Object3D) {
	root.updateMatrixWorld(true);
	let up: THREE.Vector3 | undefined;
	root.traverse((o) => {
		if (!up && (o as THREE.Mesh).isMesh)
			up = new THREE.Vector3(0, 1, 0).transformDirection(o.matrixWorld);
	});
	return up!;
}

describe("Dinnerbone and Grumm", () => {
	it("reads the custom name in every stored form", () => {
		const forms: [unknown, string][] = [
			["Dinnerbone", "Dinnerbone"], // before 1.13
			['{"text":"Dinnerbone"}', "Dinnerbone"], // 1.13 to 1.21.4
			['"Grumm"', "Grumm"],
			['{"text":"Dinner","extra":[{"text":"bone","color":"red"}]}', "Dinnerbone"],
			['[{"text":"Gr"},"umm"]', "Grumm"],
			[{ text: "Dinnerbone", bold: true }, "Dinnerbone"], // 1.21.5 and later
			[[{ "": "Din" }, { text: "nerbone" }], "Dinnerbone"],
			["§cDinner§lbone", "Dinnerbone"],
			["{not json", "{not json"],
			[undefined, ""],
		];
		for (const [CustomName, text] of forms) expect(customName({ CustomName })).toBe(text);
	});

	it("flips living mobs only, by exact name", () => {
		expect(isUpsideDown("sheep", { CustomName: '{"text":"Grumm"}' })).toBe(true);
		for (const name of ["dinnerbone", "Dinnerbone ", "Notch", ""])
			expect(isUpsideDown("sheep", { CustomName: name })).toBe(false);
		// Not living, or a renderer that skips the check in vanilla.
		for (const id of [
			"armor_stand",
			"squid",
			"glow_squid",
			"ender_dragon",
			"oak_boat",
			"minecart",
			"item_frame",
			"painting",
			"item",
			"block_display",
			"end_crystal",
		])
			expect(isUpsideDown(id, { CustomName: "Dinnerbone" })).toBe(false);
	});

	it("covers every mob with a spawn egg", () => {
		const skipped = ["squid", "glow_squid", "ender_dragon", "armor_stand", "player", "mannequin"];
		const missing = Object.keys(metadata.items)
			.filter((k) => k.endsWith("_spawn_egg"))
			.map((k) => k.slice(0, -10))
			.filter((id) => !skipped.includes(id))
			.filter((id) => !isUpsideDown(id, { CustomName: "Dinnerbone" }));
		expect(missing).toEqual([]);
	});

	it("uses the hitbox height the game lifts by", () => {
		expect(hitboxHeight("sheep", {})).toBeCloseTo(1.3);
		expect(hitboxHeight("sheep", { Age: -24000 })).toBeCloseTo(0.65);
		expect(hitboxHeight("slime", { Size: 3 })).toBeCloseTo(2.08);
		expect(hitboxHeight("pufferfish", { PuffState: 0 })).toBeCloseTo(0.35);
		expect(hitboxHeight("salmon", { type: "large" })).toBeCloseTo(0.6);
		expect(hitboxHeight("nautilus", {})).toBeNull();
	});

	it("turns named schematic mobs over in place, keeping their facing", async () => {
		const wrapper = new SchematicWrapper();
		try {
			for (const [x, name] of [
				[0, ""],
				[2, 'CustomName:{text:"Dinnerbone"},'],
				[4, `CustomName:'{"text":"Grumm"}',`],
				[6, 'CustomName:"Dinnerbone",'],
			] as const)
				wrapper.addEntityFromSnbt(
					`{id:"minecraft:pig",${name}Pos:[${x}.5d,0d,0.5d],Rotation:[90f,0f]}`
				);
			const roots = await builder().build(wrapper.get_entities(), bounds, active);
			expect(roots).toHaveLength(4);
			const [plain, ...named] = roots;
			expect(plain.getObjectByName("upside_down")).toBeUndefined();
			expect(meshUp(plain).y).toBeCloseTo(1);
			for (const root of named) {
				const turned = root.getObjectByName("upside_down")!;
				expect(turned.parent).toBe(root);
				expect(turned.position.y).toBeCloseTo(1.0); // pig hitbox 0.9 + 0.1
				expect(meshUp(root).y).toBeCloseTo(-1);
				// Same facing as the upright pig: a half turn around the facing axis.
				const forward = (o: THREE.Object3D) =>
					new THREE.Vector3(0, 0, 1).transformDirection(o.matrixWorld);
				expect(forward(turned).distanceTo(forward(plain))).toBeLessThan(1e-6);
				// The model hangs from the lifted pivot; its top sits near the ground.
				const box = new THREE.Box3().setFromObject(root);
				expect(box.max.y - root.position.y).toBeCloseTo(1.0, 1);
			}
		} finally {
			wrapper.free();
		}
	});

	it("keeps the flip when parts are instanced", async () => {
		const records = [0, 1, 2, 3].map((x) => ({
			id: "minecraft:cow",
			position: [x * 2, 0, 0],
			nbt: x % 2 ? { CustomName: { text: "Grumm" } } : {},
		}));
		const roots = await builder().build(records, bounds, active);
		const { objects, stats } = instanceEntityMeshes(roots);
		expect(stats.batches).toBeGreaterThan(0);
		const batch = objects.find(
			(o) => (o as THREE.InstancedMesh).isInstancedMesh
		) as THREE.InstancedMesh;
		const ups = Array.from({ length: batch.count }, (_, i) => {
			const m = new THREE.Matrix4();
			batch.getMatrixAt(i, m);
			return Math.sign(new THREE.Vector3(0, 1, 0).transformDirection(m).y);
		});
		expect(ups).toEqual([1, -1, 1, -1]);
	});

	it("decodes Nucleation's typed compound names", () => {
		const data = decodeEntityNbt('{"CustomName":{"Compound":{"text":{"String":"Dinnerbone"}}}}');
		expect(isUpsideDown("cow", data)).toBe(true);
	});
});
