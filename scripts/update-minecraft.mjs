import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cp, mkdir, mkdtemp, readFile, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import JSZip from "jszip";
import { generateViewerMetadata } from "./generate-viewer-metadata.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const manifestUrl = "https://piston-meta.mojang.com/mc/game/version_manifest_v2.json";
const resourcePath = /^assets\/minecraft\/(blockstates|font|models|textures)\/.+/;
const fixedDate = new Date("2000-01-01T00:00:00Z");
const node = process.execPath;

function run(command, args) {
	const result = spawnSync(node, [command, ...args], { cwd: root, stdio: "inherit" });
	if (result.error) throw result.error;
	if (result.status !== 0)
		throw new Error(`${command} failed (${result.signal ?? result.status}).`);
}

async function download(url, expectedSha1) {
	const response = await fetch(url, { signal: AbortSignal.timeout(120_000) });
	if (!response.ok) throw new Error(`HTTP ${response.status} fetching ${url}`);
	const bytes = Buffer.from(await response.arrayBuffer());
	if (expectedSha1 && createHash("sha1").update(bytes).digest("hex") !== expectedSha1) {
		throw new Error(`SHA-1 mismatch for ${url}`);
	}
	return bytes;
}

async function getVersion(id) {
	const manifest = JSON.parse(await download(manifestUrl));
	const entry = manifest.versions.find((version) => version.id === id);
	if (!entry) throw new Error(`Minecraft Java ${id} is absent from Mojang's version manifest.`);
	const version = JSON.parse(await download(entry.url, entry.sha1));
	if (version.id !== id) throw new Error(`Expected Minecraft ${id}, got ${version.id}.`);
	return version;
}

async function createVanillaPack(version, clientBytes) {
	const client = await JSZip.loadAsync(clientBytes);
	const info = JSON.parse(await client.file("version.json").async("string"));
	const packFormat = info.pack_version?.resource_major ?? info.pack_version?.resource;
	if (info.id !== version.id || !Number.isInteger(packFormat)) {
		throw new Error("The client archive has an unexpected Minecraft version or pack format.");
	}
	const assets = JSON.parse(await download(version.assetIndex.url, version.assetIndex.sha1));
	const pack = new JSZip();
	const options = { createFolders: false, date: fixedDate };
	pack.file(
		"pack.mcmeta",
		JSON.stringify(
			{
				pack: {
					pack_format: packFormat,
					description: `Minecraft ${version.id} default assets (blockstates, models, textures, fonts)`,
				},
			},
			null,
			2
		) + "\n",
		options
	);

	const jarFiles = Object.values(client.files).filter(
		(entry) => !entry.dir && resourcePath.test(entry.name)
	);
	if (!jarFiles.some((entry) => entry.name.startsWith("assets/minecraft/blockstates/"))) {
		throw new Error("The client archive has no Minecraft blockstates.");
	}
	for (const entry of jarFiles.sort((a, b) => a.name.localeCompare(b.name, "en"))) {
		pack.file(entry.name, await entry.async("nodebuffer"), options);
	}
	const externalAssets = Object.entries(assets.objects)
		.map(([path, asset]) => [`assets/${path}`, asset])
		.filter(([path]) => resourcePath.test(path));
	for (const [path, { hash }] of externalAssets.sort(([a], [b]) => a.localeCompare(b, "en"))) {
		const bytes = await download(
			`https://resources.download.minecraft.net/${hash.slice(0, 2)}/${hash}`,
			hash
		);
		pack.file(path, bytes, options);
	}
	return pack.generateAsync({ type: "nodebuffer", compression: "DEFLATE" });
}

async function writeAtomically(path, bytes) {
	const temporary = `${path}.minecraft-update-${process.pid}`;
	try {
		await writeFile(temporary, bytes);
		await rename(temporary, path);
	} finally {
		await rm(temporary, { force: true });
	}
}

async function replaceSite(buildDir) {
	const site = join(root, "dist-site");
	const backup = join(root, `.minecraft-site-previous-${process.pid}`);
	let hadSite = true;
	try {
		await rename(site, backup);
	} catch (error) {
		if (error.code !== "ENOENT") throw error;
		hadSite = false;
	}
	try {
		await rename(buildDir, site);
	} catch (error) {
		if (hadSite) await rename(backup, site);
		throw error;
	}
	if (hadSite) await rm(backup, { recursive: true, force: true });
}

async function update(id) {
	const [{ DEFAULT_SIZE, runRender }, { extractAll }] = await Promise.all([
		import("minecraft-emojis"),
		import("minecraft-data-extractor"),
	]);
	const lock = join(root, ".minecraft-update.lock");
	await mkdir(lock).catch((error) => {
		if (error.code !== "EEXIST") throw error;
		throw new Error(`Another Minecraft update is running (${lock}).`);
	});
	let work;
	let buildDir;
	let siteBuildDir;
	try {
		work = await mkdtemp(join(tmpdir(), "renderer-minecraft-"));
		const cache = join(work, "cache");
		const clientPath = join(cache, "jars", id, "client.jar");
		const spriteOutput = join(work, "sprites");
		const dataPath = join(work, "minecraft-data.json");
		const version = await getVersion(id);
		console.log(`Downloading and verifying the Minecraft ${id} client.`);
		const client = await download(version.downloads.client.url, version.downloads.client.sha1);
		await mkdir(join(cache, "jars", id), { recursive: true });
		await writeFile(clientPath, client);

		const { manifest: sprites, errors } = await runRender([], {
			version: id,
			size: String(DEFAULT_SIZE),
			primary: true,
			items: true,
			skipPack: ["fancy-dust", "3d-rails", "redstone-tweaks"],
			cacheDir: cache,
			out: spriteOutput,
			silent: false,
		});
		if (errors.length) throw new Error(`Could not render Minecraft sprites: ${errors.join(", ")}`);
		const spriteManifest = join(spriteOutput, "manifest.json");
		if (
			sprites.minecraft !== id ||
			sprites.packs?.length !== 1 ||
			sprites.packs[0].source !== "vanilla"
		) {
			throw new Error(
				"Expected sprites for the selected Minecraft version with only vanilla assets."
			);
		}
		const { version: extractedVersion } = await extractAll({
			version: id,
			only: "block.registry,item.stack",
			cacheDir: cache,
			outputPath: dataPath,
			log: "text",
		});
		if (extractedVersion !== id) {
			throw new Error(`Expected block and item data for Minecraft ${id}, got ${extractedVersion}.`);
		}

		console.log("Packing vanilla models, textures, and fonts.");
		const pack = await createVanillaPack(version, client);
		const metadata = await generateViewerMetadata(
			dataPath,
			dataPath,
			spriteManifest,
			join(spriteOutput, "emojis")
		);
		const outputs = [
			[join(root, "test/public/pack.zip"), pack],
			[join(root, "src/viewer/minecraftMetadata.json"), metadata],
		];
		const previous = await Promise.all(outputs.map(([path]) => readFile(path)));
		// TypeScript declaration maps use paths relative to their output directory.
		buildDir = await mkdtemp(join(root, ".minecraft-dist-"));
		siteBuildDir = await mkdtemp(join(root, ".minecraft-site-"));
		try {
			for (const [path, bytes] of outputs) await writeAtomically(path, bytes);
			run(join(root, "node_modules/vitest/vitest.mjs"), ["run"]);
			run(join(root, "node_modules/typescript/bin/tsc"), [
				"--project",
				"tsconfig.build.json",
				"--outDir",
				buildDir,
			]);
			const vite = join(root, "node_modules/vite/bin/vite.js");
			run(vite, ["build", "--outDir", buildDir]);
			run(vite, ["build", "--config", "vite.config.site.js", "--outDir", siteBuildDir]);
			const entrypoints = ["schematic-renderer.es.js", "schematic-renderer.umd.js"];
			const dist = join(root, "dist");
			await cp(buildDir, dist, {
				recursive: true,
				filter: (path) => !entrypoints.some((file) => path === join(buildDir, file)),
			});
			for (const name of entrypoints) {
				await writeAtomically(join(dist, name), await readFile(join(buildDir, name)));
			}
			await replaceSite(siteBuildDir);
		} catch (error) {
			for (const [index, [path]] of outputs.entries()) await writeAtomically(path, previous[index]);
			throw error;
		}
		console.log(`Minecraft ${id} assets, renderer package, and demo site are ready.`);
	} finally {
		if (siteBuildDir) await rm(siteBuildDir, { recursive: true, force: true });
		if (buildDir) await rm(buildDir, { recursive: true, force: true });
		if (work) await rm(work, { recursive: true, force: true });
		await rm(lock, { recursive: true, force: true });
	}
}

const [nodeMajor, nodeMinor] = process.versions.node.split(".").map(Number);
const [id, ...rest] = process.argv.slice(2);
if (!id || ["--help", "-h"].includes(id)) {
	console.log("Usage: npm run update:minecraft -- <exact Minecraft Java version>");
	process.exitCode = id ? 0 : 1;
} else if (rest.length || !/^\d[\da-zA-Z._-]*$/.test(id)) {
	console.error("Pass one exact Minecraft Java version, such as 26.4.");
	process.exitCode = 1;
} else if (nodeMajor < 22 || (nodeMajor === 22 && nodeMinor < 20)) {
	console.error("The Minecraft asset tools require Node.js 22.20 or newer.");
	process.exitCode = 1;
} else {
	try {
		await update(id);
	} catch (error) {
		console.error(`Minecraft update failed: ${error.message}`);
		process.exitCode = 1;
	}
}
