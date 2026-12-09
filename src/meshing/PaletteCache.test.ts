import { describe, expect, it } from "vitest";
import * as THREE from "three";
import { faceMaterialRecipes, type FaceMaterialRecipe } from "../cubane/BlockMeshBuilder";
import { cacheableState, replayCachedModel, replayCachedState } from "./PaletteCache";

const recipe: FaceMaterialRecipe = {
	texturePath: "block/stone",
	direction: "up",
	useAtlas: true,
	side: THREE.FrontSide,
};

function part() {
	const material = new THREE.MeshStandardMaterial({ alphaTest: 0.5 });
	faceMaterialRecipes.set(material, recipe);
	// Assembly can change flags after a material is built from its recipe.
	material.transparent = true;
	material.depthWrite = false;
	material.side = THREE.DoubleSide;
	return { geometry: new THREE.PlaneGeometry(), material };
}

describe("palette cache", () => {
	it("replays geometry and post-recipe material flags", async () => {
		const root = new THREE.Group();
		root.position.set(0.5, 0, 0.5);
		const source = part();
		const state = cacheableState(root, [source])!;
		const materialFromRecipe = async (r: FaceMaterialRecipe) => {
			expect(r).toEqual(recipe);
			return new THREE.MeshStandardMaterial();
		};

		const [replayed] = await replayCachedState(state, materialFromRecipe);
		expect(Array.from(replayed.geometry.getAttribute("position").array)).toEqual(
			Array.from(source.geometry.getAttribute("position").array)
		);
		expect(Array.from(replayed.geometry.index!.array)).toEqual(
			Array.from(source.geometry.index!.array)
		);
		expect(replayed.material).toMatchObject({
			transparent: true,
			depthWrite: false,
			alphaTest: 0.5,
			side: THREE.DoubleSide,
		});
		// Each replay owns its arrays, so one consumer cannot detach another's.
		const [again] = await replayCachedState(state, materialFromRecipe);
		expect(again.geometry.getAttribute("position").array).not.toBe(
			replayed.geometry.getAttribute("position").array
		);

		const model = await replayCachedModel(state, materialFromRecipe);
		expect(model.position.toArray()).toEqual([0.5, 0, 0.5]);
		expect(model.children).toHaveLength(1);
	});

	it("refuses parts whose material has no recipe", () => {
		const geometry = new THREE.PlaneGeometry();
		expect(
			cacheableState(new THREE.Group(), [{ geometry, material: new THREE.MeshBasicMaterial() }])
		).toBeNull();
	});
});
