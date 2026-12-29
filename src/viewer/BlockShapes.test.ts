import { describe, expect, it } from "vitest";
import * as THREE from "three";
import { BlockShapes, isPickable } from "./BlockShapes";

describe("block shape picking", () => {
	it("never targets fluids, fire or invisible technical blocks", () => {
		for (const state of ["minecraft:water[level=0]", "minecraft:lava", "minecraft:fire[age=3]"])
			expect(isPickable(state)).toBe(false);
		expect(isPickable("minecraft:soul_fire")).toBe(false);
		expect(isPickable("minecraft:oak_slab[type=bottom,waterlogged=true]")).toBe(true);
		expect(isPickable("minecraft:fire_coral")).toBe(true);
	});

	it("passes through the empty part of a cell to what lies behind", async () => {
		// a bottom slab, built off-origin inside its group like the model builder does
		const root = new THREE.Group();
		const slab = new THREE.Mesh(new THREE.BoxGeometry(1, 0.5, 1));
		slab.position.y = -0.25;
		root.add(slab);
		const shapes = new BlockShapes(async () => root);
		await shapes.prefetch(["minecraft:stone_slab[type=bottom]"]);
		const ray = (y: number) =>
			new THREE.Ray(new THREE.Vector3(-3, y, 0), new THREE.Vector3(1, 0, 0));
		expect(shapes.hit("minecraft:stone_slab[type=bottom]", ray(-0.25))).toBe(true);
		expect(shapes.hit("minecraft:stone_slab[type=bottom]", ray(0.25))).toBe(false);
		expect(shapes.box("minecraft:stone_slab[type=bottom]").max.y).toBeCloseTo(0);
	});

	it("reports whether a shape has loaded", async () => {
		const shapes = new BlockShapes(async () => new THREE.Mesh(new THREE.BoxGeometry(1, 1, 0.1)));
		expect(shapes.has("minecraft:ladder")).toBe(false);
		await shapes.prefetch(["minecraft:ladder"]);
		expect(shapes.has("minecraft:ladder")).toBe(true);
		expect(shapes.box("minecraft:ladder").max.z).toBeCloseTo(0.05);
	});

	it("treats a shape it hasn't loaded, or an empty model, as a full cube", async () => {
		const shapes = new BlockShapes(async () => new THREE.Group());
		const ray = new THREE.Ray(new THREE.Vector3(-3, 0.4, 0), new THREE.Vector3(1, 0, 0));
		expect(shapes.hit("minecraft:chest", ray)).toBe(true);
		await shapes.prefetch(["minecraft:chest"]);
		expect(shapes.hit("minecraft:chest", ray)).toBe(true);
	});
});
