import * as THREE from "three";
import { describe, expect, it, vi } from "vitest";

// GLB textures need a browser to decode, so stand in a model shaped like GLTFLoader's
// output: one textured part whose map is tagged sRGB.
vi.mock("../cubane/EntityRenderer", () => ({
	hasEntityModel: () => true,
	loadEntityModelData: () => null,
	loadEntityModel: async () => {
		const map = new THREE.Texture();
		map.colorSpace = THREE.SRGBColorSpace;
		const scene = new THREE.Group();
		scene.add(new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshStandardMaterial({ map })));
		return scene;
	},
}));

const { SchematicEntities } = await import("./SchematicEntities");

const bounds = { enabled: false, min: new THREE.Vector3(), max: new THREE.Vector3() };
function build(id: string, nbt: Record<string, unknown> = {}) {
	const builder = new SchematicEntities({
		block: async () => null,
		texture: async () => new THREE.Texture(),
	});
	return builder.build(
		[{ id: "minecraft:" + id, position: [0, 0, 0], nbt: JSON.stringify(nbt) } as any],
		bounds,
		() => false
	);
}
function materials(root: THREE.Object3D) {
	const found: THREE.MeshStandardMaterial[] = [];
	root.traverse((node) => {
		if (node instanceof THREE.Mesh) found.push(node.material);
	});
	return found;
}

describe("entity colours", () => {
	it("samples mob and skin textures like block textures, without an sRGB decode", async () => {
		const [cow] = await build("cow");
		const [cat] = await build("cat", { variant: { String: "minecraft:black" } });
		const maps = [...materials(cow), ...materials(cat)].map((m) => m.map!);
		expect(maps.length).toBeGreaterThan(1);
		for (const map of maps) expect(map.colorSpace).toBe(THREE.NoColorSpace);
	});

	it("multiplies sheep wool by the dye value as stored", async () => {
		const [sheep] = await build("sheep", { Color: { Byte: 14 } });
		const wool = materials(sheep).find((m) => m.color.getHex() !== 0xffffff)!;
		// Red dye 0xb02e26 stays 0.69, 0.18, 0.15 rather than decoding to 0.43, 0.03, 0.02.
		expect(wool.color.r).toBeCloseTo(0xb0 / 255, 5);
		expect(wool.color.g).toBeCloseTo(0x2e / 255, 5);
		expect(wool.color.b).toBeCloseTo(0x26 / 255, 5);
	});

	it("keeps item frame boards at their stored colour", async () => {
		const [frame] = await build("item_frame", { Facing: { Byte: 3 } });
		const colors = materials(frame).map((m) => m.color.getHex(THREE.LinearSRGBColorSpace));
		expect(colors).toContain(0xae7645);
		expect(colors).toContain(0x77432a);
	});
});
