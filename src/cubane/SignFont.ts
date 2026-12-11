import JSZip from "jszip";
import type { AssetLoader } from "./AssetLoader";
import { readFontCoverage } from "./SignFontCoverage";

export const DEFAULT_SIGN_FONT = "minecraft:default";

export type BitmapGlyph = {
	kind: "bitmap";
	image: Pick<ImageData, "data" | "width">;
	x: number;
	y: number;
	width: number;
	height: number;
	scale: number;
	ascent: number;
	advance: number;
	implicit?: boolean;
	vanilla?: boolean;
};

export type OutlineGlyph = {
	kind: "outline";
	family: string;
	size: number;
	shiftX: number;
	shiftY: number;
};

export type SignGlyph = BitmapGlyph | OutlineGlyph | { kind: "space"; advance: number };

type Provider = (codePoint: number) => SignGlyph | undefined | Promise<SignGlyph | undefined>;
type ProviderStack = { preferred: Provider[]; alternate: Provider[] };
type Filter = { uniform?: boolean; jp?: boolean };
type Definition = { filter?: Filter } & (
	| { type: "reference"; id: string }
	| { type: "bitmap"; file: string; chars: string[]; height?: number; ascent: number }
	| { type: "space"; advances: Record<string, number> }
	| { type: "unihex"; hex_file: string; size_overrides?: HexOverride[] }
	| { type: "legacy_unicode"; sizes: string; template: string }
	| { type: "ttf"; file: string; size?: number; shift?: [number, number]; skip?: string | string[] }
);

type HexOverride = { from: string; to: string; left: number; right: number };

function identifier(value: string): string {
	return value.includes(":") ? value : `minecraft:${value}`;
}

// AssetLoader uses category/namespace:path to read a namespaced ZIP entry.
function assetPath(id: string, category?: string): string {
	const [namespace, path] = identifier(id).split(":", 2);
	if (category)
		return namespace === "minecraft" ? `${category}/${path}` : `${category}/${namespace}:${path}`;
	const slash = path.indexOf("/");
	if (namespace === "minecraft") return path;
	if (slash < 0) return `${namespace}:${path}`;
	return `${path.slice(0, slash)}/${namespace}:${path.slice(slash + 1)}`;
}

function rightmostInk(
	image: ImageData,
	x: number,
	y: number,
	width: number,
	height: number
): number {
	for (let column = width - 1; column >= 0; column--) {
		for (let row = 0; row < height; row++) {
			if (image.data[((y + row) * image.width + x + column) * 4 + 3]) return column + 1;
		}
	}
	return 0;
}

function bitmapGlyph(
	image: ImageData,
	x: number,
	y: number,
	width: number,
	height: number,
	logicalHeight: number,
	ascent: number,
	implicit = false
): SignGlyph {
	const scale = logicalHeight / height;
	const ink = rightmostInk(image, x, y, width, height);
	const advance = Math.round(ink * scale) + 1;
	if (ink === 0 || logicalHeight <= 0) return { kind: "space", advance };
	return { kind: "bitmap", image, x, y, width: ink, height, scale, ascent, advance, implicit };
}

let fontFaceId = 0;

export class SignFont {
	private readonly definitions = new Map<string, Promise<Definition[]>>();
	private readonly providers = new Map<string, Promise<Provider[]>>();
	private readonly readers = new Map<Definition, Provider>();
	private readonly textures = new Map<string, Promise<ImageData | null>>();
	private readonly outlines = new Map<
		string,
		Promise<{ family: string; covers: (codePoint: number) => boolean } | undefined>
	>();
	private readonly glyphs = new Map<string, Map<number, Promise<SignGlyph | undefined>>>();
	private readonly faces = new Set<FontFace>();
	private disposed = false;

	constructor(private readonly assets: AssetLoader) {}

	public dispose(): void {
		this.disposed = true;
		for (const face of this.faces) document.fonts.delete(face);
		this.faces.clear();
	}

	public getGlyph(font: string, codePoint: number): Promise<SignGlyph | undefined> {
		const id = identifier(font);
		let glyphs = this.glyphs.get(id);
		if (!glyphs) this.glyphs.set(id, (glyphs = new Map()));
		let resolved = glyphs.get(codePoint);
		if (!resolved) {
			resolved = this.findGlyph(id, codePoint);
			glyphs.set(codePoint, resolved);
		}
		return resolved;
	}

	private async findGlyph(id: string, codePoint: number): Promise<SignGlyph | undefined> {
		let providers = this.providers.get(id);
		if (!providers) {
			providers = this.resolveProviders(id, new Set()).then(({ preferred, alternate }) => [
				...preferred,
				...alternate,
			]);
			this.providers.set(id, providers);
		}
		for (const readGlyph of await providers) {
			if (this.disposed) return undefined;
			const glyph = await readGlyph(codePoint);
			if (glyph) return glyph;
		}
		if (id !== DEFAULT_SIGN_FONT) return this.getGlyph(DEFAULT_SIGN_FONT, codePoint);

		// Some older block-only packs include font textures without font definitions.
		if (codePoint >= 32 && codePoint < 127) {
			const image = await this.getTexture("minecraft:font/ascii.png");
			if (!image) return undefined;
			const width = Math.floor(image.width / 16);
			const height = Math.floor(image.height / 16);
			if (width === 0 || height === 0) return undefined;
			if (codePoint === 32) return { kind: "space", advance: 4 };
			const glyph = bitmapGlyph(
				image,
				(codePoint % 16) * width,
				(codePoint >> 4) * height,
				width,
				height,
				8,
				7,
				true
			);
			return glyph.kind === "bitmap" ? glyph : undefined;
		}
		return this.readProvider(LEGACY_UNICODE)(codePoint);
	}

	private async resolveProviders(id: string, ancestors: Set<string>): Promise<ProviderStack> {
		const preferred: Provider[] = [];
		const alternate: Provider[] = [];
		if (ancestors.has(id) || this.disposed) return { preferred, alternate };
		const path = new Set(ancestors).add(id);
		let definitions = this.definitions.get(id);
		if (!definitions) {
			definitions = this.readDefinitions(id);
			this.definitions.set(id, definitions);
		}
		for (const def of await definitions) {
			// Keep the default appearance, with optional variants available for
			// characters that have no glyph under the default font options.
			const active = def.filter?.uniform !== true && def.filter?.jp !== true;
			if (def.type === "reference") {
				if (typeof def.id !== "string") continue;
				const referenced = await this.resolveProviders(identifier(def.id), path);
				(active ? preferred : alternate).push(...referenced.preferred);
				alternate.push(...referenced.alternate);
			} else {
				(active ? preferred : alternate).push(this.readProvider(def));
			}
		}
		return { preferred, alternate };
	}

	private async readDefinitions(id: string): Promise<Definition[]> {
		const layers = await this.assets.getResourceStrings(assetPath(`${id}.json`, "font"));
		return layers.flatMap((layer) => {
			try {
				const { providers } = JSON.parse(layer);
				return Array.isArray(providers)
					? (providers
							.filter((def) => def && typeof def.type === "string")
							.map((def) => ({
								...def,
								type: def.type.replace(/^minecraft:/, ""),
							})) as Definition[])
					: [];
			} catch {
				return [];
			}
		});
	}

	private readProvider(def: Exclude<Definition, { type: "reference" }>): Provider {
		const cached = this.readers.get(def);
		if (cached) return cached;
		let provider: Provider = () => undefined;
		switch (def.type) {
			case "bitmap":
				if (
					typeof def.file === "string" &&
					Array.isArray(def.chars) &&
					def.chars.every((row) => typeof row === "string") &&
					Number.isFinite(def.ascent)
				) {
					provider = this.bitmapProvider(def);
				}
				break;
			case "space":
				provider = (cp) => {
					const advance = def.advances?.[String.fromCodePoint(cp)];
					return Number.isFinite(advance) ? { kind: "space", advance } : undefined;
				};
				break;
			case "unihex":
				if (typeof def.hex_file === "string") provider = this.hexProvider(def);
				break;
			case "legacy_unicode":
				if (typeof def.sizes === "string" && typeof def.template === "string")
					provider = this.legacyProvider(def);
				break;
			case "ttf":
				if (typeof def.file === "string") provider = this.outlineProvider(def);
				break;
		}
		this.readers.set(def, provider);
		return provider;
	}

	private getTexture(file: string): Promise<ImageData | null> {
		const id = identifier(file);
		let texture = this.textures.get(id);
		if (!texture) {
			texture = id.endsWith(".png")
				? this.assets.getTexturePixels(id.slice(0, -4).replace(/^minecraft:/, "")).catch(() => null)
				: Promise.resolve(null);
			this.textures.set(id, texture);
		}
		return texture;
	}

	private bitmapProvider(def: Extract<Definition, { type: "bitmap" }>): Provider {
		const rows = def.chars.map((row) => [...row]);
		const columns = rows[0]?.length ?? 0;
		if (!columns || rows.some((row) => row.length !== columns)) return () => undefined;
		const cells = new Map<number, number>();
		rows.forEach((row, y) =>
			row.forEach((char, x) => {
				const cp = char.codePointAt(0)!;
				if (cp !== 0) cells.set(cp, y * columns + x);
			})
		);
		const logicalHeight = Number.isFinite(def.height) ? def.height! : 8;
		return async (cp) => {
			const cell = cells.get(cp);
			if (cell === undefined) return undefined;
			const image = await this.getTexture(def.file);
			if (!image) return undefined;
			const width = Math.floor(image.width / columns);
			const height = Math.floor(image.height / rows.length);
			if (!width || !height) return undefined;
			const glyph = bitmapGlyph(
				image,
				(cell % columns) * width,
				Math.floor(cell / columns) * height,
				width,
				height,
				logicalHeight,
				def.ascent
			);
			if (glyph.kind === "bitmap") {
				glyph.vanilla = /^minecraft:font\/(ascii|accented|nonlatin_european)\.png$/.test(
					identifier(def.file)
				);
			}
			return glyph;
		};
	}

	private hexProvider(def: Extract<Definition, { type: "unihex" }>): Provider {
		let hex: Promise<Map<number, string>>;
		return async (cp) => {
			hex ??= this.loadHex(def.hex_file);
			const value = (await hex).get(cp);
			if (value === undefined) return undefined;
			const glyph = this.decodeHexGlyph(value, cp, def.size_overrides);
			glyph.vanilla = identifier(def.hex_file) === "minecraft:font/unifont.zip";
			return glyph;
		};
	}

	private async loadHex(file: string): Promise<Map<number, string>> {
		const glyphs = new Map<number, string>();
		try {
			const blob = await this.assets.getResourceBlob(assetPath(file));
			if (!blob || this.disposed) return glyphs;
			const zip = await JSZip.loadAsync(await blob.arrayBuffer());
			for (const entry of Object.values(zip.files)) {
				if (entry.dir || !entry.name.endsWith(".hex")) continue;
				const contents = await entry.async("string");
				for (const [, cp, bits] of contents.matchAll(
					/^([0-9a-f]{4,6}):([0-9a-f]{32}|[0-9a-f]{64}|[0-9a-f]{96}|[0-9a-f]{128})\r?$/gim
				)) {
					const codePoint = Number.parseInt(cp, 16);
					if (codePoint <= 0x10ffff) glyphs.set(codePoint, bits);
				}
			}
		} catch {
			// One unreadable provider must not block the rest of the font stack.
		}
		return glyphs;
	}

	private decodeHexGlyph(value: string, cp: number, overrides: HexOverride[] = []): BitmapGlyph {
		const digitsPerRow = value.length / 16;
		const columns = digitsPerRow * 4;
		const rows = Array.from({ length: 16 }, (_, y) =>
			Number.parseInt(value.slice(y * digitsPerRow, (y + 1) * digitsPerRow), 16)
		);
		const occupied = rows.reduce((bits, row) => bits | row, 0);
		const override = Array.isArray(overrides)
			? overrides.find(
					(o) =>
						o &&
						typeof o.from === "string" &&
						typeof o.to === "string" &&
						cp >= o.from.codePointAt(0)! &&
						cp <= o.to.codePointAt(0)! &&
						Number.isInteger(o.left) &&
						Number.isInteger(o.right) &&
						o.right >= o.left &&
						o.left >= -32 &&
						o.right < 64
				)
			: undefined;
		const left = override?.left ?? (occupied ? Math.clz32(occupied) - (32 - columns) : 0);
		const right =
			override?.right ??
			(occupied ? columns - 1 - (31 - Math.clz32(occupied & -occupied)) : columns - 1);
		const width = right - left + 1;
		const data = new Uint8ClampedArray(width * 16 * 4);
		for (let y = 0; y < 16; y++) {
			for (let column = Math.max(left, 0); column <= Math.min(right, columns - 1); column++) {
				if ((rows[y] >>> (columns - column - 1)) & 1) {
					const index = (y * width + column - left) * 4;
					data.fill(255, index, index + 4);
				}
			}
		}
		return {
			kind: "bitmap",
			image: { data, width },
			x: 0,
			y: 0,
			width,
			height: 16,
			scale: 0.5,
			ascent: 7,
			advance: width / 2 + 1,
		};
	}

	private legacyProvider(def: Extract<Definition, { type: "legacy_unicode" }>): Provider {
		let sizes: Promise<Uint8Array | undefined>;
		return async (cp) => {
			if (cp > 0xffff) return undefined;
			sizes ??= this.assets
				.getResourceBlob(assetPath(def.sizes))
				.then(async (blob) => (blob ? new Uint8Array(await blob.arrayBuffer()) : undefined))
				.catch(() => undefined);
			const size = (await sizes)?.[cp];
			if (!size) return undefined;
			const start = size >> 4;
			const end = (size & 15) + 1;
			if (end <= start) return undefined;
			const page = (cp >> 8).toString(16).padStart(2, "0");
			const image = await this.getTexture(def.template.replace("%s", page));
			if (!image || image.width !== 256 || image.height !== 256) return undefined;
			return {
				kind: "bitmap",
				image,
				x: (cp & 15) * 16 + start,
				y: ((cp >> 4) & 15) * 16,
				width: end - start,
				height: 16,
				scale: 0.5,
				ascent: 7,
				advance: (end - start) / 2 + 1,
			};
		};
	}

	private outlineProvider(def: Extract<Definition, { type: "ttf" }>): Provider {
		const skip = new Set(
			typeof def.skip === "string"
				? [...def.skip]
				: Array.isArray(def.skip)
					? [...def.skip.join("")]
					: []
		);
		const size =
			typeof def.size === "number" && def.size > 0 && Number.isFinite(def.size) ? def.size : 11;
		const shiftX = Number.isFinite(def.shift?.[0]) ? def.shift![0] : 0;
		const shiftY = Number.isFinite(def.shift?.[1]) ? def.shift![1] : 0;
		return async (cp) => {
			if (skip.has(String.fromCodePoint(cp))) return undefined;
			const id = identifier(def.file);
			let outline = this.outlines.get(id);
			if (!outline) {
				outline = this.loadOutline(id);
				this.outlines.set(id, outline);
			}
			const loaded = await outline;
			return loaded?.covers(cp)
				? { kind: "outline", family: loaded.family, size, shiftX, shiftY }
				: undefined;
		};
	}

	private async loadOutline(
		id: string
	): Promise<{ family: string; covers: (codePoint: number) => boolean } | undefined> {
		if (typeof FontFace === "undefined" || typeof document === "undefined" || !document.fonts)
			return undefined;
		try {
			const blob = await this.assets.getResourceBlob(assetPath(id, "font"));
			if (!blob || this.disposed) return undefined;
			const bytes = await blob.arrayBuffer();
			const covers = readFontCoverage(bytes);
			const family = `cubane-sign-${++fontFaceId}`;
			const face = await new FontFace(family, bytes).load();
			if (this.disposed) return undefined;
			document.fonts.add(face);
			this.faces.add(face);
			return { family, covers };
		} catch {
			return undefined;
		}
	}
}

const LEGACY_UNICODE = {
	type: "legacy_unicode",
	sizes: "minecraft:font/glyph_sizes.bin",
	template: "minecraft:font/unicode_page_%s.png",
} as const;
