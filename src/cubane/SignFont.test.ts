import { describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import JSZip from "jszip";
import { AssetLoader } from "./AssetLoader";
import { SignFont } from "./SignFont";
import { readFontCoverage } from "./SignFontCoverage";

async function loadPack(assets: AssetLoader, files: Record<string, string | Uint8Array>) {
	const zip = new JSZip();
	for (const [name, contents] of Object.entries(files)) zip.file(`assets/${name}`, contents);
	await assets.loadResourcePack(new Blob([await zip.generateAsync({ type: "arraybuffer" })]));
}

function font(...providers: unknown[]) {
	return JSON.stringify({ providers });
}

function image(width: number, height: number, value: number): ImageData {
	return {
		width,
		height,
		data: new Uint8ClampedArray(width * height * 4).fill(value),
		colorSpace: "srgb",
	};
}

describe("Minecraft sign font providers", () => {
	it("loads both the regular and Japanese-only supplementary glyphs in the bundled vanilla pack", async () => {
		const assets = new AssetLoader(false);
		await assets.loadResourcePack(new Blob([readFileSync("test/public/pack.zip")]));
		const fonts = new SignFont(assets);
		for (const cp of [0x53d1, 0x20000, 0x3106c, 0x1fae8]) {
			const glyph = await fonts.getGlyph("default", cp);
			expect(glyph?.kind).toBe("bitmap");
			expect(glyph?.kind === "bitmap" && glyph.image.data.some((byte) => byte > 0)).toBe(true);
		}
		fonts.dispose();
	});

	it("merges layered definitions and falls through to missing glyphs in the lower pack", async () => {
		const assets = new AssetLoader(false);
		const textures = vi
			.spyOn(assets, "getTexturePixels")
			.mockImplementation(async (name) =>
				name === "example:font/high" ? image(8, 8, 220) : image(8, 8, 180)
			);
		await loadPack(assets, {
			"minecraft/font/default.json": font(
				{ type: "space", advances: { " ": 4, "\uF801": -3.5 } },
				{ type: "bitmap", file: "example:font/low.png", chars: ["𠀀A"], height: 7, ascent: 6 }
			),
		});
		await loadPack(assets, {
			"minecraft/font/default.json": font(
				{ type: "reference", id: "example:icons" },
				{
					type: "bitmap",
					file: "example:font/uniform.png",
					chars: ["A"],
					ascent: 7,
					filter: { uniform: true },
				}
			),
			"example/font/icons.json": font(
				{ type: "reference", id: "minecraft:default" },
				{ type: "minecraft:bitmap", file: "example:font/high.png", chars: ["𠀀"], ascent: 7 }
			),
		});
		const fonts = new SignFont(assets);
		const supplementary = await fonts.getGlyph("default", 0x20000);
		const regular = await fonts.getGlyph("default", 65);
		expect(supplementary).toMatchObject({ kind: "bitmap", x: 0, width: 8, ascent: 7 });
		expect(regular).toMatchObject({ kind: "bitmap", x: 4, width: 4, ascent: 6 });
		expect(await fonts.getGlyph("default", 0xf801)).toEqual({ kind: "space", advance: -3.5 });
		expect(textures.mock.calls).toEqual([["example:font/high"], ["example:font/low"]]);
		expect(await fonts.getGlyph("default", 0x20000)).toBe(supplementary);
		fonts.dispose();
	});

	it("reads an external Unihex ZIP and applies the font's inclusive size overrides", async () => {
		const assets = new AssetLoader(false);
		const hex = new JSZip();
		hex.file(
			"sample.hex",
			"20000:81" + "00".repeat(15) + "\n" + "F0000:80000001" + "00000000".repeat(15) + "\n"
		);
		await loadPack(assets, {
			"example/font/demo.json": font({
				type: "unihex",
				hex_file: "example:glyphs.zip",
				size_overrides: [{ from: "𠀀", to: "𠀀", left: 1, right: 7 }],
			}),
			"example/glyphs.zip": await hex.generateAsync({ type: "uint8array" }),
		});
		const fonts = new SignFont(assets);
		const glyph = await fonts.getGlyph("example:demo", 0x20000);
		expect(glyph).toMatchObject({ kind: "bitmap", width: 7, height: 16, advance: 4.5 });
		if (glyph?.kind !== "bitmap") throw new Error("Expected a Unihex bitmap");
		expect(glyph.image.data[3]).toBe(0);
		expect(glyph.image.data[27]).toBe(255);
		expect(await fonts.getGlyph("example:demo", 0xf0000)).toMatchObject({
			kind: "bitmap",
			width: 32,
		});
		fonts.dispose();
	});

	it("uses legacy Unicode page widths and loads only the requested BMP page", async () => {
		const assets = new AssetLoader(false);
		const read = vi.spyOn(assets, "getTexturePixels").mockResolvedValue(image(256, 256, 255));
		const sizes = new Uint8Array(65536);
		sizes[0x4e2d] = 0x2b;
		await loadPack(assets, {
			"minecraft/font/default.json": font({
				type: "legacy_unicode",
				sizes: "minecraft:font/glyph_sizes.bin",
				template: "minecraft:font/unicode_page_%s.png",
			}),
			"minecraft/font/glyph_sizes.bin": sizes,
		});
		const fonts = new SignFont(assets);
		expect(await fonts.getGlyph("default", 0x4e2d)).toMatchObject({
			kind: "bitmap",
			x: 210,
			y: 32,
			width: 10,
			height: 16,
			scale: 0.5,
			advance: 6,
		});
		expect(await fonts.getGlyph("default", 0x20000)).toBeUndefined();
		expect(read.mock.calls).toEqual([["font/unicode_page_4e"]]);
		fonts.dispose();
	});
});

it("checks supplementary-plane OpenType mappings without mistaking glyph .notdef for coverage", () => {
	const data = new DataView(new ArrayBuffer(80));
	data.setUint16(4, 1);
	data.setUint32(12, 0x636d6170);
	data.setUint32(20, 28);
	data.setUint32(24, 52);
	data.setUint16(30, 1);
	data.setUint16(32, 3);
	data.setUint16(34, 10);
	data.setUint32(36, 12);
	data.setUint16(40, 12);
	data.setUint32(44, 40);
	data.setUint32(52, 2);
	data.setUint32(56, 65);
	data.setUint32(60, 65);
	data.setUint32(64, 0);
	data.setUint32(68, 0x20000);
	data.setUint32(72, 0x20001);
	data.setUint32(76, 5);
	const covers = readFontCoverage(data.buffer);
	expect([65, 0x1ffff, 0x20000, 0x20001, 0x20002].map(covers)).toEqual([
		false,
		false,
		true,
		true,
		false,
	]);
});
