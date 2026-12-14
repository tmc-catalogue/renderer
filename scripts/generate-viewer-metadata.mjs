import { readFile, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const readJson = async (file) => JSON.parse(await readFile(file, "utf8"));
const pngSignature = "89504e470d0a1a0a";

export async function generateViewerMetadata(blocksPath, itemsPath, manifestPath, spritesDir) {
	const [blocks, items, manifest] = await Promise.all(
		[blocksPath, itemsPath, manifestPath].map(readJson)
	);
	const version = manifest.minecraft ?? manifest.version;
	const skippedSprites = new Set(manifest.skipped?.map(({ name }) => name));
	if (!version || [blocks.version, items.version].some((id) => id && id !== version)) {
		throw new Error("The block, item and sprite inputs must be from the same Minecraft version.");
	}

	function entries(dataset, kind, spriteNames) {
		const rows = dataset.rows ?? dataset[kind] ?? dataset;
		if (!Array.isArray(rows) || !rows.length || !spriteNames || !Object.keys(spriteNames).length) {
			throw new Error(`Expected nonempty ${kind} rows and sprite entries.`);
		}
		return rows
			.map(({ id, name, stackSize }) => {
				if (
					typeof id !== "string" ||
					typeof name !== "string" ||
					(kind === "items" && (!Number.isInteger(stackSize) || stackSize < 1))
				) {
					throw new Error(`Invalid ${kind} metadata for ${id}.`);
				}
				const key = id.replace(/^minecraft:/, "");
				const displaySprite = Object.hasOwn(spriteNames, key) ? spriteNames[key] : null;
				const sprite = skippedSprites.has(displaySprite) ? null : displaySprite;
				return [key, kind === "items" ? [name, sprite, stackSize] : [name, sprite]];
			})
			.sort(([a], [b]) => a.localeCompare(b, "en"));
	}

	const blockEntries = entries(blocks, "blocks", manifest.primaryEmojis ?? manifest.blocks);
	const itemEntries = entries(items, "items", manifest.itemEmojis ?? manifest.items);
	const lines = (rows) =>
		rows.map(([id, fields]) => `    ${JSON.stringify(id)}: ${JSON.stringify(fields)}`).join(",\n");
	let spriteTable = "";

	if (spritesDir) {
		const names = new Set(
			[...blockEntries, ...itemEntries].map(([, fields]) => fields[1]).filter(Boolean)
		);
		const sprites = [];
		for (const name of [...names].sort()) {
			if (!/^[a-z0-9_-]+$/.test(name)) throw new Error(`Invalid sprite name: ${name}`);
			const png = await readFile(resolve(spritesDir, `${name}.png`));
			if (png.subarray(0, 8).toString("hex") !== pngSignature) {
				throw new Error(`Invalid PNG for sprite ${name}.`);
			}
			sprites.push([name, png.toString("base64")]);
		}
		spriteTable = `,\n  "sprites": {\n${lines(sprites)}\n  }`;
	}

	return `{
  "version": ${JSON.stringify(version)},
  "blocks": {
${lines(blockEntries)}
  },
  "items": {
${lines(itemEntries)}
  }${spriteTable}
}\n`;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
	const [blocksPath, itemsPath, manifestPath, spritesDir] = process.argv.slice(2);
	if (!blocksPath || !itemsPath || !manifestPath) {
		throw new Error(
			"Usage: node scripts/generate-viewer-metadata.mjs <blocks.json> <items.json> <sprite-manifest.json> [sprites-directory]"
		);
	}
	const output = await generateViewerMetadata(blocksPath, itemsPath, manifestPath, spritesDir);
	await writeFile(
		resolve(dirname(process.argv[1]), "../src/viewer/minecraftMetadata.json"),
		output
	);
}
