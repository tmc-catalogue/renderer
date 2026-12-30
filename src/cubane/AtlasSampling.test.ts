import { afterEach, describe, expect, it, vi } from "vitest";
import * as THREE from "three";
import { AssetLoader } from "./AssetLoader";
import { AtlasBuilder, extrudeTileGutters } from "./AtlasBuilder";
import {
	ATLAS_ALIGN,
	ATLAS_MIP_CAP,
	ATLAS_PADDING,
	ATLAS_SAMPLING_DEFINE,
	carryAtlasSampling,
	hasCappedAtlasSampling,
	installAtlasSamplingChunks,
	useCappedAtlasSampling,
} from "./AtlasSampling";
import { MaterialRegistry } from "../MaterialRegistry";

type Packed = { path: string; x: number; y: number; width: number; height: number };

const tex = (path: string, width: number, height: number) => ({
	path,
	image: {} as HTMLImageElement,
	width,
	height,
	area: width * height,
});

function pack(builder: AtlasBuilder, textures: ReturnType<typeof tex>[]): Packed[] {
	return (builder as unknown as { packTextures(t: unknown[]): Packed[] }).packTextures(textures);
}

describe("atlas layout", () => {
	const textures = [
		tex("a", 16, 16),
		tex("b", 32, 32),
		tex("c", 16, 512),
		tex("d", 16, 16),
		tex("e", 64, 64),
		...Array.from({ length: 40 }, (_, i) => tex(`f${i}`, 16, 16)),
	];

	it("puts every tile on the mip grid with a full gap to every other tile", () => {
		const packed = pack(new AtlasBuilder(2048, ATLAS_PADDING, ATLAS_ALIGN), textures);
		expect(packed).toHaveLength(textures.length);
		for (const t of packed) {
			expect(t.x % ATLAS_ALIGN).toBe(0);
			expect(t.y % ATLAS_ALIGN).toBe(0);
			// a gutter above and left of the first row and column too
			expect(t.x).toBeGreaterThanOrEqual(ATLAS_PADDING / 2);
			expect(t.y).toBeGreaterThanOrEqual(ATLAS_PADDING / 2);
		}
		for (const a of packed) {
			for (const b of packed) {
				if (a === b) continue;
				const gapX = Math.max(b.x - (a.x + a.width), a.x - (b.x + b.width));
				const gapY = Math.max(b.y - (a.y + a.height), a.y - (b.y + b.height));
				expect(Math.max(gapX, gapY)).toBeGreaterThanOrEqual(ATLAS_PADDING);
			}
		}
	});

	it("keeps a gap of at least two texels per tile pair up to the sampling cap", () => {
		expect(ATLAS_PADDING >> ATLAS_MIP_CAP).toBeGreaterThanOrEqual(2);
		expect(ATLAS_ALIGN >> ATLAS_MIP_CAP).toBeGreaterThanOrEqual(1);
	});

	it("keeps the old tight layout by default", () => {
		const packed = pack(new AtlasBuilder(2048, 1), [tex("a", 16, 16), tex("b", 16, 16)]);
		expect(packed.map((t) => [t.x, t.y])).toEqual([
			[0, 0],
			[17, 0],
		]);
	});
});

describe("atlas construction", () => {
	afterEach(() => {
		vi.restoreAllMocks();
		vi.unstubAllGlobals();
	});

	it.each([
		{
			name: "stops at the first complete layout",
			sizes: [
				[1, 7],
				[2, 4],
				[2, 1],
			],
			attempts: 1,
			positions: [
				[0, 0, 0],
				[1, 1, 0],
				[2, 3, 0],
			],
			area: 17,
		},
		{
			name: "keeps area-first when height-first could also fit every tile",
			sizes: [
				[7, 1],
				[7, 5],
				[2, 2],
				[3, 1],
			],
			attempts: 2,
			positions: [
				[1, 0, 0],
				[0, 0, 5],
				[2, 0, 6],
				[3, 2, 6],
			],
			area: 49,
		},
		{
			// Largest-first covers 51 pixels with 2 tiles. Width-first covers 33 with 3.
			name: "prefers count then area when no layout fits",
			sizes: [
				[1, 3],
				[5, 6],
				[6, 3],
				[6, 2],
				[3, 7],
			],
			attempts: 5,
			positions: [
				[1, 0, 0],
				[3, 0, 6],
				[0, 5, 0],
			],
			area: 45,
		},
	])("$name", async ({ sizes, attempts, positions, area }) => {
		vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({
			clearRect: vi.fn(),
			drawImage: vi.fn(),
		} as any);
		const builder = new AtlasBuilder(8, 0);
		const attemptsSpy = vi.spyOn(builder as any, "packTextures");
		const result = await builder.buildAtlas(
			sizes.map(([width, height], i) => ({
				path: String(i),
				image: { width, height } as HTMLImageElement,
			}))
		);
		expect(attemptsSpy).toHaveBeenCalledTimes(attempts);
		expect(Array.from(result.uvMap, ([path, uv]) => [Number(path), uv.u * 8, uv.v * 8])).toEqual(
			positions
		);
		expect(result.packingEfficiency).toBe((area / 64) * 100);
	});

	it("grows the atlas when the padded tiles don't fit", async () => {
		const builder = new AtlasBuilder(64, ATLAS_PADDING, ATLAS_ALIGN, 256);
		const create = vi
			.spyOn(builder as any, "createAtlasCanvas")
			.mockReturnValue({ canvas: {}, uvMap: new Map() });
		await builder.buildAtlas(
			Array.from({ length: 20 }, (_, i) => ({
				path: String(i),
				image: { width: 16, height: 16 } as HTMLImageElement,
			}))
		);
		expect(create.mock.calls[0][0]).toHaveLength(20);
		expect(builder["atlasSize"]).toBe(256);
	});

	it("keeps alpha-weighted colour, maximum alpha and clamped edges through four mip levels", () => {
		const atlas = document.createElement("canvas");
		atlas.width = atlas.height = 64;
		const data = new Uint8ClampedArray(64 * 64 * 4).fill(255);
		const put = (x: number, y: number, rgba: number[]) => data.set(rgba, (y * 64 + x) * 4);
		put(16, 16, [200, 0, 0, 128]);
		put(17, 16, [0, 240, 0, 64]);
		put(16, 17, [255, 255, 255, 0]);
		put(17, 17, [0, 0, 200, 64]);
		const single = [30, 50, 70, 90];
		put(48, 16, single);
		const original = data.slice();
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
		const base = new ImageData(data, 64, 64);
		vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({
			getImageData: (_x: number, _y: number, w: number, h: number) =>
				w === 64 ? base : new ImageData(new Uint8ClampedArray(w * h * 4), w, h),
			putImageData: vi.fn(),
			drawImage: vi.fn(),
		} as any);
		const loader = new AssetLoader(false);
		const texture = new THREE.CanvasTexture(atlas);
		loader["configureAtlasMips"](
			texture,
			atlas,
			new Map([
				["mix", { u: 16 / 64, v: 16 / 64, width: 2 / 64, height: 2 / 64 }],
				["single", { u: 48 / 64, v: 16 / 64, width: 1 / 64, height: 1 / 64 }],
			])
		);
		expect(data).toEqual(original);
		// Check the actual upload sources. Canvas uploads can swap red and blue on Linux.
		const levels = texture.mipmaps;
		expect(levels.map((level) => level.width)).toEqual([64, 32, 16, 8, 4, 2, 1]);
		for (const level of levels) expect(level).toBeInstanceOf(ImageData);
		expect(levels[0]).toBe(base);
		for (const level of levels.slice(1, 5) as ImageData[]) {
			const x = level.width / 4;
			const pixel = (col: number) => {
				const offset = (x * level.width + col) * 4;
				return Array.from(level.data.subarray(offset, offset + 4));
			};
			expect(pixel(x)).toEqual([100, 60, 50, 128]);
			expect(pixel(x + 1)).toEqual([100, 60, 50, 128]); // first tile owns the shared gap at level 4
			expect(pixel(3 * x)).toEqual(single);
		}
		texture.dispose();
		loader.dispose();
	});
});

describe("extrudeTileGutters", () => {
	it("fills the space around a tile with its own edge texels and leaves other tiles alone", () => {
		const size = 8;
		const data = new Uint8ClampedArray(size * size * 4);
		const put = (x: number, y: number, v: number) => data.set([v, v, v, 255], (y * size + x) * 4);
		// tile A at (1,1) 2x2 with distinct texels, tile B at (5,1) 1x1
		put(1, 1, 10);
		put(2, 1, 20);
		put(1, 2, 30);
		put(2, 2, 40);
		put(5, 1, 99);
		extrudeTileGutters(
			data,
			size,
			[
				{ x: 1, y: 1, width: 2, height: 2 },
				{ x: 5, y: 1, width: 1, height: 1 },
			],
			1
		);
		const at = (x: number, y: number) => data[(y * size + x) * 4];
		expect(at(0, 0)).toBe(10); // corner from the corner texel
		expect(at(3, 1)).toBe(20); // right edge
		expect(at(1, 3)).toBe(30); // bottom edge
		expect(at(3, 3)).toBe(40);
		expect(at(4, 1)).toBe(99); // B's own gutter, not A's
		expect(at(5, 1)).toBe(99); // tile body untouched
		expect(at(4, 4)).toBe(0); // outside every gutter
	});
});

describe("capped atlas sampling", () => {
	it("adds a define-guarded capped sample to the map chunks", () => {
		installAtlasSamplingChunks();
		installAtlasSamplingChunks();
		const chunks = THREE.ShaderChunk as unknown as Record<string, string>;
		expect(chunks.map_fragment).toContain(`#ifdef ${ATLAS_SAMPLING_DEFINE}`);
		expect(chunks.map_fragment).toContain("texture2D( map, vMapUv )");
		expect(chunks.emissivemap_fragment).toContain("atlasSampleCapped( emissiveMap");
		expect(chunks.map_pars_fragment.match(/vec4 atlasSampleCapped/g)).toHaveLength(1);
	});

	it("survives the clones that build, share and own block materials", () => {
		const source = new THREE.MeshStandardMaterial({ map: new THREE.Texture() });
		source.userData.useAtlas = true;
		useCappedAtlasSampling(source);
		expect(source.defines).toMatchObject({ STANDARD: "", [ATLAS_SAMPLING_DEFINE]: "8.0" });
		expect(source.onBeforeCompile).toBe(THREE.Material.prototype.onBeforeCompile);

		// MeshStandardMaterial.copy resets defines
		const plain = source.clone();
		expect(hasCappedAtlasSampling(plain)).toBe(false);
		carryAtlasSampling(source, plain);
		expect(hasCappedAtlasSampling(plain)).toBe(true);

		const shared = MaterialRegistry.getMaterial(source);
		expect(hasCappedAtlasSampling(shared)).toBe(true);

		const other = new THREE.MeshStandardMaterial({ map: source.map });
		expect(hasCappedAtlasSampling(MaterialRegistry.getMaterial(other))).toBe(false);
	});
});
