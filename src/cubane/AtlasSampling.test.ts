import { describe, expect, it } from "vitest";
import * as THREE from "three";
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

	it("grows the atlas when the padded tiles don't fit", async () => {
		const many = Array.from({ length: 20 }, (_, i) => tex(`t${i}`, 16, 16));
		const builder = new AtlasBuilder(64, ATLAS_PADDING, ATLAS_ALIGN, 256) as unknown as {
			atlasSize: number;
			buildNewAtlas(t: unknown[]): Promise<{ uvMap: Map<string, unknown> }>;
			createAtlasCanvas(p: Packed[]): unknown;
		};
		builder.createAtlasCanvas = () => ({ canvas: {}, uvMap: new Map() });
		await builder.buildNewAtlas(
			many.map(({ path, width, height }) => ({ path, image: { width, height } }))
		);
		expect(builder.atlasSize).toBe(256);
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
