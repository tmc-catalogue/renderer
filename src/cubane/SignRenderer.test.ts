import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import * as THREE from "three";
import { AssetLoader } from "./AssetLoader";
import { Cubane } from "./Cubane";
import { SignRenderer } from "./SignRenderer";
import { atlasSigns } from "../meshing/SignAtlas";

const canvases = new WeakMap<object, ImageData>();
const fillText =
	vi.fn<(text: string, x: number, y: number, color: string, direction: string) => void>();
const strokeText = vi.fn();
const drawImage = vi.fn();
const rect = vi.fn();
beforeEach(() => {
	fillText.mockClear();
	strokeText.mockClear();
	drawImage.mockClear();
	rect.mockClear();
	vi.stubGlobal(
		"ImageData",
		class {
			constructor(
				readonly data: Uint8ClampedArray,
				readonly width: number,
				readonly height: number
			) {}
		}
	);
	vi.spyOn(HTMLCanvasElement.prototype, "getContext")
		.mockClear()
		.mockImplementation(function (this: HTMLCanvasElement) {
			const context = {
				putImageData: (pixels: ImageData) => canvases.set(this, pixels),
				getImageData: () => canvases.get(this),
				drawImage,
				measureText: (text: string) => ({
					width: [...text].length * 6,
					actualBoundingBoxLeft: 0,
					actualBoundingBoxRight: [...text].length * 6,
					actualBoundingBoxAscent: 7,
					actualBoundingBoxDescent: 2,
				}),
				fillText(text: string, x: number, y: number) {
					fillText(text, x, y, context.fillStyle, context.direction);
				},
				fillStyle: "",
				direction: "",
				strokeText,
				rect,
				save: vi.fn(),
				beginPath: vi.fn(),
				clip: vi.fn(),
				translate: vi.fn(),
				scale: vi.fn(),
				restore: vi.fn(),
			};
			return context as unknown as CanvasRenderingContext2D;
		} as unknown as HTMLCanvasElement["getContext"]);
});
afterEach(() => {
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
});

function pixels(red: number, width = 64, height = 32): ImageData {
	const data = new Uint8ClampedArray(width * height * 4);
	for (let i = 0; i < data.length; i += 4) {
		data[i] = red;
		data[i + 3] = 255;
	}
	return new ImageData(data, width, height);
}
function map(root: THREE.Object3D | null, key: "map" | "emissiveMap" = "map"): THREE.Texture {
	let texture: THREE.Texture | null = null;
	root?.traverse((part) => {
		if (part instanceof THREE.Mesh) texture = (part.material as THREE.MeshStandardMaterial)[key];
	});
	if (!texture) throw new Error("Sign has no texture");
	return texture;
}
function fixture(modern = false) {
	const assets = new AssetLoader(false);
	const state = { red: 50, modern };
	const read = vi.spyOn(assets, "getTexturePixels").mockImplementation(async (path) => {
		if (path === "font/ascii") {
			return new ImageData(new Uint8ClampedArray(128 * 128 * 4).fill(255), 128, 128);
		}
		if (path.startsWith("entity/") && state.modern) return null;
		return pixels(state.red, path.startsWith("block/") ? 32 : 64, 32);
	});
	vi.spyOn(assets, "getTexture").mockResolvedValue(new THREE.Texture());
	vi.spyOn(assets, "getBlockState").mockResolvedValue({
		variants: { "": { model: "block/oak_sign" } },
	});
	vi.spyOn(assets, "getModel").mockResolvedValue({
		textures: { all: "block/oak_sign" },
		elements: [
			{
				from: [0, 0, 0],
				to: [16, 16, 1],
				faces: { south: { texture: "#all", uv: [0, 0, 16, 16] } },
			},
		],
	});
	const signs = new SignRenderer(assets);
	const cubane = Object.assign(Object.create(Cubane.prototype), {
		assetLoader: assets,
		meshCacheGeneration: 0,
		meshAssetGeneration: assets.getResourceGeneration(),
		signRenderer: signs,
		blockMeshCache: new Map(),
		entityMeshCache: new Map(),
		optimizationDataCache: new Map(),
	}) as Cubane;
	const build = () =>
		signs.buildSignMesh(
			"minecraft:oak_sign",
			{ rotation: "0" },
			{ front_text: { messages: ['{"text":"A"}'] } }
		);
	return { assets, state, read, signs, cubane, build };
}

describe("sign pack invalidation", () => {
	it.each([false, true])("emits only the glowing side on modern=%s signs", async (modern) => {
		const { signs } = fixture(modern);
		const root = await signs.buildSignMesh(
			"oak_sign",
			{},
			{
				front_text: { messages: ["A"], color: "white", has_glowing_text: 1 },
				back_text: { messages: ["B"], color: "red" },
			}
		);
		const light = map(root, "emissiveMap");
		const board = map(root);
		const white = ink(light, [255, 255, 255]);
		expect(white.length).toBeGreaterThan(0);
		expect(ink(board, [102, 0, 0]).length).toBeGreaterThan(0);
		expect(ink(light, [102, 0, 0])).toHaveLength(0);
		const { data, width } = canvases.get(board.image as HTMLCanvasElement)!;
		for (const [x, y] of white) {
			const offset = (x + y * width) * 4;
			expect([...data.slice(offset, offset + 4)]).toEqual([0, 0, 0, 255]);
		}
		const dispose = vi.spyOn(light, "dispose");
		signs.clearCache();
		expect(dispose).toHaveBeenCalledOnce();
	});

	it("keeps glowing glyphs visible on a resource pack's transparent board", async () => {
		const { signs, read } = fixture();
		const transparent = new ImageData(new Uint8ClampedArray(64 * 32 * 4), 64, 32);
		read.mockResolvedValueOnce(transparent);
		const sign = await signs.buildSignMesh(
			"oak_sign",
			{},
			{
				front_text: { messages: ["A"], color: "white", has_glowing_text: 1 },
			}
		);
		const white = ink(map(sign, "emissiveMap"), [255, 255, 255]);
		expect(white.length).toBeGreaterThan(0);
		const { data, width } = canvases.get(map(sign).image as HTMLCanvasElement)!;
		expect(data[3]).toBe(0);
		for (const [x, y] of white) expect(data[(x + y * width) * 4 + 3]).toBe(255);
		signs.dispose();
	});

	it("packs the text emission maps in the same cells as their boards", async () => {
		const { signs } = fixture();
		const make = (text: string) =>
			signs.buildSignMesh("oak_sign", {}, { GlowingText: 1, Color: "white", Text1: text });
		const first = (await make("A"))!;
		const second = (await make("B"))!;
		const [mesh] = atlasSigns([first, second]);
		const light = map(mesh, "emissiveMap");
		expect(light).not.toBe(map(first, "emissiveMap"));
		const width = (map(first).image as HTMLCanvasElement).width;
		expect((light.image as HTMLCanvasElement).width).toBe(width * 2);
		expect(drawImage.mock.calls).toEqual([
			[map(first).image, 0, 0],
			[map(first, "emissiveMap").image, 0, 0],
			[map(second).image, width, 0],
			[map(second, "emissiveMap").image, width, 0],
		]);
		const dispose = vi.spyOn(light, "dispose");
		(mesh as THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>).material.dispose();
		expect(dispose).toHaveBeenCalledOnce();
		signs.dispose();
	});
	it.each([false, true])(
		"refreshes %s modern sign pixels and fonts and disposes old canvases",
		async (modern) => {
			const { state, read, signs, cubane, build } = fixture(modern);
			const first = map(await build());
			const disposed = vi.fn();
			first.addEventListener("dispose", disposed);
			state.red = 200;
			cubane.clearMeshCaches();
			expect(disposed).toHaveBeenCalledOnce();
			const replacement = map(await build());
			expect(replacement).not.toBe(first);
			expect(canvases.get(replacement.image as HTMLCanvasElement)!.data[0]).toBe(200);
			expect(read.mock.calls.filter(([path]) => path === "font/ascii")).toHaveLength(2);
			signs.dispose();
		}
	);

	it("invalidates cached missing legacy textures when switching from modern to legacy packs", async () => {
		const { state, read, signs, cubane, build } = fixture(true);
		await build();
		state.modern = false;
		cubane.clearMeshCaches();
		const replacement = await build();
		expect(replacement!.children[0].name).toBe("sign_oak");
		expect(read.mock.calls.filter(([path]) => path === "entity/signs/oak")).toHaveLength(2);
		signs.dispose();
	});

	it("keeps late pixel decodes from repopulating a replacement pack's cache", async () => {
		const { state, read, signs, cubane, build } = fixture();
		let finish!: (value: ImageData) => void;
		read.mockReturnValueOnce(
			new Promise<ImageData>((resolve) => {
				finish = resolve;
			})
		);
		const pending = build();
		state.red = 200;
		cubane.clearMeshCaches();
		const current = map(await build());
		const disposed = vi.fn();
		current.addEventListener("dispose", disposed);
		finish(pixels(50));
		expect(map(await pending)).toBe(current);
		expect(canvases.get(current.image as HTMLCanvasElement)!.data[0]).toBe(200);
		expect(disposed).not.toHaveBeenCalled();
		signs.dispose();
	});

	it("does not rebuild or retain textures after disposal interrupts a decode", async () => {
		const { read, signs, build } = fixture();
		let finish!: (value: ImageData) => void;
		read.mockReturnValueOnce(
			new Promise<ImageData>((resolve) => {
				finish = resolve;
			})
		);
		const pending = build();
		signs.dispose();
		finish(pixels(50));
		expect(await pending).toBeNull();
		expect(await build()).toBeNull();
		expect(read).toHaveBeenCalledOnce();
		expect(HTMLCanvasElement.prototype.getContext).not.toHaveBeenCalled();
		expect(signs).toMatchObject({
			basePixelCache: new Map(),
			textureCache: new Map(),
		});
	});
});

function ink(texture: THREE.Texture, color: number[]): [number, number][] {
	const { data, width } = canvases.get(texture.image as HTMLCanvasElement)!;
	const result: [number, number][] = [];
	for (let i = 0; i < data.length; i += 4) {
		if (color.every((channel, j) => data[i + j] === channel)) {
			result.push([(i / 4) % width, Math.floor(i / 4 / width)]);
		}
	}
	return result;
}

describe("sign text rendering", () => {
	const chinese = "发射器填充1个骨粉";
	const english = ["fill one bone meal", "in the dispenser"];
	const front = (messages: unknown[]) => ({ front_text: { messages } });

	it.each([false, true])("renders Unicode and bitmap rows with modern=%s", async (modern) => {
		const { signs } = fixture(modern);
		const texture = map(
			await signs.buildSignMesh("oak_sign", { rotation: "0" }, front([chinese, ...english, ""]))
		);
		expect(fillText.mock.calls).toEqual([[chinese, 0, 0, "rgb(0,0,0)", "ltr"]]);
		const bitmapInk = ink(texture, [0, 0, 0]);
		expect(bitmapInk.length).toBeGreaterThan(0);
		expect([...new Set(bitmapInk.map(([, y]) => Math.floor((y - 16) / 24)))]).toEqual([1, 2]);
		signs.dispose();
	});

	it.each([
		["Japanese", "日本語かなカナ"],
		["Korean", "안녕하세요"],
		["Cyrillic", "Привет"],
		["Greek", "γειά"],
		["Devanagari", "नमस्ते"],
		["accents", "café e\u0301"],
		["supplementary characters", "𠮷 👩🏽‍🔧"],
	])("passes %s through browser shaping unchanged", async (_, text) => {
		const { signs } = fixture();
		await signs.buildSignMesh("oak_sign", {}, front([text]));
		expect(fillText.mock.calls).toEqual([[text, 0, 0, "rgb(0,0,0)", "ltr"]]);
		signs.dispose();
	});

	it.each(["مرحبا 12", "שלום 12"])("sets the base direction for %s", async (text) => {
		const { signs } = fixture();
		await signs.buildSignMesh("oak_sign", {}, front([text]));
		expect(fillText.mock.calls).toEqual([[text, 0, 0, "rgb(0,0,0)", "rtl"]]);
		signs.dispose();
	});

	it("normalizes legacy JSON, modern strings and modern NBT components to the same sign", async () => {
		const { signs } = fixture();
		const messages = [chinese, "1", "true", "null"];
		const build = async (nbt: Record<string, unknown>) =>
			map(await signs.buildSignMesh("oak_sign", {}, nbt));
		const literal = await build(front(messages));
		expect([...new Set(ink(literal, [0, 0, 0]).map(([, y]) => Math.floor((y - 16) / 24)))]).toEqual(
			[1, 2, 3]
		);
		expect(await build(front(messages.map((text) => ({ text }))))).toBe(literal);
		expect(await build(front(messages.map((text) => JSON.stringify(text))))).toBe(literal);
		expect(
			await build(
				Object.fromEntries(messages.map((text, i) => [`Text${i + 1}`, JSON.stringify({ text })]))
			)
		).toBe(literal);
		expect(fillText).toHaveBeenCalledOnce();
		signs.dispose();
	});

	it("preserves empty row positions and ignores entries beyond the four sign rows", async () => {
		const { signs } = fixture();
		const texture = map(
			await signs.buildSignMesh("oak_sign", {}, front(["", { text: "" }, "X", " ", "Y"]))
		);
		const visible = ink(texture, [0, 0, 0]);
		expect(visible.length).toBeGreaterThan(0);
		expect(visible.every(([, y]) => y >= 32 && y < 44)).toBe(true);
		const blank = map(await signs.buildSignMesh("oak_sign", {}, front(["", { text: "" }, " "])));
		expect(ink(blank, [0, 0, 0])).toEqual([]);
		expect(canvases.get(blank.image as HTMLCanvasElement)!.width).toBe(64);
		signs.dispose();
	});

	it.each([
		["sign", 8, 112, 96],
		["wall_sign", 112, 8, 96],
		["hanging_sign", 8, 72, 56],
		["wall_hanging_sign", 72, 8, 56],
	])(
		"routes legacy %s front and back text to separate board faces",
		async (kind, frontX, backX, regionWidth) => {
			const { signs } = fixture();
			const texture = map(
				await signs.buildSignMesh(
					`oak_${kind}`,
					{},
					{
						front_text: { messages: ["FRONT"], color: "cyan" },
						back_text: { messages: ["BACK"], color: "red" },
					}
				)
			);
			const frontInk = ink(texture, [0, 102, 102]);
			const backInk = ink(texture, [102, 0, 0]);
			expect(frontInk.length).toBeGreaterThan(0);
			expect(backInk.length).toBeGreaterThan(0);
			expect(frontInk.every(([x]) => x >= frontX && x < frontX + regionWidth)).toBe(true);
			expect(backInk.every(([x]) => x >= backX && x < backX + regionWidth)).toBe(true);
			signs.dispose();
		}
	);

	it("shapes mixed components and confines Unicode glow to its own row", async () => {
		const { signs } = fixture();
		await signs.buildSignMesh(
			"oak_wall_sign",
			{ facing: "north" },
			{
				front_text: {
					messages: [{ text: "cafe", extra: ["\u0301 ", { text: "𠮷", color: "#25afed" }] }],
					has_glowing_text: 1,
				},
			}
		);
		expect(fillText.mock.calls).toEqual([
			["cafe\u0301 ", 0, 0, "rgb(0,0,0)", "ltr"],
			["𠮷", 36, 0, "rgb(37,175,237)", "ltr"],
		]);
		expect(strokeText.mock.calls).toEqual([
			["cafe\u0301 ", 0, 0],
			["𠮷", 36, 0],
		]);
		expect(rect.mock.calls).toEqual([[224, 16, 192, 24]]);
		signs.dispose();
	});

	it("clips overflowing bitmap text and its glow without resuming at a later color run", async () => {
		const { signs } = fixture();
		const sign = await signs.buildSignMesh(
			"oak_hanging_sign",
			{},
			{
				front_text: {
					messages: [{ text: "X".repeat(40), extra: [{ text: "!", color: "#ff0000" }] }],
					has_glowing_text: true,
				},
			}
		);
		const texture = map(sign);
		const black = ink(texture, [0, 0, 0]);
		const glow = ink(map(sign, "emissiveMap"), [240, 235, 204]);
		expect(black.length).toBeGreaterThan(0);
		expect(glow.length).toBeGreaterThan(0);
		expect([...black, ...glow].every(([x, y]) => x >= 8 && x < 64 && y >= 56 && y < 66)).toBe(true);
		expect(ink(map(sign, "emissiveMap"), [255, 0, 0])).toEqual([]);
		signs.dispose();
	});

	it("can render signs even without a bitmap font in the resource pack", async () => {
		const { signs, read } = fixture();
		const original = read.getMockImplementation()!;
		read.mockImplementation((path) =>
			path === "font/ascii" ? Promise.resolve(null) : original(path)
		);
		await signs.buildSignMesh("oak_sign", {}, front(["plain ASCII", chinese]));
		expect(fillText.mock.calls.map(([text]) => text)).toEqual(["plain ASCII", chinese]);
		signs.dispose();
	});

	it("bakes the Redstone Tweaks clock sprite into a mixed vanilla sign line", async () => {
		const { assets, signs, read } = fixture();
		await assets.loadResourcePack(new Blob([readFileSync("test/public/pack.zip")]));
		await assets.loadResourcePack(
			new Blob([readFileSync("test/public/packs/redstone-tweaks.zip")])
		);
		const original = read.getMockImplementation()!;
		const clock = new ImageData(new Uint8ClampedArray([224, 168, 48, 255]), 1, 1);
		read.mockImplementation((path) =>
			path === "item/clock_54" ? Promise.resolve(clock) : original(path)
		);
		const sign = map(
			await signs.buildSignMesh(
				"oak_wall_sign",
				{},
				front([{ text: "A", extra: [{ text: "\uE102", color: "white" }, "骨"] }])
			)
		);
		expect(read).toHaveBeenCalledWith("item/clock_54");
		expect(ink(sign, [224, 168, 48]).length).toBeGreaterThan(0);
		expect(ink(sign, [0, 0, 0]).length).toBeGreaterThan(0);
		expect(fillText).not.toHaveBeenCalled();
		signs.dispose();
	});

	it("inherits custom font names through text component arrays and extras", async () => {
		const { assets, read, signs } = fixture();
		vi.spyOn(assets, "getResourceStrings").mockImplementation(async (path) =>
			path === "font/example:sign.json"
				? [
						JSON.stringify({
							providers: [
								{
									type: "bitmap",
									file: "example:font/sprites.png",
									chars: ["\uE001\uE002"],
									ascent: 7,
								},
							],
						}),
					]
				: []
		);
		const original = read.getMockImplementation()!;
		const sprites = new ImageData(
			new Uint8ClampedArray([70, 120, 200, 255, 200, 120, 70, 255]),
			2,
			1
		);
		read.mockImplementation((path) =>
			path === "example:font/sprites" ? Promise.resolve(sprites) : original(path)
		);
		const sign = map(
			await signs.buildSignMesh(
				"oak_sign",
				{},
				front([
					[{ text: "\uE001", font: "example:sign", color: "white", extra: ["\uE002"] }, "\uE002"],
				])
			)
		);
		expect(ink(sign, [70, 120, 200]).length).toBeGreaterThan(0);
		expect(ink(sign, [200, 120, 70]).length).toBeGreaterThan(0);
		expect(fillText).not.toHaveBeenCalled();
		signs.dispose();
	});
});
