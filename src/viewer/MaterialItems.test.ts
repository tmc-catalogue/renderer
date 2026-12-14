import { describe, expect, it } from "vitest";
import { countMaterialItems, getBlockDisplay } from "./MaterialItems";

describe("viewer material items", () => {
	it("combines the inventory items behind placed variants", () => {
		const input = [
			{ id: "minecraft:redstone_wall_torch", count: 196 },
			{ id: "minecraft:redstone_torch", count: 4 },
			{ id: "minecraft:redstone_wire", count: 2 },
			{ id: "minecraft:spruce_wall_sign", count: 4 },
			{ id: "minecraft:spruce_sign", count: 14 },
		];
		expect(countMaterialItems(input)).toMatchObject([
			{ id: "minecraft:redstone_torch", name: "Redstone Torch", count: 200, packing: "3 st + 8" },
			{ id: "minecraft:spruce_sign", count: 18, stackSize: 16, packing: "1 st + 2" },
			{ id: "minecraft:redstone", name: "Redstone Dust", count: 2, packing: "" },
		]);
		expect(input).toHaveLength(5);
	});

	it("uses the actual stack size for full and partial shulkers", () => {
		expect(
			countMaterialItems([
				{ id: "minecraft:tnt", count: 3049 },
				{ id: "minecraft:shulker_box", count: 27 },
				{ id: "minecraft:spruce_sign", count: 432 },
			])
		).toMatchObject([
			{ name: "TNT", packing: "1 sh + 20 st + 41" },
			{ name: "Spruce Sign", packing: "1 sh" },
			{ name: "Shulker Box", packing: "1 sh" },
		]);
	});

	it("uses the corresponding item art when a block has no vanilla sprite", () => {
		const [dust] = countMaterialItems([{ id: "minecraft:redstone_wire", count: 1 }]);
		expect(getBlockDisplay("minecraft:redstone_wire")).toEqual({
			name: "Redstone Wire",
			iconUrl: dust.iconUrl,
		});
	});

	it("finds exact block art and keeps unknown namespaces distinct", () => {
		expect(getBlockDisplay("minecraft:spruce_wall_sign")).toEqual({
			name: "Spruce Wall Sign",
			iconUrl: expect.stringMatching(/^data:image\/png;base64,iVBORw0KGgo/),
		});
		expect(countMaterialItems([{ id: "other:redstone_wire", count: 100 }])).toMatchObject([
			{ id: "other:redstone_wire", count: 100, stackSize: null, packing: "", iconUrl: null },
		]);
	});
});
