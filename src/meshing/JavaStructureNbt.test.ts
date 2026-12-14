import { Buffer } from "node:buffer";
import { EventEmitter } from "node:events";
import { gzipSync } from "node:zlib";
import init, { SchematicWrapper } from "nucleation";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { SchematicManager } from "../managers/SchematicManager";
import type { SchematicRenderer } from "../SchematicRenderer";

vi.unmock("nucleation");
vi.mock("../managers/SchematicObject", () => ({
	SchematicObject: class {
		constructor(
			_renderer: unknown,
			readonly id: string,
			readonly schematicWrapper: SchematicWrapper
		) {}
	},
}));

function int(value: number): Buffer {
	const bytes = Buffer.alloc(4);
	bytes.writeInt32BE(value);
	return bytes;
}

function double(value: number): Buffer {
	const bytes = Buffer.alloc(8);
	bytes.writeDoubleBE(value);
	return bytes;
}

function string(value: string): Buffer {
	const text = Buffer.from(value);
	const length = Buffer.alloc(2);
	length.writeUInt16BE(text.length);
	return Buffer.concat([length, text]);
}

function tag(type: number, name: string, payload: Buffer): Buffer {
	return Buffer.concat([Buffer.of(type), string(name), payload]);
}

function compound(...fields: Buffer[]): Buffer {
	return Buffer.concat([...fields, Buffer.of(0)]);
}

function list(type: number, entries: Buffer[]): Buffer {
	return Buffer.concat([Buffer.of(type), int(entries.length), ...entries]);
}

function listTag(name: string, type: number, entries: Buffer[]): Buffer {
	return tag(9, name, list(type, entries));
}

function nameTag(value: string): Buffer {
	return tag(8, "Name", string(value));
}

function structure(variants = false, size = [4, 3, 5]): Buffer {
	const typedValue = Buffer.alloc(8);
	typedValue.writeBigInt64BE(9_223_372_036_854_775_807n);
	const palette = [
		compound(
			nameTag("minecraft:calcite_pillar"),
			tag(10, "Properties", compound(tag(8, "axis", string("z"))))
		),
		compound(nameTag("minecraft:chest")),
	];
	return tag(
		10,
		"",
		compound(
			listTag("size", 3, size.map(int)),
			tag(3, "DataVersion", int(5136)),
			variants
				? listTag("palettes", 9, [
						list(10, palette),
						list(
							10,
							palette.map(() => compound(nameTag("minecraft:stone")))
						),
					])
				: listTag("palette", 10, palette),
			listTag("blocks", 10, [
				compound(listTag("pos", 3, [2, 1, 3].map(int)), tag(3, "state", int(0))),
				compound(
					listTag("pos", 3, [0, 0, 0].map(int)),
					tag(3, "state", int(1)),
					tag(
						10,
						"nbt",
						compound(tag(8, "id", string("minecraft:chest")), tag(4, "Typed", typedValue))
					)
				),
			]),
			listTag("entities", 10, [
				compound(
					listTag("pos", 6, [0.5, 0, 1.25].map(double)),
					listTag("blockPos", 3, [0, 0, 1].map(int)),
					tag(
						10,
						"nbt",
						compound(tag(8, "id", string("minecraft:item_frame")), tag(1, "Facing", Buffer.of(2)))
					)
				),
			])
		)
	);
}

function manager(): SchematicManager {
	return new SchematicManager({
		eventEmitter: new EventEmitter(),
		worldMeshBuilder: {},
		sceneManager: {},
		options: { definitionRegionOptions: { showOnLoad: false } },
	} as unknown as SchematicRenderer);
}

beforeAll(async () => {
	await init();
});

describe("Java structure NBT", () => {
	it.each([false, true])(
		"loads sparse structure data with compression %s through the manager",
		async (compressed) => {
			const input = new Uint8Array(compressed ? gzipSync(structure()) : structure());
			const viewerManager = manager();
			await viewerManager.loadSchematic("mapart_0_0.nbt", input.buffer);
			const schematic = viewerManager.getAllSchematics()[0].schematicWrapper;
			try {
				expect(Array.from(schematic.get_tight_dimensions())).toEqual([3, 2, 4]);
				expect(schematic.get_block_count()).toBe(2);
				expect(schematic.get_block_string(0, 0, 0)).toBe("minecraft:chest");
				expect(schematic.get_block_string(2, 1, 3)).toBe("minecraft:calcite_pillar[axis=z]");
				expect(schematic.get_block_string(1, 0, 0)).toBe("minecraft:air");
				expect(schematic.getSourceDataVersion()).toBe(5136);
				expect(schematic.getBlockEntitySnbt(0, 0, 0)).toContain("9223372036854775807L");
				expect(schematic.getEntitiesSnbt()).toEqual([
					expect.stringContaining('id:"minecraft:item_frame"'),
				]);
				expect(schematic.get_entities()[0].position).toEqual([0.5, 0, 1.25]);
			} finally {
				schematic.free();
			}
		}
	);

	it("accepts palette variants and picks the first deterministically", async () => {
		const viewerManager = manager();
		await viewerManager.loadSchematic("template", new Uint8Array(structure(true)).buffer);
		const schematic = viewerManager.getAllSchematics()[0].schematicWrapper;
		try {
			expect(schematic.get_block_string(2, 1, 3)).toBe("minecraft:calcite_pillar[axis=z]");
		} finally {
			schematic.free();
		}
	});

	it("rejects a huge declared volume before allocating a dense grid", async () => {
		await expect(
			manager().loadSchematic(
				"oversize.nbt",
				new Uint8Array(structure(false, [4096, 4096, 4096])).buffer
			)
		).rejects.toThrow("too large for dense schematic import");
	});
});
