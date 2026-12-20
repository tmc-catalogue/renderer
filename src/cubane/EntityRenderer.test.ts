import { describe, expect, it, vi } from "vitest";

// Count which model chunks get fetched, with the real model list.
const fetched: string[] = [];
vi.mock("virtual:entity-models", async (importOriginal) => {
	const real = await importOriginal<typeof import("virtual:entity-models")>();
	const loaders = Object.fromEntries(
		Object.entries(real.loaders).map(([name, load]) => [
			name,
			() => {
				fetched.push(name);
				return load();
			},
		])
	);
	return { names: real.names, loaders };
});

const { entityModelNames, hasEntityModel, loadEntityModelData } = await import("./EntityRenderer");
const { SchematicEntities, modelsFor } = await import("../meshing/SchematicEntities");
const THREE = await import("three");

describe("on-demand entity models", () => {
	it("knows every model name without fetching any model", () => {
		expect(entityModelNames().length).toBeGreaterThan(300);
		expect(hasEntityModel("oak_chest_boat")).toBe(true);
		expect(hasEntityModel("not_a_mob")).toBe(false);
		expect(fetched).toEqual([]);
	});

	it("fetches a model once, however many callers ask", async () => {
		const first = loadEntityModelData("pig");
		const second = loadEntityModelData("pig");
		expect(first).toBe(second);
		const bytes = new Uint8Array(await first!);
		expect(new TextDecoder().decode(bytes.subarray(0, 4))).toBe("glTF");
		expect(fetched.filter((n) => n === "pig")).toEqual(["pig"]);
		expect(loadEntityModelData("not_a_mob")).toBeNull();
	});

	it("loads nothing for a schematic without entities", async () => {
		fetched.length = 0;
		const builder = new SchematicEntities({
			block: async () => null,
			texture: async () => new THREE.Texture(),
		});
		const bounds = { min: new THREE.Vector3(), max: new THREE.Vector3() };
		expect(await builder.build([], bounds, () => false)).toEqual([]);
		expect(fetched).toEqual([]);
	});

	it("requests exactly the models a schematic's entities need, all up front", () => {
		const out = modelsFor("sheep", { Passengers: [{ id: "minecraft:pig", Saddle: 1 }] });
		expect([...out].sort()).toEqual(["pig", "pig_saddle", "sheep", "sheep_wool"]);
		expect([
			...modelsFor("zombie", { equipment: { head: { id: "minecraft:iron_helmet" } } }),
		]).toEqual(["zombie", "armor_layer_1", "armor_layer_2"]);
	});
});
