// split-pack.mjs: split a vanilla resource pack into the part every schematic needs
// (blockstates, models, block and entity textures…) and files fetched only on demand.
//
//   node scripts/split-pack-cli.mjs pack.zip out/
//   npx schematic-renderer-split-pack pack.zip out/   (scripts/split-pack-cli.mjs)
//
// writes out/pack.zip (the core) and out/pack-assets/ (the rest, plus manifest.json).
// Serve both and pass the folder's URL as the renderer's vanillaPackAssetsUrl.
import fs from "fs";
import path from "path";
import JSZip from "jszip";

/** Texture folders no block or entity model uses; fetched when something asks. */
export const ON_DEMAND_TEXTURES = [
	"gui/",
	"item/",
	"painting/",
	"particle/",
	"environment/",
	"mob_effect/",
	"trims/",
	"map/",
	"palettes/",
	"effect/",
];

export function isOnDemand(name) {
	// Bubble columns need this sprite during fluid meshing, before the first frame.
	if (/^assets\/minecraft\/textures\/particle\/bubble\.png(?:\.mcmeta)?$/.test(name)) return false;
	const texture = /^assets\/[^/]+\/textures\/(.*)$/.exec(name);
	if (texture) return ON_DEMAND_TEXTURES.some((folder) => texture[1].startsWith(folder));
	// Unicode glyph archives are only read for sign text outside ASCII.
	return /^assets\/[^/]+\/font\/.+\.zip$/.test(name);
}

/** Returns the core zip's bytes and the on-demand files by zip path. */
export async function splitPack(bytes) {
	const source = await JSZip.loadAsync(bytes);
	const core = new JSZip();
	const assets = new Map();
	for (const [name, entry] of Object.entries(source.files)) {
		if (entry.dir) continue;
		const data = await entry.async("uint8array");
		if (isOnDemand(name)) assets.set(name, data);
		else core.file(name, data, { date: entry.date });
	}
	const coreBytes = await core.generateAsync({
		type: "uint8array",
		compression: "DEFLATE",
		compressionOptions: { level: 9 },
	});
	return { core: coreBytes, assets };
}

export async function writeSplitPack(input, outDir, { coreName = "pack.zip" } = {}) {
	const { core, assets } = await splitPack(fs.readFileSync(input));
	fs.mkdirSync(outDir, { recursive: true });
	fs.writeFileSync(path.join(outDir, coreName), core);
	const assetDir = path.join(outDir, "pack-assets");
	fs.rmSync(assetDir, { recursive: true, force: true });
	for (const [name, data] of assets) {
		const file = path.join(assetDir, name);
		fs.mkdirSync(path.dirname(file), { recursive: true });
		fs.writeFileSync(file, data);
	}
	const files = [...assets.keys()].sort();
	fs.writeFileSync(
		path.join(assetDir, "manifest.json"),
		JSON.stringify({ version: 1, files }) + "\n"
	);
	return { coreBytes: core.length, files: files.length };
}
