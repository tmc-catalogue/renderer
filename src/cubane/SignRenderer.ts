import * as THREE from "three";
import { AssetLoader } from "./AssetLoader";
import { ModelResolver } from "./ModelResolver";
import { BlockMeshBuilder } from "./BlockMeshBuilder";
import { mergeOwnedStaticModelParts } from "../meshing/StaticModelParts";
import {
	DEFAULT_SIGN_FONT,
	SignFont,
	type BitmapGlyph,
	type OutlineGlyph,
	type SignGlyph,
} from "./SignFont";

/**
 * Vanilla-accurate sign rendering for cubane.
 *
 * Ported (as a reference, not a dependency) from Schematic-Mesher's Rust entity
 * mesher (`sign.rs`, `hanging_sign.rs`, `sign_text.rs`). Signs are *block entities*:
 * Minecraft renders them with a dedicated model (a board ± stick / plank / chains)
 * built from cube primitives with box-unwrapped UVs into the `entity/signs/*`
 * texture, then draws the text with the bitmap font. We reproduce that here:
 *
 *  - Geometry is built from the exact MC entity-model cubes and poses (position in
 *    1/16-block units, RotX(π) to flip Java's Y-down model into Y-up, 2/3 scale for
 *    regular signs, 1.0 for hanging), rotated about the block centre by the sign's
 *    `rotation` (standing, 16 steps) or `facing` (wall) property.
 *  - Text is baked into an upscaled copy of the sign texture using the active
 *    resource packs' font providers and browser fallback.
 *
 * Output geometry is in cubane's block-local [0,1] space (Y-up); the caller places
 * it at the block's integer coordinate, so vertices fill the cell exactly.
 */

const SIGN_WOODS = [
	"oak",
	"spruce",
	"birch",
	"jungle",
	"acacia",
	"dark_oak",
	"crimson",
	"warped",
	"mangrove",
	"cherry",
	"bamboo",
	"pale_oak",
	"poplar",
];

interface SignInfo {
	isHanging: boolean;
	isWall: boolean;
	wood: string;
	texturePath: string; // entity/signs/<wood> or entity/signs/hanging/<wood>
	facingAngle: number; // Y rotation (radians) about the block centre
}

interface EntityCube {
	origin: [number, number, number];
	dimensions: [number, number, number];
	texOffset: [number, number];
	mirror: boolean;
}

interface EntityPart {
	cubes: EntityCube[];
	position: [number, number, number];
	rotation: [number, number, number];
	scale: number;
}

type Face = "down" | "up" | "north" | "south" | "west" | "east";

const FACE_NORMALS: Record<Face, [number, number, number]> = {
	down: [0, -1, 0],
	up: [0, 1, 0],
	north: [0, 0, -1],
	south: [0, 0, 1],
	west: [-1, 0, 0],
	east: [1, 0, 0],
};

// 6 faces: corner indices into the 8-corner cube + the face direction. Mirrors the
// reference's `generate_cube_faces` face_defs / winding exactly.
const FACE_DEFS: { dir: Face; corners: [number, number, number, number] }[] = [
	{ dir: "down", corners: [4, 5, 1, 0] },
	{ dir: "up", corners: [3, 2, 6, 7] },
	{ dir: "north", corners: [1, 0, 3, 2] },
	{ dir: "south", corners: [4, 5, 6, 7] },
	{ dir: "west", corners: [0, 4, 7, 3] },
	{ dir: "east", corners: [5, 1, 2, 6] },
];

const SIGN_TEXTURE_SIZE: [number, number] = [64, 32];

// Minecraft's DyeColor text palette. Component colors use the chat palette below.
const SIGN_DYES = new Map(
	Object.entries({
		white: 0xffffff,
		orange: 0xff681f,
		magenta: 0xff00ff,
		light_blue: 0x9ac0cd,
		yellow: 0xffff00,
		lime: 0xbfff00,
		pink: 0xff69b4,
		gray: 0x808080,
		light_gray: 0xd3d3d3,
		cyan: 0x00ffff,
		purple: 0xa020f0,
		blue: 0x0000ff,
		brown: 0x8b4513,
		green: 0x00ff00,
		red: 0xff0000,
		black: 0x000000,
	})
);

type TextStyle = { color: RGB; font: string };
type TextRun = TextStyle & { text: string };
type SignText = { lines: TextRun[][]; glowing: boolean };
type SignRegion = [x: number, y: number, width: number, height: number];
type RGB = [number, number, number];
type ResolvedCharacter = { text: string; color: RGB; glyph: SignGlyph | undefined };
type CanvasText = { text: string; color: RGB; face?: OutlineGlyph };
type SignCanvas = HTMLCanvasElement | OffscreenCanvas;
type SignMaps = { map: THREE.Texture; emissiveMap: THREE.Texture | null };

export class SignRenderer {
	private fonts: SignFont;
	private basePixelCache = new Map<string, ImageData | null>();
	private textureCache = new Map<string, SignMaps>();
	private cacheGeneration = 0;
	private disposed = false;

	constructor(private assetLoader: AssetLoader) {
		this.fonts = new SignFont(assetLoader);
	}

	/** Sign pixels, fonts and baked canvases all depend on the active resource pack. */
	public clearCache(): void {
		this.cacheGeneration++;
		for (const { map, emissiveMap } of this.textureCache.values()) {
			map.dispose();
			emissiveMap?.dispose();
		}
		this.textureCache.clear();
		this.basePixelCache.clear();
		this.fonts.dispose();
		this.fonts = new SignFont(this.assetLoader);
	}

	public dispose(): void {
		this.disposed = true;
		this.clearCache();
	}

	/** Whether a block id (e.g. "minecraft:oak_wall_sign") is any kind of sign. */
	public isSign(blockName: string): boolean {
		const name = blockName.replace("minecraft:", "");
		return name.endsWith("_sign") || name === "sign";
	}

	/**
	 * Build a full sign mesh (geometry + baked-text material) for a block.
	 * Returns null if the block isn't a sign or the textures can't be loaded.
	 */
	public async buildSignMesh(
		blockName: string,
		properties: Record<string, string>,
		nbtData?: Record<string, any>
	): Promise<THREE.Object3D | null> {
		while (!this.disposed) {
			const generation = this.cacheGeneration;
			let mesh: THREE.Object3D | null;
			try {
				mesh = await this.buildSignMeshForPack(blockName, properties, nbtData);
			} catch (error) {
				if (generation !== this.cacheGeneration) continue;
				throw error;
			}
			if (generation === this.cacheGeneration) return mesh;
			// A pack switch finished while decoding. Discard the obsolete mesh and retry.
			mesh?.traverse((part) => {
				if (!(part instanceof THREE.Mesh)) return;
				part.geometry.dispose();
				for (const material of Array.isArray(part.material) ? part.material : [part.material])
					material.dispose();
			});
		}
		return null;
	}

	private async buildSignMeshForPack(
		blockName: string,
		properties: Record<string, string>,
		nbtData?: Record<string, any>
	): Promise<THREE.Object3D | null> {
		const info = this.detectSign(blockName, properties);
		if (!info) return null;

		// Modern packs provide block models and block textures, including attached chains.
		const legacyPixels = await this.getBasePixels(info.texturePath);
		if (this.disposed) return null;
		if (!legacyPixels) {
			return this.buildModernSign(blockName, properties, nbtData ?? {}, info);
		}
		const parts = this.buildParts(info);
		const geometry = this.buildGeometry(parts, info.facingAngle);

		const front = this.extractSignText(nbtData ?? {}, "front");
		const back = this.extractSignText(nbtData ?? {}, "back");
		const texture = await this.getSignTexture(info, front, back);
		if (!texture) {
			geometry.dispose();
			return null;
		}

		const material = new THREE.MeshStandardMaterial({
			...texture,
			emissive: texture.emissiveMap ? 0xffffff : 0,
			transparent: false,
			alphaTest: 0.5,
			roughness: 1.0,
			metalness: 0.0,
		});

		const mesh = new THREE.Mesh(geometry, material);
		mesh.name = `sign_${info.wood}${info.isWall ? "_wall" : ""}${info.isHanging ? "_hanging" : ""}`;

		// Geometry is already in block-local [0,1]; the caller adds it at the block
		// coordinate, so no positional offset is needed.
		const group = new THREE.Group();
		group.add(mesh);
		return group;
	}

	private async buildModernSign(
		blockName: string,
		properties: Record<string, string>,
		nbt: Record<string, any>,
		info: SignInfo
	): Promise<THREE.Object3D | null> {
		if (this.disposed) return null;
		const generation = this.cacheGeneration;
		const texturePath = `block/${info.wood}_${info.isHanging ? "hanging_sign" : "sign"}`;
		const base = await this.getBasePixels(texturePath);
		if (!base || this.disposed) return null;
		const front = this.extractSignText(nbt, "front");
		const back = this.extractSignText(nbt, "back");
		const key = JSON.stringify([texturePath, front, back]);
		let texture = this.textureCache.get(key);
		if (!texture) {
			// Regions are expressed in the legacy compositor's 64px coordinate space.
			const frontRegion: SignRegion = info.isHanging ? [4, 32, 28, 20] : [0, 4, 48, 24];
			const backRegion: SignRegion = info.isHanging ? [36, 32, 28, 20] : [0, 32, 48, 24];
			const canvas = await this.compositeSignWithText(base, [
				{ ...front, region: frontRegion },
				{ ...back, region: backRegion },
			]);
			if (generation !== this.cacheGeneration || this.disposed) return null;
			texture = this.cacheTexture(key, canvas, true);
		}
		const block = { namespace: "minecraft", name: blockName.replace("minecraft:", ""), properties };
		const resolver = new ModelResolver(this.assetLoader);
		const builder = new BlockMeshBuilder(this.assetLoader, { useAtlas: false });
		const group = new THREE.Group();
		for (const variant of await resolver.resolveBlockModel(block)) {
			const model = await this.assetLoader.getModel(variant.model);
			const part = await builder.createBlockMeshNoWater(model, variant, block);
			part.traverse((object) => {
				if (!(object instanceof THREE.Mesh)) return;
				const material = object.material as THREE.MeshStandardMaterial;
				if (material.userData.texturePath?.replace("minecraft:", "") === texturePath) {
					material.map = texture.map;
					if (texture.emissiveMap) {
						material.emissiveMap = texture.emissiveMap;
						material.emissive.setHex(0xffffff);
					}
					material.needsUpdate = true;
				}
			});
			part.rotation.set(
				(-(variant.x ?? 0) * Math.PI) / 180,
				(-(variant.y ?? 0) * Math.PI) / 180,
				0
			);
			group.add(part);
		}
		mergeOwnedStaticModelParts(group);
		return group;
	}

	// ── Detection ─────────────────────────────────────────────────────────────

	private detectSign(blockName: string, properties: Record<string, string>): SignInfo | null {
		const name = blockName.replace("minecraft:", "");
		if (!this.isSign(blockName)) return null;

		const isHanging = name.includes("hanging");
		const isWall = name.includes("wall");

		// Strip the suffixes to recover the wood prefix.
		const wood = SIGN_WOODS.find((w) => name.startsWith(`${w}_`)) ?? "oak";

		const texturePath = isHanging ? `entity/signs/hanging/${wood}` : `entity/signs/${wood}`;

		// Standing signs (and ceiling hanging signs) rotate by the 16-step `rotation`
		// property; wall variants rotate by `facing`.
		const facingAngle = isWall
			? this.facingRotationRad(properties.facing ?? "north")
			: this.standingRotationRad(properties.rotation);

		return { isHanging, isWall, wood, texturePath, facingAngle };
	}

	/**
	 * Y rotation for a wall sign's board. A wall sign mounts on the block opposite its
	 * `facing`, so the board sits on that face (a half-turn from the entity model's
	 * default orientation in this renderer): north→0, south→180°, east→90°, west→-90°.
	 */
	private facingRotationRad(facing: string): number {
		switch (facing) {
			case "south":
				return Math.PI;
			case "east":
				return Math.PI / 2;
			case "west":
				return -Math.PI / 2;
			case "north":
			default:
				return 0;
		}
	}

	/** `rotation` 0-15, each step = 22.5° clockwise from south. */
	private standingRotationRad(rotation: string | undefined): number {
		const rot = parseInt(rotation ?? "0", 10);
		return (Number.isFinite(rot) ? rot : 0) * (Math.PI / 8);
	}

	// ── Model definitions (exact MC entity-model cubes/poses) ───────────────────

	private buildParts(info: SignInfo): EntityPart[] {
		if (info.isHanging) {
			const pos: [number, number, number] = info.isWall ? [8, 10, 15] : [8, 10, 8];
			const scale = 1.0;
			const rotation: [number, number, number] = [Math.PI, 0, 0];
			const parts: EntityPart[] = [
				{
					cubes: [
						{ origin: [-7, 0, -1], dimensions: [14, 10, 2], texOffset: [0, 12], mirror: false },
					],
					position: pos,
					rotation,
					scale,
				},
			];
			if (!info.isWall) {
				parts.push({
					cubes: [
						{ origin: [-8, -6, -2], dimensions: [16, 2, 4], texOffset: [0, 0], mirror: false },
					],
					position: pos,
					rotation,
					scale,
				});
				parts.push({
					cubes: [
						{ origin: [-6, -6, -1], dimensions: [2, 6, 2], texOffset: [0, 6], mirror: false },
					],
					position: pos,
					rotation,
					scale,
				});
				parts.push({
					cubes: [{ origin: [4, -6, -1], dimensions: [2, 6, 2], texOffset: [0, 6], mirror: true }],
					position: pos,
					rotation,
					scale,
				});
			}
			return parts;
		}

		const pos: [number, number, number] = info.isWall ? [8, 3, 15] : [8, 8, 8];
		const scale = 2 / 3;
		const rotation: [number, number, number] = [Math.PI, 0, 0];
		const parts: EntityPart[] = [
			{
				cubes: [
					{ origin: [-12, -14, -1], dimensions: [24, 12, 2], texOffset: [0, 0], mirror: false },
				],
				position: pos,
				rotation,
				scale,
			},
		];
		// Standing signs have a stick; wall signs don't.
		if (!info.isWall) {
			parts.push({
				cubes: [
					{ origin: [-1, -2, -1], dimensions: [2, 14, 2], texOffset: [0, 14], mirror: false },
				],
				position: pos,
				rotation,
				scale,
			});
		}
		return parts;
	}

	// ── Geometry generation ─────────────────────────────────────────────────────

	private buildGeometry(parts: EntityPart[], facingAngle: number): THREE.BufferGeometry {
		// facing_mat = T(0.5,0,0.5) · Ry(angle) · T(-0.5,0,-0.5) — rotate about the
		// block centre (in the ground plane).
		const facingMat = new THREE.Matrix4()
			.makeTranslation(0.5, 0, 0.5)
			.multiply(new THREE.Matrix4().makeRotationY(facingAngle))
			.multiply(new THREE.Matrix4().makeTranslation(-0.5, 0, -0.5));

		// The reference model is block-local [0,1]; cubane builds block meshes in
		// [-0.5,0.5] centered space (c/16 - 0.5) and the caller places them at the
		// block coordinate. Shift the whole sign to match, else it sits +0.5 off on
		// every axis.
		const centerMat = new THREE.Matrix4().makeTranslation(-0.5, -0.5, -0.5);

		const positions: number[] = [];
		const normals: number[] = [];
		const uvs: number[] = [];
		const indices: number[] = [];

		for (const part of parts) {
			// local = T(pos/16) · Rz · Ry · Rx · S(scale)
			const local = new THREE.Matrix4()
				.makeTranslation(part.position[0] / 16, part.position[1] / 16, part.position[2] / 16)
				.multiply(new THREE.Matrix4().makeRotationZ(part.rotation[2]))
				.multiply(new THREE.Matrix4().makeRotationY(part.rotation[1]))
				.multiply(new THREE.Matrix4().makeRotationX(part.rotation[0]))
				.multiply(new THREE.Matrix4().makeScale(part.scale, part.scale, part.scale));

			const full = new THREE.Matrix4().multiplyMatrices(facingMat, local).premultiply(centerMat);
			const normalMat = new THREE.Matrix3().getNormalMatrix(full);

			for (const cube of part.cubes) {
				this.emitCube(cube, full, normalMat, positions, normals, uvs, indices);
			}
		}

		const geometry = new THREE.BufferGeometry();
		geometry.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
		geometry.setAttribute("normal", new THREE.Float32BufferAttribute(normals, 3));
		geometry.setAttribute("uv", new THREE.Float32BufferAttribute(uvs, 2));
		geometry.setIndex(indices);
		return geometry;
	}

	private emitCube(
		cube: EntityCube,
		full: THREE.Matrix4,
		normalMat: THREE.Matrix3,
		positions: number[],
		normals: number[],
		uvs: number[],
		indices: number[]
	): void {
		const [ox, oy, oz] = cube.origin;
		const [w, h, d] = cube.dimensions;
		const x0 = ox / 16;
		const y0 = oy / 16;
		const z0 = oz / 16;
		const x1 = (ox + w) / 16;
		const y1 = (oy + h) / 16;
		const z1 = (oz + d) / 16;

		// 8 corners (---, +--, ++-, -+-, --+, +-+, +++, -++)
		const corners: [number, number, number][] = [
			[x0, y0, z0],
			[x1, y0, z0],
			[x1, y1, z0],
			[x0, y1, z0],
			[x0, y0, z1],
			[x1, y0, z1],
			[x1, y1, z1],
			[x0, y1, z1],
		];
		const transformed = corners.map((c) => {
			const v = new THREE.Vector3(c[0], c[1], c[2]).applyMatrix4(full);
			return [v.x, v.y, v.z] as [number, number, number];
		});

		for (const { dir, corners: ci } of FACE_DEFS) {
			const faceUVs = this.cubeFaceUVs(cube.texOffset, cube.dimensions, dir, cube.mirror);

			const dn = FACE_NORMALS[dir];
			const n = new THREE.Vector3(dn[0], dn[1], dn[2]).applyMatrix3(normalMat).normalize();

			const vStart = positions.length / 3;
			for (let i = 0; i < 4; i++) {
				const p = transformed[ci[i]];
				positions.push(p[0], p[1], p[2]);
				normals.push(n.x, n.y, n.z);
				uvs.push(faceUVs[i][0], faceUVs[i][1]);
			}

			// Side faces wind 0-1-2 / 0-2-3; up/down wind 0-2-1 / 0-3-2.
			const isSide = dir === "north" || dir === "south" || dir === "west" || dir === "east";
			if (isSide) {
				indices.push(vStart, vStart + 1, vStart + 2, vStart, vStart + 2, vStart + 3);
			} else {
				indices.push(vStart, vStart + 2, vStart + 1, vStart, vStart + 3, vStart + 2);
			}
		}
	}

	/**
	 * Box-unwrap UVs for one cube face (Minecraft layout). Normalized with a
	 * top-left origin; the sign texture is created with `flipY = false` so these
	 * map 1:1 onto the canvas pixels.
	 */
	private cubeFaceUVs(
		texOffset: [number, number],
		dimensions: [number, number, number],
		face: Face,
		mirror: boolean
	): [number, number][] {
		const u0 = texOffset[0];
		const v0 = texOffset[1];
		const [w, h, d] = dimensions;
		const [tw, th] = SIGN_TEXTURE_SIZE;

		let left: number, top: number, right: number, bottom: number;
		switch (face) {
			case "down":
				[left, top, right, bottom] = [u0 + d, v0, u0 + d + w, v0 + d];
				break;
			case "up":
				[left, top, right, bottom] = [u0 + d + w, v0, u0 + d + w + w, v0 + d];
				break;
			case "north":
				[left, top, right, bottom] = [u0 + d, v0 + d, u0 + d + w, v0 + d + h];
				break;
			case "south":
				[left, top, right, bottom] = [u0 + d + w + d, v0 + d, u0 + d + w + d + w, v0 + d + h];
				break;
			case "west":
				[left, top, right, bottom] = [u0, v0 + d, u0 + d, v0 + d + h];
				break;
			case "east":
				[left, top, right, bottom] = [u0 + d + w, v0 + d, u0 + d + w + d, v0 + d + h];
				break;
		}

		const nl = left / tw;
		const nt = top / th;
		const nr = right / tw;
		const nb = bottom / th;

		if (face === "up") {
			return mirror
				? [
						[nr, nb],
						[nl, nb],
						[nl, nt],
						[nr, nt],
					]
				: [
						[nl, nb],
						[nr, nb],
						[nr, nt],
						[nl, nt],
					];
		}
		return mirror
			? [
					[nl, nt],
					[nr, nt],
					[nr, nb],
					[nl, nb],
				]
			: [
					[nr, nt],
					[nl, nt],
					[nl, nb],
					[nr, nb],
				];
	}

	// ── Text extraction (modern front_text.messages + legacy Text1-4) ───────────

	private extractSignText(nbt: Record<string, any>, side: "front" | "back"): SignText {
		const key = `${side}_text`;
		const data = nbt[key] ?? nbt.Text?.[key];
		const legacy = side === "front" ? nbt : undefined;
		const storedColor = data?.color ?? legacy?.Color;
		const storedGlow = data?.has_glowing_text ?? legacy?.GlowingText;
		const glowing = storedGlow === true || storedGlow === 1;
		const colorName = typeof storedColor === "string" ? storedColor : "black";
		const dye = SIGN_DYES.get(colorName);
		const color = dye === undefined ? this.textColorRgb(colorName) : this.unpackRgb(dye);
		if (dye !== undefined && !glowing) {
			for (const [i, channel] of color.entries()) color[i] = Math.floor(channel * 0.4);
		}
		const lines = Array.from({ length: 4 }, (_, i) =>
			this.parseTextComponent(
				Array.isArray(data?.messages) ? data.messages[i] : legacy?.[`Text${i + 1}`],
				color
			)
		);
		return { lines, glowing };
	}

	// ── Texture (base + baked text) ─────────────────────────────────────────────

	private async getSignTexture(
		info: SignInfo,
		front: SignText,
		back: SignText
	): Promise<SignMaps | null> {
		if (this.disposed) return null;
		const generation = this.cacheGeneration;
		const cacheKey = JSON.stringify([info.texturePath, info.isWall, front, back]);
		const cached = this.textureCache.get(cacheKey);
		if (cached) return cached;

		const base = await this.getBasePixels(info.texturePath);
		if (!base || this.disposed) return null;

		const first: SignRegion = info.isHanging ? [2, 14, 14, 10] : [2, 2, 24, 12];
		const second: SignRegion = info.isHanging ? [18, 14, 14, 10] : [28, 2, 24, 12];
		// The wall model's outward face is opposite the standing model's default front.
		const canvas = await this.compositeSignWithText(base, [
			{ ...front, region: info.isWall ? second : first },
			{ ...back, region: info.isWall ? first : second },
		]);

		if (generation !== this.cacheGeneration || this.disposed) return null;
		return this.cacheTexture(cacheKey, canvas, false);
	}

	private cacheTexture(
		key: string,
		{ canvas, glow }: { canvas: SignCanvas; glow?: SignCanvas },
		flipY: boolean
	): SignMaps {
		const cached = this.textureCache.get(key);
		if (cached) return cached;
		const maps = {
			map: this.makeTexture(canvas, flipY),
			emissiveMap: glow ? this.makeTexture(glow, flipY) : null,
		};
		this.textureCache.set(key, maps);
		return maps;
	}

	private makeTexture(canvas: SignCanvas, flipY: boolean): THREE.Texture {
		const texture = new THREE.CanvasTexture(canvas as HTMLCanvasElement);
		texture.flipY = flipY;
		texture.magFilter = THREE.NearestFilter;
		texture.minFilter = THREE.NearestFilter;
		texture.generateMipmaps = false;
		// Match cubane's block textures: no sRGB decode on sample (gamma is applied in
		// post-processing). SRGBColorSpace here would render signs darker than blocks.
		texture.colorSpace = THREE.NoColorSpace;
		return texture;
	}

	private async getBasePixels(texturePath: string): Promise<ImageData | null> {
		if (this.disposed) return null;
		if (this.basePixelCache.has(texturePath)) return this.basePixelCache.get(texturePath)!;
		const generation = this.cacheGeneration;
		const data = await this.assetLoader.getTexturePixels(texturePath);
		if (!this.disposed && generation === this.cacheGeneration)
			this.basePixelCache.set(texturePath, data);
		return data;
	}

	private imageDataToCanvas(img: ImageData): HTMLCanvasElement | OffscreenCanvas {
		const canvas = this.makeCanvas(img.width, img.height);
		const ctx = canvas.getContext("2d") as CanvasRenderingContext2D;
		ctx.putImageData(img, 0, 0);
		return canvas;
	}

	private makeCanvas(w: number, h: number): HTMLCanvasElement | OffscreenCanvas {
		if (typeof document !== "undefined") {
			const c = document.createElement("canvas");
			c.width = w;
			c.height = h;
			return c;
		}
		return new OffscreenCanvas(w, h);
	}

	// ── Text compositing (port of sign_text.rs) ─────────────────────────────────

	private async resolveLine(line: TextRun[], fonts: SignFont) {
		const characters = await Promise.all(
			line.flatMap(({ text, color, font }) =>
				[...text].map(
					async (char): Promise<ResolvedCharacter> => ({
						text: char,
						color,
						glyph: await fonts.getGlyph(font, char.codePointAt(0)!),
					})
				)
			)
		);
		const plain = line.every(({ font }) => font === DEFAULT_SIGN_FONT || font === "default");
		const missing = characters.some(({ glyph }) => !glyph);
		const implicit = characters.every(
			({ glyph }) => !glyph || glyph.kind === "space" || (glyph.kind === "bitmap" && glyph.implicit)
		);
		// The browser shapes ordinary Arabic and Hebrew phrases. Keep Minecraft's
		// glyphs for scripts and symbols outside those basic blocks in mixed lines.
		const rtl = characters.some(({ text }) => /[\u0590-\u06ff]/u.test(text));
		const vanillaRtl =
			rtl &&
			characters.every(
				({ text, glyph }) =>
					/[\p{ASCII}\u0590-\u06ff]/u.test(text) &&
					(!glyph || glyph.kind === "space" || (glyph.kind === "bitmap" && glyph.vanilla))
			);
		return { line, characters, browserLine: plain && ((implicit && missing) || vanillaRtl) };
	}

	private async compositeSignWithText(
		base: ImageData,
		sides: (SignText & { region: SignRegion })[]
	): Promise<{ canvas: SignCanvas; glow?: SignCanvas }> {
		if (!sides.some(({ lines }) => lines.some((line) => line.length > 0))) {
			return { canvas: this.imageDataToCanvas(base) };
		}

		const fonts = this.fonts;
		const textSides = await Promise.all(
			sides.map(async ({ lines, ...side }) => ({
				...side,
				lines: await Promise.all(lines.map((line) => this.resolveLine(line, fonts))),
			}))
		);
		const needsDetail = textSides.some(({ lines }) =>
			lines.some(({ characters }) =>
				characters.some(
					({ text, glyph }) =>
						text.codePointAt(0)! > 126 ||
						glyph?.kind === "outline" ||
						!glyph ||
						(glyph.kind === "bitmap" && !glyph.vanilla && !glyph.implicit)
				)
			)
		);
		const scale = needsDetail ? 4 * Math.ceil(64 / base.height) : 4;
		const outW = base.width * scale;
		const outH = base.height * scale;
		const out = new Uint8ClampedArray(outW * outH * 4);

		for (let y = 0; y < outH; y++) {
			const srcY = Math.floor(y / scale);
			for (let x = 0; x < outW; x++) {
				const srcX = Math.floor(x / scale);
				const s = (srcY * base.width + srcX) * 4;
				const d = (y * outW + x) * 4;
				out[d] = base.data[s];
				out[d + 1] = base.data[s + 1];
				out[d + 2] = base.data[s + 2];
				out[d + 3] = base.data[s + 3];
			}
		}

		const makeLayer = (pixels: Uint8ClampedArray<ArrayBuffer>) => {
			const canvas = this.makeCanvas(outW, outH);
			const ctx = canvas.getContext("2d") as CanvasRenderingContext2D;
			const draws: (() => void)[] = [];
			return { canvas, ctx, pixels, draws };
		};
		const board = makeLayer(out);
		const ink = sides.some((s) => s.glowing && s.lines.some((line) => line.length))
			? makeLayer(new Uint8ClampedArray(out.length))
			: undefined;
		const px = outW / SIGN_TEXTURE_SIZE[0];

		for (const {
			lines,
			glowing,
			region: [rx, ry, rw, rh],
		} of textSides) {
			const { ctx, pixels, draws } = glowing && ink ? ink : board;
			const left = Math.round(rx * px);
			const right = Math.min(outW, Math.round((rx + rw) * px));
			const top = Math.round(ry * px);
			const bottom = Math.min(outH, Math.round((ry + rh) * px));
			for (const [i, { line, characters, browserLine }] of lines.entries()) {
				if (line.length === 0) continue;
				const y = top + Math.round(((bottom - top) * i) / 4);
				const nextY = top + Math.round(((bottom - top) * (i + 1)) / 4);
				const row: SignRegion = [left, y, right - left, nextY - y];
				if (row[2] <= 0 || row[3] <= 0) continue;
				if (browserLine) {
					draws.push(() => this.renderNativeLine(ctx, line, row, glowing));
				} else {
					this.layoutGlyphLine(ctx, pixels, outW, characters, row, glowing, scale / 4, draws);
				}
			}
		}
		if (ink) {
			// Cut the glowing text out of the lit board so the glyph colour is added
			// exactly once, independently of light direction. Only native fonts need
			// a canvas readback to get their antialiased coverage.
			let pixels = ink.pixels;
			if (ink.draws.length) {
				// The bitmap blitter works in premultiplied RGB. ImageData uses
				// straight alpha when compositing browser-shaped glyphs over it.
				for (let i = 0; i < pixels.length; i += 4) {
					const alpha = pixels[i + 3];
					if (alpha && alpha < 255)
						for (let channel = i; channel < i + 3; channel++) pixels[channel] *= 255 / alpha;
				}
				ink.ctx.putImageData(new ImageData(pixels, outW, outH), 0, 0);
				for (const draw of ink.draws) draw();
				pixels = ink.ctx.getImageData(0, 0, outW, outH).data;
			}
			for (let i = 0; i < pixels.length; i += 4) {
				const coverage = pixels[i + 3] / 255;
				for (let channel = i; channel < i + 3; channel++) {
					out[channel] *= 1 - coverage;
					if (ink.draws.length) pixels[channel] *= coverage;
				}
				// The material alpha-tests the board before sampling the emission.
				out[i + 3] = pixels[i + 3] + out[i + 3] * (1 - coverage);
				pixels[i + 3] = 255;
			}
			ink.ctx.putImageData(new ImageData(pixels, outW, outH), 0, 0);
		}
		board.ctx.putImageData(new ImageData(out, outW, outH), 0, 0);
		for (const draw of board.draws) draw();
		return { canvas: board.canvas, glow: ink?.canvas };
	}

	private layoutGlyphLine(
		ctx: CanvasRenderingContext2D,
		pixels: Uint8ClampedArray,
		stride: number,
		characters: ResolvedCharacter[],
		row: SignRegion,
		glowing: boolean,
		pixelSize: number,
		drawCanvasText: (() => void)[]
	): void {
		const [left, top, width, height] = row;
		const pieces: ({ glyph: BitmapGlyph; color: RGB } | { space: number } | CanvasText)[] = [];
		for (const { text, color, glyph } of characters) {
			if (glyph?.kind === "bitmap") pieces.push({ glyph, color });
			else if (glyph?.kind === "space") pieces.push({ space: glyph.advance });
			else {
				const previous = pieces[pieces.length - 1];
				if (
					previous &&
					"text" in previous &&
					previous.color === color &&
					previous.face?.family === glyph?.family &&
					previous.face?.size === glyph?.size &&
					previous.face?.shiftX === glyph?.shiftX &&
					previous.face?.shiftY === glyph?.shiftY
				) {
					previous.text += text;
				} else {
					pieces.push({ text, color, face: glyph });
				}
			}
		}

		let cursor = 0;
		let minX = 0;
		let maxX = 0;
		let above = 7;
		let below = 1;
		const positioned = pieces.flatMap((piece) => {
			if ("space" in piece) {
				cursor += piece.space;
				return [];
			}
			const x = cursor;
			if ("glyph" in piece) {
				const glyph = piece.glyph;
				above = Math.max(above, glyph.ascent);
				below = Math.max(below, glyph.height * glyph.scale - glyph.ascent);
				minX = Math.min(minX, x);
				maxX = Math.max(maxX, x + glyph.width * glyph.scale);
				cursor += glyph.advance;
			} else {
				const { face } = piece;
				// Measure at higher precision than the logical Minecraft pixel size.
				ctx.font = this.canvasFont(face, 4);
				ctx.textAlign = "left";
				ctx.textBaseline = "alphabetic";
				const metrics = ctx.measureText(piece.text);
				const shiftX = face?.shiftX ?? 0;
				const shiftY = face?.shiftY ?? 0;
				minX = Math.min(minX, x + shiftX - metrics.actualBoundingBoxLeft / 4);
				maxX = Math.max(maxX, x + shiftX + metrics.actualBoundingBoxRight / 4);
				above = Math.max(above, metrics.actualBoundingBoxAscent / 4 - shiftY);
				below = Math.max(below, metrics.actualBoundingBoxDescent / 4 + shiftY);
				cursor += metrics.width / 4;
			}
			return [{ piece, x, end: cursor }];
		});
		maxX = Math.max(maxX, cursor);
		const resolution = height / (8 * pixelSize);
		const scaleY = Math.min(
			Math.min(2, Math.floor(resolution) || resolution) * pixelSize,
			height / (above + below)
		);
		const fitWidth = characters.some(
			({ glyph, text }) =>
				text.codePointAt(0)! > 126 ||
				!glyph ||
				glyph.kind === "outline" ||
				(glyph.kind === "bitmap" && !glyph.implicit && !glyph.vanilla)
		);
		const scaleX = fitWidth ? Math.min(scaleY, width / Math.max(1, maxX - minX)) : scaleY;
		const x0 = left + Math.max(0, (width - (maxX - minX) * scaleX) / 2) - minX * scaleX;
		const baseline = top + (height + (above - below) * scaleY) / 2;

		const visible = [];
		for (const position of positioned) {
			if (!fitWidth && x0 + position.end * scaleX > left + width) break;
			visible.push(position);
		}
		for (const outline of glowing ? [true, false] : [false]) {
			for (const { piece, x } of visible) {
				if ("glyph" in piece) {
					const { glyph, color } = piece;
					const offsetX = x0 + x * scaleX;
					const offsetY = baseline - glyph.ascent * scaleY;
					if (outline) {
						const rgb = this.outlineColor(color);
						for (let dy = -1; dy <= 1; dy++) {
							for (let dx = -1; dx <= 1; dx++) {
								this.blitGlyph(
									pixels,
									stride,
									glyph,
									row,
									offsetX + dx * pixelSize,
									offsetY + dy * pixelSize,
									scaleX,
									scaleY,
									rgb,
									true
								);
							}
						}
					} else {
						this.blitGlyph(
							pixels,
							stride,
							glyph,
							row,
							offsetX,
							offsetY,
							scaleX,
							scaleY,
							color,
							false
						);
					}
				} else {
					const penX = x0 + (x + (piece.face?.shiftX ?? 0)) * scaleX;
					const penY = baseline + (piece.face?.shiftY ?? 0) * scaleY;
					drawCanvasText.push(() =>
						this.drawFontSpan(ctx, piece, row, penX, penY, scaleX, scaleY, outline)
					);
				}
			}
		}
	}

	private blitGlyph(
		pixels: Uint8ClampedArray,
		stride: number,
		glyph: BitmapGlyph,
		[left, top, width, height]: SignRegion,
		x0: number,
		y0: number,
		scaleX: number,
		scaleY: number,
		color: RGB,
		outline: boolean
	): void {
		const dx = glyph.scale * scaleX;
		const dy = glyph.scale * scaleY;
		const xEnd = Math.min(Math.ceil(x0 + glyph.width * dx), left + width);
		const yEnd = Math.min(Math.ceil(y0 + glyph.height * dy), top + height);
		for (let y = Math.max(Math.ceil(y0), top); y < yEnd; y++) {
			const srcY = glyph.y + Math.floor((y - y0) / dy);
			for (let x = Math.max(Math.ceil(x0), left); x < xEnd; x++) {
				const srcX = glyph.x + Math.floor((x - x0) / dx);
				const src = (srcY * glyph.image.width + srcX) * 4;
				const alpha = glyph.image.data[src + 3];
				if (!alpha) continue;

				const dst = (y * stride + x) * 4;
				const a = alpha / 255;
				for (let i = 0; i < 3; i++) {
					const ink = outline ? color[i] : (color[i] * glyph.image.data[src + i]) / 255;
					pixels[dst + i] = ink * a + pixels[dst + i] * (1 - a);
				}
				pixels[dst + 3] = alpha + pixels[dst + 3] * (1 - a);
			}
		}
	}

	private canvasFont(face: OutlineGlyph | undefined, scale: number): string {
		return `${(face?.size ?? 8) * scale}px ${face ? `"${face.family}"` : "sans-serif"}`;
	}

	private drawFontSpan(
		ctx: CanvasRenderingContext2D,
		{ text, color, face }: CanvasText,
		row: SignRegion,
		x: number,
		y: number,
		scaleX: number,
		scaleY: number,
		outline: boolean
	): void {
		ctx.save();
		ctx.beginPath();
		ctx.rect(...row);
		ctx.clip();
		ctx.translate(x, y);
		ctx.scale(scaleX / scaleY, 1);
		ctx.font = this.canvasFont(face, scaleY);
		ctx.textAlign = "left";
		ctx.textBaseline = "alphabetic";
		ctx.direction = "ltr";
		if (outline) {
			ctx.lineJoin = "round";
			ctx.lineWidth = 2;
			ctx.strokeStyle = `rgb(${this.outlineColor(color).join(",")})`;
			ctx.strokeText(text, 0, 0);
		} else {
			ctx.fillStyle = `rgb(${color.join(",")})`;
			ctx.fillText(text, 0, 0);
		}
		ctx.restore();
	}

	private renderNativeLine(
		ctx: CanvasRenderingContext2D,
		line: TextRun[],
		[left, top, width, height]: SignRegion,
		glowing: boolean
	): void {
		ctx.save();
		ctx.beginPath();
		ctx.rect(left, top, width, height);
		ctx.clip();
		ctx.font = `${Math.max(1, Math.floor(height * 0.85))}px sans-serif`;
		ctx.textAlign = "left";
		ctx.textBaseline = "alphabetic";

		const firstLetter =
			line
				.map(({ text }) => text)
				.join("")
				.match(/\p{Letter}/u)?.[0] ?? "";
		const rtl = /[\p{Script=Arabic}\p{Script=Hebrew}\p{Script=Syriac}\p{Script=Thaana}]/u.test(
			firstLetter
		);
		ctx.direction = rtl ? "rtl" : "ltr";
		const runs = (rtl ? [...line].reverse() : line).map(({ text, color: rgb }) => ({
			text,
			rgb,
			metrics: ctx.measureText(text),
		}));

		let advance = 0;
		let minX = 0;
		let maxX = 0;
		let ascent = 0;
		let descent = 0;
		for (const { metrics } of runs) {
			minX = Math.min(minX, advance - metrics.actualBoundingBoxLeft);
			maxX = Math.max(maxX, advance + metrics.actualBoundingBoxRight);
			advance += metrics.width;
			ascent = Math.max(ascent, metrics.actualBoundingBoxAscent);
			descent = Math.max(descent, metrics.actualBoundingBoxDescent);
		}
		maxX = Math.max(advance, maxX);
		const padding = glowing ? 2 : 1;
		const scaleX = Math.min(1, Math.max(1, width - 2 * padding) / (maxX - minX));
		const scaleY = Math.min(1, Math.max(1, height - 2 * padding) / (ascent + descent));
		ctx.translate(
			left + (width - (maxX + minX) * scaleX) / 2,
			top + (height + (ascent - descent) * scaleY) / 2
		);
		ctx.scale(scaleX, scaleY);
		if (glowing) {
			ctx.lineJoin = "round";
			ctx.lineWidth = 2;
			let x = 0;
			for (const { text, rgb, metrics } of runs) {
				ctx.strokeStyle = `rgb(${this.outlineColor(rgb).join(",")})`;
				ctx.strokeText(text, x, 0);
				x += metrics.width;
			}
		}
		let x = 0;
		for (const { text, rgb, metrics } of runs) {
			ctx.fillStyle = `rgb(${rgb.join(",")})`;
			ctx.fillText(text, x, 0);
			x += metrics.width;
		}
		ctx.restore();
	}

	private outlineColor(rgb: RGB): RGB {
		if (rgb.every((value) => value === 0)) return [240, 235, 204];
		return [Math.floor(rgb[0] * 0.4), Math.floor(rgb[1] * 0.4), Math.floor(rgb[2] * 0.4)];
	}

	// ── Text component parsing ──────────────────────────────────────────────────

	private parseTextComponent(message: unknown, color: RGB): TextRun[] {
		let value = message;
		// Legacy text components are often JSON strings. Plain modern strings such
		// as "1" and "true" are literal text, even though they are also valid JSON.
		if (typeof message === "string" && /^\s*["{[]/.test(message)) {
			try {
				value = JSON.parse(message);
			} catch {
				// The opening character can also be part of a literal message.
			}
		}
		const runs: TextRun[] = [];
		this.parseJsonValue(value, { color, font: DEFAULT_SIGN_FONT }, runs);
		return runs.some(({ text }) => text.trim() !== "") ? runs : [];
	}

	private parseJsonValue(value: unknown, style: TextStyle, runs: TextRun[]): TextStyle {
		if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") {
			const text = String(value);
			if (text === "") return style;
			const previous = runs[runs.length - 1];
			if (
				previous?.font === style.font &&
				previous.color.every((channel, i) => channel === style.color[i])
			) {
				previous.text += text;
			} else {
				runs.push({ text, ...style });
			}
		} else if (Array.isArray(value)) {
			const [root, ...siblings] = value;
			const inherited = this.parseJsonValue(root, style, runs);
			for (const sibling of siblings) this.parseJsonValue(sibling, inherited, runs);
			return inherited;
		} else if (value && typeof value === "object") {
			const component = value as {
				text?: unknown;
				color?: unknown;
				font?: unknown;
				extra?: unknown;
			};
			const inherited = {
				color:
					typeof component.color === "string" ? this.textColorRgb(component.color) : style.color,
				font: typeof component.font === "string" ? component.font : style.font,
			};
			this.parseJsonValue(component.text, inherited, runs);
			if (Array.isArray(component.extra)) {
				for (const child of component.extra) this.parseJsonValue(child, inherited, runs);
			}
			return inherited;
		}
		return style;
	}

	private unpackRgb(color: number): RGB {
		return [(color >> 16) & 0xff, (color >> 8) & 0xff, color & 0xff];
	}

	private textColorRgb(color: string): [number, number, number] {
		switch (color) {
			case "black":
				return [0, 0, 0];
			case "dark_blue":
				return [0, 0, 170];
			case "dark_green":
				return [0, 170, 0];
			case "dark_aqua":
				return [0, 170, 170];
			case "dark_red":
				return [170, 0, 0];
			case "dark_purple":
				return [170, 0, 170];
			case "gold":
				return [255, 170, 0];
			case "gray":
				return [170, 170, 170];
			case "dark_gray":
				return [85, 85, 85];
			case "blue":
				return [85, 85, 255];
			case "green":
				return [85, 255, 85];
			case "aqua":
				return [85, 255, 255];
			case "red":
				return [255, 85, 85];
			case "light_purple":
				return [255, 85, 255];
			case "yellow":
				return [255, 255, 85];
			case "white":
				return [255, 255, 255];
			default: {
				// Support #rrggbb hex colors.
				const m = /^#?([0-9a-fA-F]{6})$/.exec(color);
				return m ? this.unpackRgb(parseInt(m[1], 16)) : [0, 0, 0];
			}
		}
	}
}
