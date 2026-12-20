import { describe, expect, it } from "vitest";
import {
	blockStatePropertyKeys,
	formatBlockState,
	matchesBlockState,
	parseBlockState,
	replacementState,
	type BlockPropertyKeys,
} from "./BlockReplace";
import { isKnownBlock, listBlocks } from "./MaterialItems";

const STAIRS = new Set(["facing", "half", "shape"]);
const keys: BlockPropertyKeys = async (id) =>
	id.endsWith("_stairs")
		? STAIRS
		: id.endsWith("_planks")
			? new Set()
			: id.endsWith("_log")
				? new Set(["axis"])
				: id === "minecraft:basalt"
					? new Set(["axis"])
					: null;

describe("block state parsing", () => {
	it("adds the minecraft namespace and reads properties", () => {
		expect(parseBlockState(" Oak_Stairs[facing=east, half=top] ")).toEqual({
			id: "minecraft:oak_stairs",
			properties: { facing: "east", half: "top" },
		});
		expect(parseBlockState("create:shaft")).toEqual({ id: "create:shaft", properties: {} });
		expect(parseBlockState("stone[]")).toEqual({ id: "minecraft:stone", properties: {} });
	});

	it("rejects text that is not a block state", () => {
		for (const text of ["", "oak stairs", "stone[facing]", "stone[a=b=c]", "stone[facing=east"])
			expect(() => parseBlockState(text)).toThrow(/not a block state/);
	});

	it("formats with sorted keys like palette states", () => {
		expect(
			formatBlockState({ id: "minecraft:lever", properties: { powered: "false", face: "wall" } })
		).toBe("minecraft:lever[face=wall,powered=false]");
	});

	it("matches every state with the pattern's id and named properties", () => {
		const top = parseBlockState("oak_stairs[facing=east,half=top]");
		expect(matchesBlockState(parseBlockState("oak_stairs"), top)).toBe(true);
		expect(matchesBlockState(parseBlockState("oak_stairs[half=top]"), top)).toBe(true);
		expect(matchesBlockState(parseBlockState("oak_stairs[half=bottom]"), top)).toBe(false);
		expect(matchesBlockState(parseBlockState("spruce_stairs"), top)).toBe(false);
	});
});

describe("blockstate property keys", () => {
	it("reads variant keys and multipart conditions, including OR and AND", () => {
		expect(
			blockStatePropertyKeys({ variants: { "axis=x": {}, "axis=y": {}, "axis=z": {} } })
		).toEqual(new Set(["axis"]));
		expect(blockStatePropertyKeys({ variants: { "": {} } })).toEqual(new Set());
		expect(
			blockStatePropertyKeys({
				multipart: [
					{ apply: {} },
					{ when: { north: "true" }, apply: {} },
					{ when: { OR: [{ east: "true" }, { AND: [{ up: "true" }, { west: "low" }] }] } },
				],
			})
		).toEqual(new Set(["north", "east", "up", "west"]));
	});
});

describe("replacement state", () => {
	const old = parseBlockState("oak_stairs[facing=east,half=top,shape=straight,waterlogged=true]");

	it("keeps every property between blocks of the same shape", async () => {
		expect(await replacementState(old, parseBlockState("spruce_stairs"), true, keys)).toBe(
			"minecraft:spruce_stairs[facing=east,half=top,shape=straight,waterlogged=true]"
		);
	});

	it("keeps only the properties the new block uses for a different shape", async () => {
		expect(await replacementState(old, parseBlockState("oak_planks"), true, keys)).toBe(
			"minecraft:oak_planks"
		);
		const log = parseBlockState("oak_log[axis=x]");
		expect(await replacementState(log, parseBlockState("basalt"), true, keys)).toBe(
			"minecraft:basalt[axis=x]"
		);
	});

	it("lets properties written in the target win", async () => {
		expect(
			await replacementState(old, parseBlockState("spruce_stairs[half=bottom]"), true, keys)
		).toBe("minecraft:spruce_stairs[facing=east,half=bottom,shape=straight,waterlogged=true]");
	});

	it("uses the target as written without keepProperties", async () => {
		expect(await replacementState(old, parseBlockState("spruce_stairs"), false, keys)).toBe(
			"minecraft:spruce_stairs"
		);
	});

	it("keeps all properties when the new block's blockstate is unknown", async () => {
		expect(await replacementState(old, parseBlockState("mod:fancy_stairs"), true, keys)).toBe(
			"mod:fancy_stairs[facing=east,half=top,shape=straight,waterlogged=true]"
		);
	});
});

describe("block catalog", () => {
	it("lists named vanilla blocks without air", () => {
		const blocks = listBlocks();
		expect(blocks.find(({ id }) => id === "minecraft:oak_stairs")?.name).toBe("Oak Stairs");
		expect(blocks.some(({ id }) => /:(cave_|void_)?air$/.test(id))).toBe(false);
		expect(isKnownBlock("minecraft:stone")).toBe(true);
		expect(isKnownBlock("minecraft:stnoe")).toBe(false);
	});
});
