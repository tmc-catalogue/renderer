import { describe, expect, it } from "vitest";
import { countMaterialItems, countMaterialList, getBlockDisplay } from "./MaterialItems";
import metadata from "./minecraftMetadata.json";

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

describe("survival material rules", () => {
	const rows = (entries: [id: string, count: number, properties?: Record<string, string>][]) =>
		countMaterialList(entries.map(([id, count, properties]) => ({ id, count, properties })));
	const totals = (list: ReturnType<typeof rows>) =>
		Object.fromEntries(list.items.map(({ id, count }) => [id, count]));

	it("resolves every bundled vanilla block to known items, water, or an explicit omission", () => {
		const items = new Set(Object.keys(metadata.items).map((id) => `minecraft:${id}`));
		items.add("minecraft:water");
		const list = rows(Object.keys(metadata.blocks).map((id) => [`minecraft:${id}`, 1]));
		expect(list.items.filter(({ id }) => !items.has(id)).map(({ id }) => id)).toEqual([]);
	});

	it("counts source fluids and bubble columns with distinct water and lava units", () => {
		const list = rows([
			["minecraft:water", 1],
			["minecraft:water", 2, { level: "0" }],
			["minecraft:water", 80, { level: "7" }],
			["minecraft:water", 80, { level: "8" }],
			["minecraft:bubble_column", 3, { drag: "false" }],
			["minecraft:bubble_column", 4, { drag: "true" }],
			["minecraft:lava", 13],
			["minecraft:lava", 27, { level: "0" }],
			["minecraft:lava", 80, { level: "1" }],
			["minecraft:lava", 80, { level: "15" }],
			["minecraft:oak_slab", 2, { waterlogged: "true" }],
		]);
		expect(totals(list)).toEqual({
			"minecraft:lava_bucket": 40,
			"minecraft:water": 10,
			"minecraft:oak_slab": 2,
		});
		expect(list.items).toEqual(
			expect.arrayContaining([
				expect.objectContaining({ name: "Water", stackSize: null, packing: "" }),
				expect.objectContaining({ name: "Lava Bucket", stackSize: 1, packing: "1 sh + 13" }),
			])
		);
		expect(list.notes).toMatchObject([{ id: "minecraft:oak_slab", count: 2 }]);
	});

	it.each([
		[26, ""],
		[27, "1 sh"],
		[40, "1 sh + 13"],
		[54, "2 sh"],
	])("packs %i unstackable items as %s", (count, packing) => {
		expect(rows([["minecraft:saddle", count]]).items[0]).toMatchObject({ stackSize: 1, packing });
	});

	it("totals assemblies, layered blocks, clusters and faces by state", () => {
		expect(
			totals(
				rows([
					["minecraft:oak_door", 1, { half: "lower" }],
					["minecraft:oak_door", 1, { half: "upper" }],
					["minecraft:straw_bed", 1, { part: "foot" }],
					["minecraft:straw_bed", 1, { part: "head" }],
					["minecraft:small_dripleaf", 1, { half: "lower" }],
					["minecraft:small_dripleaf", 1, { half: "upper" }],
					["minecraft:stone_slab", 2, { type: "double" }],
					["minecraft:stone_slab", 1, { type: "top" }],
					["minecraft:red_candle", 3, { candles: "4", lit: "true" }],
					["minecraft:snow", 1, { layers: "8" }],
					["minecraft:leaf_litter", 1, { segment_amount: "3" }],
					["minecraft:sea_pickle", 1, { pickles: "4" }],
					["minecraft:turtle_egg", 1, { eggs: "4", hatch: "2" }],
					["minecraft:wildflowers", 2, { flower_amount: "3" }],
					["minecraft:pink_petals", 2, { flower_amount: "4" }],
					["minecraft:glow_lichen", 1, { up: "true", south: "false", west: "true" }],
					["minecraft:resin_clump", 1, { down: "true", north: "true" }],
					["minecraft:pale_moss_carpet", 1, { bottom: "true", west: "low" }],
					["minecraft:pale_moss_carpet", 1, { bottom: "false", west: "tall" }],
					["minecraft:chest", 1, { type: "left" }],
					["minecraft:chest", 1, { type: "right" }],
					["mod:stone_slab", 1, { type: "double" }],
				])
			)
		).toEqual({
			"minecraft:chest": 2,
			"minecraft:glow_lichen": 2,
			"minecraft:leaf_litter": 3,
			"minecraft:oak_door": 1,
			"minecraft:pale_moss_carpet": 1,
			"minecraft:pink_petals": 8,
			"minecraft:red_candle": 12,
			"minecraft:resin_clump": 2,
			"minecraft:sea_pickle": 4,
			"minecraft:small_dripleaf": 1,
			"minecraft:snow": 8,
			"minecraft:stone_slab": 5,
			"minecraft:straw_bed": 1,
			"minecraft:turtle_egg": 4,
			"minecraft:wildflowers": 6,
			"mod:stone_slab": 1,
		});
	});

	it("uses planting inputs, expands composites and reports setup requirements", () => {
		const list = rows([
			["minecraft:piston_head", 290],
			["minecraft:moving_piston", 2],
			["minecraft:piston", 3],
			["minecraft:sticky_piston", 1],
			["minecraft:wheat", 5, { age: "7" }],
			["minecraft:attached_melon_stem", 1],
			["minecraft:melon_stem", 2],
			["minecraft:pitcher_crop", 1, { half: "lower" }],
			["minecraft:pitcher_crop", 1, { half: "upper" }],
			["minecraft:tall_seagrass", 1, { half: "lower" }],
			["minecraft:tall_seagrass", 1, { half: "upper" }],
			["minecraft:big_dripleaf_stem", 3],
			["minecraft:shelf_mushroom", 1, { age: "1" }],
			["minecraft:mangrove_propagule", 1, { hanging: "true", age: "2" }],
			["minecraft:mangrove_propagule", 1, { hanging: "false" }],
			["minecraft:potted_azalea_bush", 2],
			["minecraft:potted_open_eyeblossom", 1],
			["minecraft:pink_candle_cake", 2],
			["minecraft:candle_cake", 1],
			["minecraft:water_cauldron", 2, { level: "1" }],
			["minecraft:water_cauldron", 1, { level: "3" }],
			["minecraft:cauldron", 4],
			["minecraft:bedrock", 1],
			["minecraft:dead_tube_coral_wall_fan", 3],
			["minecraft:farmland", 2],
			["minecraft:respawn_anchor", 1, { charges: "3" }],
		]);
		expect(totals(list)).toEqual({
			"minecraft:azalea": 2,
			"minecraft:bone_meal": 8,
			"minecraft:cake": 3,
			"minecraft:candle": 1,
			"minecraft:cauldron": 7,
			"minecraft:dead_tube_coral_fan": 3,
			"minecraft:dirt": 2,
			"minecraft:flower_pot": 3,
			"minecraft:glowstone": 3,
			"minecraft:mangrove_propagule": 1,
			"minecraft:melon_seeds": 3,
			"minecraft:open_eyeblossom": 1,
			"minecraft:pink_candle": 2,
			"minecraft:piston": 3,
			"minecraft:pitcher_pod": 1,
			"minecraft:respawn_anchor": 1,
			"minecraft:seagrass": 1,
			"minecraft:shelf_mushroom": 1,
			"minecraft:sticky_piston": 1,
			"minecraft:wheat_seeds": 5,
		});
		expect(list.notes).toMatchObject([
			{ id: "minecraft:bedrock", count: 1 },
			{ id: "minecraft:farmland", count: 2 },
			{ id: "minecraft:mangrove_propagule", count: 1 },
			{ id: "minecraft:water_cauldron", count: 2, message: "Fill with water (level 1)" },
			{ id: "minecraft:water_cauldron", count: 1, message: "Fill with water (level 3)" },
		]);
	});
});
