import { describe, expect, it, vi } from "vitest";
import JSZip from "jszip";
import { AssetLoader } from "./AssetLoader";
import { RemotePackAssets } from "./RemotePackAssets";
// @ts-expect-error plain ESM build script without types
import { splitPack, isOnDemand } from "../../scripts/split-pack.mjs";

const PAINTING = "assets/minecraft/textures/painting/kebab.png";
const MCMETA = "assets/minecraft/textures/gui/sprites/icon.png.mcmeta";

function server(files: Record<string, string>) {
	return vi.fn(async (input: RequestInfo | URL) => {
		const url = String(input);
		if (url === "https://cdn.test/assets/manifest.json")
			return new Response(JSON.stringify({ version: 1, files: Object.keys(files) }));
		const path = url.replace("https://cdn.test/assets/", "");
		return path in files ? new Response(files[path]) : new Response("not found", { status: 404 });
	}) as unknown as typeof fetch & ReturnType<typeof vi.fn>;
}

describe("on-demand vanilla pack files", () => {
	it("fetches a listed file once and never asks for unlisted ones", async () => {
		const fetcher = server({ [PAINTING]: "png-bytes" });
		const assets = await RemotePackAssets.load("https://cdn.test/assets", fetcher);
		expect(assets.size).toBe(1);
		const [a, b] = await Promise.all([assets.text(PAINTING), assets.text(PAINTING)]);
		expect([a, b]).toEqual(["png-bytes", "png-bytes"]);
		expect(await assets.blob("assets/minecraft/textures/painting/missing.png")).toBeUndefined();
		expect(fetcher).toHaveBeenCalledTimes(2); // manifest + the one file
	});

	it("tries a failed file again on the next request", async () => {
		const fetcher = vi
			.fn<typeof fetch>()
			.mockResolvedValueOnce(new Response("", { status: 503 }))
			.mockResolvedValueOnce(new Response("ok"));
		const assets = new RemotePackAssets("https://cdn.test/assets/", [PAINTING], fetcher);
		await expect(assets.text(PAINTING)).rejects.toThrow("503");
		expect(await assets.text(PAINTING)).toBe("ok");
	});

	it("serves files no loaded pack has, below every pack", async () => {
		const loader = new AssetLoader(false);
		const pack = new JSZip()
			.file("pack.mcmeta", "{}")
			.file("assets/minecraft/textures/gui/sprites/icon.png.mcmeta", "from-pack");
		await loader.loadResourcePack(new Blob([await pack.generateAsync({ type: "arraybuffer" })]));
		const fetcher = server({ [PAINTING]: "remote-painting", [MCMETA]: "remote-mcmeta" });
		loader.setRemoteAssets(await RemotePackAssets.load("https://cdn.test/assets/", fetcher));
		expect(await (await loader.getResourceBlob("textures/painting/kebab.png"))?.text()).toBe(
			"remote-painting"
		);
		// A pack that has the file wins over the on-demand copy.
		expect(await loader.getResourceString("textures/gui/sprites/icon.png.mcmeta")).toBe(
			"from-pack"
		);
		expect(await loader.getResourceStrings("textures/gui/sprites/icon.png.mcmeta")).toEqual([
			"from-pack",
			"remote-mcmeta",
		]);
		expect(await loader.getResourceString("textures/painting/nothing.png")).toBeUndefined();
		expect(fetcher.mock.calls.map(([url]) => String(url))).not.toContain(
			"https://cdn.test/assets/assets/minecraft/textures/painting/nothing.png"
		);
	});
});

describe("split-pack script", () => {
	it("keeps what blocks and entities need in the core zip", async () => {
		const zip = new JSZip()
			.file("pack.mcmeta", "{}")
			.file("assets/minecraft/blockstates/stone.json", "{}")
			.file("assets/minecraft/models/block/stone.json", "{}")
			.file("assets/minecraft/textures/block/stone.png", "b")
			.file("assets/minecraft/textures/entity/chest/normal.png", "e")
			.file("assets/minecraft/textures/colormap/grass.png", "c")
			.file("assets/minecraft/font/default.json", "{}")
			.file(PAINTING, "p")
			.file("assets/minecraft/textures/gui/title.png", "g")
			.file("assets/minecraft/textures/item/diamond.png", "i")
			.file("assets/minecraft/font/unifont.zip", "u");
		const { core, assets } = await splitPack(await zip.generateAsync({ type: "uint8array" }));
		const kept = Object.keys((await JSZip.loadAsync(core)).files).filter((n) => !n.endsWith("/"));
		expect(kept.sort()).toEqual([
			"assets/minecraft/blockstates/stone.json",
			"assets/minecraft/font/default.json",
			"assets/minecraft/models/block/stone.json",
			"assets/minecraft/textures/block/stone.png",
			"assets/minecraft/textures/colormap/grass.png",
			"assets/minecraft/textures/entity/chest/normal.png",
			"pack.mcmeta",
		]);
		expect([...assets.keys()].sort()).toEqual([
			"assets/minecraft/font/unifont.zip",
			"assets/minecraft/textures/gui/title.png",
			"assets/minecraft/textures/item/diamond.png",
			PAINTING,
		]);
		expect(isOnDemand("assets/minecraft/textures/block/item_frame.png")).toBe(false);
		expect(isOnDemand("assets/minecraft/textures/particle/bubble.png")).toBe(false);
		expect(isOnDemand("assets/minecraft/textures/particle/bubble.png.mcmeta")).toBe(false);
		expect(isOnDemand("assets/minecraft/textures/particle/bubble_pop_0.png")).toBe(true);
	});
});
