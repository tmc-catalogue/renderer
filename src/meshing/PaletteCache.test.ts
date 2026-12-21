import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import * as THREE from "three";
import { faceMaterialRecipes, type FaceMaterialRecipe } from "../cubane/BlockMeshBuilder";
import {
	cacheableState,
	readCachedStates,
	replayCachedModel,
	replayCachedState,
	writeCachedStates,
} from "./PaletteCache";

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

describe("persisted palette generations", () => {
	const a = { matrix: [1], parts: [] };
	const b = { matrix: [2], parts: [] };
	const stores = { meta: new Map(), states: new Map() };

	// happy-dom lacks IndexedDB. Run transactions in creation order, including requests
	// added from success handlers, and discard pending writes on synchronous abort.
	const transaction = vi.fn(() => {
		const pending: Array<() => void> = [];
		let aborted = false;
		const tx = {
			oncomplete: () => {},
			onabort: () => {},
			abort: () => (aborted = true),
			objectStore(name: keyof typeof stores) {
				const store = stores[name];
				return {
					get(key: string) {
						const request = { result: undefined as unknown, onsuccess: () => {} };
						pending.push(() => {
							request.result = store.get(key);
							request.onsuccess();
						});
						return request;
					},
					clear: () => pending.push(() => store.clear()),
					put(value: unknown, key: string) {
						const copy = structuredClone(value);
						pending.push(() => store.set(key, copy));
					},
				};
			},
		};
		queueMicrotask(() => {
			for (const run of pending) {
				if (aborted) break;
				run();
			}
			if (aborted) tx.onabort();
			else tx.oncomplete();
		});
		return tx;
	});

	beforeAll(() => {
		vi.stubGlobal("indexedDB", {
			open() {
				const request = { result: { transaction }, onsuccess: () => {} };
				queueMicrotask(() => request.onsuccess());
				return request;
			},
		});
	});
	afterAll(() => vi.unstubAllGlobals());
	beforeEach(() => {
		stores.meta.clear();
		stores.states.clear();
		transaction.mockClear();
	});

	it("keeps overlapping reads and writes in their own generation", async () => {
		const [, first, , second] = await Promise.all([
			writeCachedStates("A", [
				["stone", a],
				["dirt", a],
			]),
			readCachedStates("A", ["stone"]),
			writeCachedStates("B", [["stone", b]]),
			readCachedStates("B", ["stone", "dirt"]),
		]);
		expect(first).toEqual(new Map([["stone", a]]));
		expect(second).toEqual(new Map([["stone", b]]));
		expect(transaction).toHaveBeenCalledTimes(4);
		expect(transaction).toHaveBeenNthCalledWith(1, ["states", "meta"], "readwrite");
		expect(transaction).toHaveBeenNthCalledWith(2, ["states", "meta"], "readonly");
	});

	it("keeps existing entries on a pack miss and adds new entries for the same pack", async () => {
		await writeCachedStates("A", [["stone", a]]);
		expect(await readCachedStates("B", ["stone"])).toEqual(new Map());
		await writeCachedStates("A", [["dirt", b]]);
		expect(await readCachedStates("A", ["stone", "dirt"])).toEqual(
			new Map([
				["stone", a],
				["dirt", b],
			])
		);
	});

	it("cannot mix a late write from an older pack into the current pack", async () => {
		await writeCachedStates("A", [["stone", a]]);
		await Promise.all([
			writeCachedStates("B", [["stone", b]]),
			writeCachedStates("A", [["dirt", a]]),
		]);
		expect(await readCachedStates("B", ["stone", "dirt"])).toEqual(new Map());
		expect(await readCachedStates("A", ["stone", "dirt"])).toEqual(new Map([["dirt", a]]));
	});

	it("aborts a generation switch if a state cannot be cloned", async () => {
		await writeCachedStates("A", [["stone", a]]);
		const invalid = { ...b, uncloneable: () => {} };
		await writeCachedStates("B", [
			["stone", b],
			["dirt", invalid],
		]);
		expect(await readCachedStates("A", ["stone"])).toEqual(new Map([["stone", a]]));
	});
});
