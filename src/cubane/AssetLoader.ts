import * as THREE from "three";
import JSZip from "jszip";
import { AnimatedTextureManager } from "./AnimatedTextureManager";
import { TintManager } from "./TintManager";
import { BlockModel, BlockStateDefinition } from "./types";
import { AtlasBuilder, extrudeTileGutters } from "./AtlasBuilder";
import { ATLAS_ALIGN, ATLAS_PADDING, useCappedAtlasSampling } from "./AtlasSampling";
import type { RemotePackAssets } from "./RemotePackAssets";
import { ResourcePackManager } from "./ResourcePackManager";
import { createFluidFrameTexture, tintWaterPixels, WATER_OPACITY } from "../meshing/WaterTextures";
import type { FluidTextures } from "../meshing/WaterMesher";
import { analyzeRGBA, type TextureAlphaInfo } from "./TextureAlpha";

const FLUID_TEXTURES = [
	["water", "water_still"],
	["waterFlow", "water_flow"],
	["lava", "lava_still"],
	["lavaFlow", "lava_flow"],
	["waterOverlay", "water_overlay"],
] as const;

const emptyFluidTextures = (): FluidTextures =>
	Object.fromEntries(FLUID_TEXTURES.map(([key]) => [key, null]));

/** Map category/namespace:path to the matching ZIP asset, without aliasing vanilla. */
function resourceZipPath(path: string): string {
	const match = /^([^/]+)\/([a-z0-9_.-]+):(.+)$/.exec(path);
	if (match) return `assets/${match[2]}/${match[1]}/${match[3]}`;
	const namespaced = /^([a-z0-9_.-]+):(.+)$/.exec(path);
	return namespaced ? `assets/${namespaced[1]}/${namespaced[2]}` : `assets/minecraft/${path}`;
}

export class AssetLoader {
	private resourcePacks: Map<string, JSZip> = new Map();
	private resourcePackOrder: string[] = [];
	private animatedTextureManager: AnimatedTextureManager;
	private tintManager: TintManager;

	// ResourcePackManager integration
	private packManager: ResourcePackManager | null = null;
	private usePackManager: boolean = false;

	// Caches
	private stringCache: Map<string, string> = new Map();
	private blockStateCache: Map<string, BlockStateDefinition> = new Map();
	private modelCache: Map<string, BlockModel> = new Map();
	private textureCache: Map<string, THREE.Texture> = new Map();
	private materialCache: Map<string, THREE.Material> = new Map();
	private textureOpacityCache = new WeakMap<THREE.Texture, Map<string, TextureAlphaInfo>>();
	private resourceGeneration = 0;
	private disposed = false;
	private atlasBuildLoad: { generation: number; promise: Promise<THREE.Texture> } | null = null;
	private fluidFramesLoad: {
		promise: Promise<void>;
		textures: FluidTextures;
	} | null = null;
	private readonly noFluidTextures = emptyFluidTextures();

	// Texture loader
	private textureLoader = new THREE.TextureLoader();
	private textureAtlas: THREE.Texture | null = null;
	private textureUVMap: Map<string, { u: number; v: number; width: number; height: number }> =
		new Map();

	// Cache management
	// Bump when ANY code change alters atlas OUTPUT (tints, UV conventions,
	// layout rules, liquid frame harvests) — the pack hash alone can't see code
	// generations, so stale atlases served across upgrades (the "yellow water"
	// class of bug: new code sampling an old-layout cache)
	private static readonly ATLAS_FORMAT_VERSION = 6;
	private resourcePackHash: string = "";
	private cacheEnabled: boolean = true;

	constructor(enableCache: boolean = true) {
		this.animatedTextureManager = new AnimatedTextureManager(this);
		this.tintManager = new TintManager();
		this.cacheEnabled = enableCache;
	}

	/**
	 * Connect to a ResourcePackManager for managed pack loading
	 */
	public setPackManager(manager: ResourcePackManager): void {
		this.invalidatePackAssets();
		this.packManager = manager;
		this.usePackManager = true;

		// Set up rebuild callback - when packs change, rebuild atlas
		manager.setAtlasRebuildCallback(async () => {
			await this.rebuildFromPackManager();
		});
	}

	/** Vanilla files kept out of the pack zip, fetched when first asked for. */
	private remoteAssets: RemotePackAssets | null = null;

	/**
	 * Serve files missing from every loaded pack from a split pack's on-demand folder
	 * (see scripts/split-pack.mjs). They rank below all packs, as the vanilla base does.
	 */
	public setRemoteAssets(assets: RemotePackAssets | null): void {
		this.remoteAssets = assets;
		this.stringCache.clear();
	}

	/** Identifies the enabled pack stack; empty until packs are hashed. */
	public getResourcePackHash(): string {
		return this.resourcePackHash;
	}

	/**
	 * Rebuild atlas from ResourcePackManager's packs
	 */
	private async rebuildFromPackManager(): Promise<void> {
		if (this.disposed || !this.packManager) return;
		this.invalidatePackAssets();

		// Recalculate hash from enabled packs for cache key
		const generation = this.resourceGeneration;
		const enabledPacks = this.packManager.getEnabledPacks();
		const packHashes = enabledPacks.map((p) => p.hash);
		const hash = await this.hashString(packHashes.join(":"));
		if (generation !== this.resourceGeneration) return;
		this.resourcePackHash = hash;

		await this.buildTextureAtlas();
	}

	/** Release all assets derived from the previous pack stack. */
	private invalidatePackAssets(): void {
		this.resourceGeneration++;
		this.atlasBuildLoad = null;
		this.resourcePackHash = "";
		this.invalidateFluidFrames();

		// Clear caches that depend on pack content
		this.stringCache.clear();
		this.blockStateCache.clear();
		this.modelCache.clear();

		const textures = new Set([
			...this.textureCache.values(),
			...this.animatedTextureManager.clear(),
		]);
		textures.forEach((t) => t.dispose());
		this.textureCache.clear();

		this.materialCache.forEach((m) => m.dispose());
		this.materialCache.clear();

		// Force colormaps to reload from the newly-enabled packs.
		this.invalidateColormaps();

		if (this.textureAtlas) {
			this.textureAtlas.dispose();
			this.textureAtlas = null;
		}
		this.textureUVMap.clear();
	}

	/**
	 * Hash a string using SHA-256
	 */
	private async hashString(str: string): Promise<string> {
		const encoder = new TextEncoder();
		const data = encoder.encode(str);
		const hashBuffer = await crypto.subtle.digest("SHA-256", data);
		const hashArray = Array.from(new Uint8Array(hashBuffer));
		return hashArray.map((b) => b.toString(16).padStart(2, "0")).join("");
	}

	/**
	 * Get packs in priority order for iteration (highest priority first for overrides)
	 * Supports both ResourcePackManager and legacy direct loading
	 */
	private getOrderedPacks(): Array<{ id: string; zip: JSZip }> {
		// Try ResourcePackManager first if available and has packs
		if (this.usePackManager && this.packManager) {
			const packs = this.packManager.getEnabledPacksInOrder();
			if (packs.length > 0) {
				// Pack manager returns lowest-to-highest priority, reverse for iteration
				return [...packs].reverse();
			}
			// Fall through to legacy if pack manager has no packs
		}

		// Legacy: use internal resourcePacks Map
		return this.resourcePackOrder
			.map((id) => ({ id, zip: this.resourcePacks.get(id)! }))
			.filter((p) => p.zip);
	}

	/**
	 * Calculate hash of resource pack for cache invalidation
	 */
	private async calculateResourcePackHash(arrayBuffer: ArrayBuffer): Promise<string> {
		// Use SubtleCrypto to create a hash of the resource pack
		const hashBuffer = await crypto.subtle.digest("SHA-256", arrayBuffer);
		const hashArray = Array.from(new Uint8Array(hashBuffer));
		return hashArray.map((b) => b.toString(16).padStart(2, "0")).join("");
	}

	/**
	 * Load a resource pack from a blob
	 */
	public async loadResourcePack(blob: Blob): Promise<void> {
		if (this.disposed) throw new Error("AssetLoader disposed");
		if (this.usePackManager && this.packManager) {
			await this.packManager.loadPackFromBlob(blob);
			return;
		}
		try {
			console.log("🔍 Loading resource pack from blob...");

			// Ensure fully loaded and safe Blob
			const arrayBuffer = await blob.arrayBuffer();
			console.log("📦 Blob size:", arrayBuffer.byteLength, "type:", blob.type);

			// Optional: Verify ZIP signature at start
			const header = new Uint8Array(arrayBuffer.slice(0, 4));
			if (header[0] !== 0x50 || header[1] !== 0x4b || header[2] !== 0x03 || header[3] !== 0x04) {
				throw new Error("❌ Invalid ZIP: missing PK\x03\x04 header");
			}

			// Optional: Verify EOCD record at the end
			const eocdOffset = this.findEOCD(arrayBuffer);
			if (eocdOffset === -1) {
				throw new Error("❌ ZIP missing End of Central Directory (EOCD)");
			}
			console.log("📍 EOCD found at byte offset:", eocdOffset);

			// Pass raw buffer to JSZip directly
			const zip = await JSZip.loadAsync(arrayBuffer);
			console.log("✅ ZIP loaded, entries:", Object.keys(zip.files).length);

			// Filter and log structure
			const assetFiles = Object.keys(zip.files).filter(
				(path) => /^assets\/[^/]+\//.test(path) && !zip.files[path].dir
			);
			const blockstates = assetFiles.filter((p) => p.includes("blockstates/"));
			const models = assetFiles.filter((p) => p.includes("models/"));
			const textures = assetFiles.filter((p) => p.includes("textures/"));

			console.log("📁 blockstates:", blockstates.length);
			console.log("📁 models:", models.length);
			console.log("📁 textures:", textures.length);

			// Register pack
			// Include the fallback stack in the key; the same override can produce
			// different atlases over different base packs. Failed loads leave it intact.
			const hash = this.cacheEnabled
				? await this.hashString(
						`${this.resourcePackHash}:${await this.calculateResourcePackHash(arrayBuffer)}`
					)
				: "";
			if (this.disposed) throw new Error("AssetLoader disposed");
			const packId = `pack_${this.resourceGeneration}`;
			this.resourcePacks.set(packId, zip);
			this.resourcePackOrder.unshift(packId);
			this.invalidatePackAssets();
			this.resourcePackHash = hash;
		} catch (error) {
			console.error("❌ Failed to load resource pack:", error);
			throw error;
		}
	}

	// Detect EOCD location for ZIP validity
	private findEOCD(buffer: ArrayBuffer): number {
		const view = new Uint8Array(buffer);
		for (let i = buffer.byteLength - 22; i >= 0; i--) {
			if (
				view[i] === 0x50 && // P
				view[i + 1] === 0x4b && // K
				view[i + 2] === 0x05 &&
				view[i + 3] === 0x06
			) {
				return i;
			}
		}
		return -1;
	}

	/**
	 * Get a string resource (JSON files, etc.)
	 */
	public async getResourceString(
		path: string,
		silent: boolean = true
	): Promise<string | undefined> {
		const generation = this.resourceGeneration;
		// Check cache first
		const cacheKey = `string:${path}`;
		if (this.stringCache.has(cacheKey)) {
			return this.stringCache.get(cacheKey);
		}

		// Try each resource pack in order of priority (highest first)
		for (const { id: packId, zip } of this.getOrderedPacks()) {
			const file = zip.file(resourceZipPath(path));
			if (file) {
				try {
					const content = await file.async("string");
					if (generation !== this.resourceGeneration) return this.getResourceString(path, silent);
					this.stringCache.set(cacheKey, content);
					return content;
				} catch (error) {
					if (!silent) {
						console.error(`Error reading ${path} from pack ${packId}:`, error);
					}
				}
			}
		}

		const remote = this.remoteAssets;
		if (remote?.has(resourceZipPath(path))) {
			try {
				const content = await remote.text(resourceZipPath(path));
				if (generation !== this.resourceGeneration) return this.getResourceString(path, silent);
				if (content !== undefined) {
					this.stringCache.set(cacheKey, content);
					return content;
				}
			} catch (error) {
				if (!silent) console.error(`Error fetching ${path}:`, error);
			}
		}

		if (!silent) {
			console.warn(`Resource not found: ${path}`);
		}
		return undefined;
	}

	/** Read every definition at a path, from highest to lowest pack priority. */
	public async getResourceStrings(path: string): Promise<string[]> {
		const generation = this.resourceGeneration;
		const filename = resourceZipPath(path);
		const files = this.getOrderedPacks().flatMap(({ zip }) => {
			const file = zip.file(filename);
			return file ? [file] : [];
		});
		const reads = await Promise.allSettled([
			...files.map((file) => file.async("string")),
			...(this.remoteAssets?.has(filename)
				? [this.remoteAssets.text(filename).then((text) => text ?? Promise.reject())]
				: []),
		]);
		if (generation !== this.resourceGeneration && !this.disposed) {
			return this.getResourceStrings(path);
		}
		return reads.flatMap((read) => (read.status === "fulfilled" ? [read.value] : []));
	}

	/**
	 * Get a binary resource (textures, etc.)
	 */
	public async getResourceBlob(path: string): Promise<Blob | undefined> {
		// Try each resource pack in order of priority (highest first)
		for (const { id: packId, zip } of this.getOrderedPacks()) {
			const file = zip.file(resourceZipPath(path));
			if (file) {
				try {
					return await file.async("blob");
				} catch (error) {
					console.warn(`Error reading ${path} from pack ${packId}:`, error);
				}
			}
		}

		const zipPath = resourceZipPath(path);
		if (this.remoteAssets?.has(zipPath)) {
			try {
				return await this.remoteAssets.blob(zipPath);
			} catch (error) {
				console.warn(`Error fetching ${path}:`, error);
			}
		}

		// Silent fail - many textures won't exist in smaller packs
		return undefined;
	}

	/**
	 * Get a block state definition
	 */
	public async getBlockState(blockId: string): Promise<BlockStateDefinition> {
		const generation = this.resourceGeneration;
		// Remove minecraft: prefix if present
		blockId = blockId.replace("minecraft:", "");

		// Check cache first
		const cacheKey = `blockstate:${blockId}`;
		if (this.blockStateCache.has(cacheKey)) {
			return this.blockStateCache.get(cacheKey)!;
		}

		// Load from resource pack
		let jsonString = await this.getResourceString(`blockstates/${blockId}.json`);
		// The iron chain was renamed; prefer the pack's exact state, then its
		// equivalent from the other naming era. Models/textures keep their pack paths.
		if (!jsonString && (blockId === "iron_chain" || blockId === "chain")) {
			const alias = blockId === "iron_chain" ? "chain" : "iron_chain";
			jsonString = await this.getResourceString(`blockstates/${alias}.json`);
		}
		if (generation !== this.resourceGeneration) return this.getBlockState(blockId);
		if (!jsonString) {
			console.warn(`Block state definition for ${blockId} not found.`);
			return {} as BlockStateDefinition;
		}

		try {
			const blockStateDefinition = JSON.parse(jsonString) as BlockStateDefinition;
			this.blockStateCache.set(cacheKey, blockStateDefinition);
			return blockStateDefinition;
		} catch (error) {
			console.error(`Error parsing blockstate for ${blockId}:`, error);
			return {} as BlockStateDefinition;
		}
	}

	public async getModel(modelPath: string): Promise<BlockModel> {
		const generation = this.resourceGeneration;
		// Remove minecraft: prefix if present
		modelPath = modelPath.replace("minecraft:", "");

		// Check cache first
		const cacheKey = `model:${modelPath}`;
		if (this.modelCache.has(cacheKey)) {
			return this.modelCache.get(cacheKey)!;
		}

		// Special handling for liquid models with level information
		if (/^block\/(water|lava)(?:_level_\d+)?$/.test(modelPath)) {
			const isWater = modelPath.startsWith("block/water");

			// Extract level from model path if present
			let level = 0;
			const levelMatch = modelPath.match(/_level_(\d+)/);
			if (levelMatch) {
				level = parseInt(levelMatch[1], 10);
			}

			// Calculate liquid height based on level
			// In Minecraft:
			// Level 0 = full/source block
			// Level 1-7 = progressively lower flowing blocks
			const liquidHeight = level === 0 ? 16 : 16 - level * 2;

			// Special case: water source blocks are 14px high, not 16px
			const actualHeight = isWater && level === 0 ? 14 : liquidHeight;

			// Create an enhanced liquid model
			const liquidModel: BlockModel = {
				textures: {
					particle: isWater ? "block/water_still" : "block/lava_still",
					all: isWater ? "block/water_still" : "block/lava_still",
					top: isWater ? "block/water_still" : "block/lava_still",
					bottom: isWater ? "block/water_still" : "block/lava_still",
					north: isWater ? "block/water_flow" : "block/lava_flow",
					south: isWater ? "block/water_flow" : "block/lava_flow",
					east: isWater ? "block/water_flow" : "block/lava_flow",
					west: isWater ? "block/water_flow" : "block/lava_flow",
				},
				elements: [
					{
						from: [0, 0, 0],
						to: [16, actualHeight, 16], // Dynamic height based on level
						faces: {
							down: { texture: "#bottom", cullface: "down" },
							up: { texture: "#top", cullface: "up" },
							north: { texture: "#north", cullface: "north" },
							south: { texture: "#south", cullface: "south" },
							west: { texture: "#west", cullface: "west" },
							east: { texture: "#east", cullface: "east" },
						},
					},
				],
			};

			// Try to load the original model file if it exists and merge with our enhanced one
			try {
				// First try the exact path
				let jsonString = await this.getResourceString(`models/${modelPath}.json`);

				// If not found and this is a level-specific model, try the base model
				if (!jsonString && levelMatch) {
					const baseModelPath = isWater ? "block/water" : "block/lava";
					jsonString = await this.getResourceString(`models/${baseModelPath}.json`);
				}

				if (jsonString) {
					const originalModel = JSON.parse(jsonString) as BlockModel;

					// Merge textures, keeping our specific ones if not overridden
					if (originalModel.textures) {
						Object.assign(liquidModel.textures || {}, originalModel.textures);
					}

					// If original model has elements but we're dealing with a level-specific variant,
					// don't use them since we need our custom height
					if (originalModel.elements && !levelMatch) {
						liquidModel.elements = originalModel.elements;
					}
				}
			} catch (error) {
				console.warn(`Error loading original liquid model: ${error}`);
			}

			// Cache and return the enhanced model
			if (generation !== this.resourceGeneration) return this.getModel(modelPath);
			this.modelCache.set(cacheKey, liquidModel);
			return liquidModel;
		}

		// For non-liquid models, load from resource pack
		const jsonString = await this.getResourceString(`models/${modelPath}.json`);
		if (generation !== this.resourceGeneration) return this.getModel(modelPath);
		if (!jsonString) {
			console.warn(`Model definition for ${modelPath} not found.`);
			return {} as BlockModel;
		}

		try {
			// Parse the model
			const model = JSON.parse(jsonString) as BlockModel;

			// If the model has a parent, we need to merge with it
			if (model.parent) {
				const mergedModel = await this.loadAndMergeModel(model);
				if (generation !== this.resourceGeneration) return this.getModel(modelPath);
				this.modelCache.set(cacheKey, mergedModel);
				return mergedModel;
			}

			this.modelCache.set(cacheKey, model);
			return model;
		} catch (error) {
			console.error(`Error parsing model for ${modelPath}:`, error);
			return {} as BlockModel;
		}
	}

	private async loadAndMergeModel(model: BlockModel): Promise<BlockModel> {
		if (!model.parent) return model;

		let currentModel = { ...model };
		let parentPath = model.parent;
		let depth = 0;
		const MAX_DEPTH = 5; // Prevent infinite loops

		while (parentPath && depth < MAX_DEPTH) {
			// Fix: Remove "minecraft:" prefix if present in parent path
			parentPath = parentPath.replace("minecraft:", "");

			// Now try to load the model with the correct path
			const parentModelString = await this.getResourceString(`models/${parentPath}.json`);
			if (!parentModelString) {
				console.warn(`Parent model ${parentPath} not found`);
				break;
			}

			try {
				const parentModel = JSON.parse(parentModelString) as BlockModel;

				// Merge parent and child
				currentModel = {
					...parentModel,
					...currentModel,
					textures: {
						...parentModel.textures,
						...currentModel.textures,
					},
					// Use child elements if available, otherwise parent elements
					elements: currentModel.elements || parentModel.elements,
				};

				// Get next parent or end the loop
				parentPath = parentModel.parent || "";
				depth++;
			} catch (error) {
				console.error(`Error parsing parent model ${parentPath}:`, error);
				break;
			}
		}

		// Remove parent reference from final model
		delete currentModel.parent;

		return currentModel;
	}

	/**
	 * Resolve a texture reference in a model
	 */
	public resolveTexture(
		textureRef: string | { sprite?: string } | unknown,
		model: BlockModel
	): string {
		// modern model JSONs: texture values may be objects — {"sprite": "..."} —
		// or non-strings entirely (shade_direction_override numerics). Normalize
		// the sprite form, fall back to missing for anything else.
		if (typeof textureRef === "object" && textureRef !== null && "sprite" in (textureRef as any))
			textureRef = (textureRef as any).sprite;
		if (typeof textureRef !== "string" || textureRef === "#missing") {
			return "block/missing_texture";
		}

		// If not a reference, return as is (but handle namespace)
		if (!textureRef.startsWith("#")) {
			// Remove minecraft: prefix if present
			return textureRef.replace("minecraft:", "");
		}

		// Handle reference resolution with depth limit
		const MAX_DEPTH = 5;
		let depth = 0;
		let ref = textureRef;

		while (ref.startsWith("#") && depth < MAX_DEPTH) {
			if (!model.textures) {
				console.warn(`Model has no textures defined for reference ${ref}.`);
				return "block/missing_texture";
			}

			const key = ref.substring(1);
			// unwrap {sprite} objects BOTH at entry and after #ref dereference —
			// a face ref like #line can land on {"sprite": "...", "force_translucent": true}
			const nextRaw: unknown = model.textures?.[key];
			const next: unknown =
				typeof nextRaw === "object" && nextRaw !== null ? (nextRaw as any).sprite : nextRaw;
			if (typeof next === "string" && next.length > 0) ref = next;
			else {
				console.warn(`Model texture ref ${ref} resolves to a non-string; using missing texture.`);
				return "block/missing_texture";
			}
			depth++;
		}

		if (depth >= MAX_DEPTH || ref.startsWith("#")) {
			console.warn(`Texture reference exceeded maximum depth: ${textureRef}`);
			return "block/missing_texture";
		}

		// Remove minecraft: prefix if present in the final resolved texture
		return ref.replace("minecraft:", "");
	}

	/** Advance animated textures; returns true if any frame flipped (needs redraw). */
	public updateAnimations(): boolean {
		return this.animatedTextureManager.update();
	}

	public async getTexture(texturePath: string): Promise<THREE.Texture> {
		if (this.disposed) throw new Error("AssetLoader disposed");
		const generation = this.resourceGeneration;
		// Handle missing texture path
		if (
			!texturePath ||
			texturePath === "missing_texture" ||
			texturePath === "block/missing_texture"
		) {
			console.warn("Missing texture path requested");
			return this.createMissingTexture();
		}

		// Check cache first
		const cacheKey = `texture:${texturePath}`;
		if (this.textureCache.has(cacheKey)) {
			return this.textureCache.get(cacheKey)!;
		}

		// Check for animation
		const isAnimated = await this.animatedTextureManager.isAnimated(`textures/${texturePath}`);
		if (generation !== this.resourceGeneration) return this.getTexture(texturePath);

		if (isAnimated) {
			const animatedTexture = await this.animatedTextureManager.createAnimatedTexture(texturePath);
			if (generation !== this.resourceGeneration) return this.getTexture(texturePath);
			if (animatedTexture) {
				console.log(`Successfully created animated texture for ${texturePath}`);
				this.textureCache.set(cacheKey, animatedTexture);
				return animatedTexture;
			} else {
				console.warn(
					`Failed to create animated texture for ${texturePath}, falling back to static`
				);
			}
		}

		// If path doesn't end with .png, add it
		const fullPath = texturePath.endsWith(".png") ? texturePath : `${texturePath}.png`;

		// Load texture blob from resource pack
		const blob = await this.getResourceBlob(`textures/${fullPath}`);
		if (generation !== this.resourceGeneration) return this.getTexture(texturePath);
		if (!blob) {
			if (texturePath === "particle/bubble") return this.fallbackBubbleTexture();
			console.warn(`Texture blob not found for ${texturePath}`);

			// Special fallback for minecraft textures that might have different locations
			if (texturePath.startsWith("block/")) {
				// Try without the "block/" prefix
				const altPath = texturePath.replace("block/", "");
				const altBlob = await this.getResourceBlob(`textures/${altPath}.png`);
				if (generation !== this.resourceGeneration) return this.getTexture(texturePath);
				if (altBlob) {
					// Continue with this blob
					return this.createTextureFromBlob(altBlob, cacheKey, texturePath);
				}
			}

			console.error(`Texture ${texturePath} not found, using missing texture`);
			return this.createMissingTexture();
		}

		return this.createTextureFromBlob(blob, cacheKey, texturePath);
	}

	// Helper for creating a texture from a blob
	private async createTextureFromBlob(
		blob: Blob,
		cacheKey: string,
		texturePath: string = ""
	): Promise<THREE.Texture> {
		const generation = this.resourceGeneration;
		// Convert blob to data URL
		const url = URL.createObjectURL(blob);

		// Create texture
		try {
			const texture = await new Promise<THREE.Texture>((resolve, reject) => {
				this.textureLoader.load(
					url,
					(texture) => {
						// Configure texture
						texture.minFilter = THREE.NearestFilter;
						texture.magFilter = THREE.NearestFilter;
						texture.wrapS = THREE.RepeatWrapping;
						texture.wrapT = THREE.RepeatWrapping;

						URL.revokeObjectURL(url); // Clean up
						resolve(texture);
					},
					undefined,
					(error) => {
						URL.revokeObjectURL(url); // Clean up
						reject(error);
					}
				);
			});

			if (generation !== this.resourceGeneration) {
				texture.dispose();
				return this.getTexture(texturePath);
			}
			this.textureCache.set(cacheKey, texture);

			return texture;
		} catch (error) {
			if (generation !== this.resourceGeneration) return this.getTexture(texturePath);
			console.error(`Failed to load texture ${texturePath}:`, error);
			if (texturePath === "particle/bubble") return this.fallbackBubbleTexture();
			return this.createMissingTexture();
		}
	}

	/** Older split packs and partial packs may lack particles. Keep the center and corners clear. */
	private fallbackBubbleTexture(): THREE.Texture {
		// Separate cache key so a later successful pack fetch still takes precedence.
		const key = "fallback:particle/bubble";
		const cached = this.textureCache.get(key);
		if (cached) return cached;

		const data = new Uint8Array(8 * 8 * 4);
		for (let y = 0; y < 8; y++) {
			for (let x = 0; x < 8; x++) {
				const r2 = (x - 3.5) ** 2 + (y - 3.5) ** 2;
				if (r2 >= 9 && r2 <= 16) data.set([150, 215, 255, 210], (y * 8 + x) * 4);
				else if (x === 2 && y === 5) data.set([255, 255, 255, 255], (y * 8 + x) * 4);
			}
		}
		const texture = new THREE.DataTexture(data, 8, 8);
		texture.needsUpdate = true;
		this.textureCache.set(key, texture);
		return texture;
	}

	public getTint(
		blockId: string,
		properties: Record<string, string>,
		biome: string = "plains",
		position?: THREE.Vector3
	): THREE.Color {
		return this.tintManager.getTint(blockId, properties, biome, position);
	}

	/** True when any animated texture is registered (drives continuous rendering). */
	public hasAnimatedTextures(): boolean {
		return this.animatedTextureManager.hasActiveTextures();
	}

	private colormapLoad: Promise<void> | null = null;
	private colormapGeneration = 0;

	private invalidateColormaps(): void {
		this.colormapGeneration++;
		this.colormapLoad = null;
	}

	/**
	 * Load Minecraft's grass/foliage colormaps from the active resource pack and
	 * hand them to the TintManager so biome tints come from real colormap pixels.
	 * If the pack ships no colormaps the TintManager falls back to sane defaults.
	 * Guarded so it only decodes once per atlas (re)build.
	 */
	public loadColormaps(): Promise<void> {
		if (this.colormapLoad) return this.colormapLoad;
		const generation = this.colormapGeneration;
		const load = Promise.all([
			this.loadColormapImageData("colormap/grass"),
			this.loadColormapImageData("colormap/foliage"),
			this.loadColormapImageData("colormap/dry_foliage"),
		])
			.then(([grass, foliage, dryFoliage]) => {
				if (generation === this.colormapGeneration)
					this.tintManager.setColormaps(grass, foliage, dryFoliage);
			})
			.catch((error) => {
				if (this.colormapLoad === load) this.colormapLoad = null;
				throw error;
			});
		this.colormapLoad = load;
		return load;
	}

	private async loadColormapImageData(texturePath: string): Promise<ImageData | null> {
		return this.getTexturePixels(texturePath);
	}

	/**
	 * Decode a resource-pack texture to raw RGBA pixels (top-left origin).
	 * Used by the sign renderer to read the sign-board and font textures so it can
	 * composite glyphs into an upscaled copy. `texturePath` is relative to
	 * `textures/` and without the `.png` extension (e.g. "entity/signs/oak",
	 * "font/ascii").
	 */
	public async getTexturePixels(texturePath: string): Promise<ImageData | null> {
		const blob = await this.getResourceBlob(`textures/${texturePath}.png`);
		if (!blob) return null;
		try {
			const bitmap = await createImageBitmap(blob);
			const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
			const ctx = canvas.getContext("2d");
			if (!ctx) return null;
			ctx.drawImage(bitmap, 0, 0);
			return ctx.getImageData(0, 0, bitmap.width, bitmap.height);
		} catch (error) {
			console.warn(`Failed to decode texture ${texturePath}:`, error);
			return null;
		}
	}

	/**
	 * Analyze PNG texture transparency by examining alpha channel data
	 */
	public analyzeTextureTransparency(texture: THREE.Texture): {
		hasTransparency: boolean;
		transparencyType: "opaque" | "cutout" | "blend";
		averageAlpha: number;
		visibleAlpha: number; // Average alpha of only visible pixels
		opaquePixelCount: number;
		transparentPixelCount: number;
		semiTransparentPixelCount: number;
	} {
		const canvas = document.createElement("canvas");
		const ctx = canvas.getContext("2d");

		if (!ctx || !texture.image) {
			return {
				hasTransparency: false,
				transparencyType: "opaque",
				averageAlpha: 1.0,
				visibleAlpha: 1.0,
				opaquePixelCount: 0,
				transparentPixelCount: 0,
				semiTransparentPixelCount: 0,
			};
		}

		const image = texture.image as HTMLImageElement;
		canvas.width = image.width;
		canvas.height = image.height;
		ctx.drawImage(image, 0, 0);

		try {
			const imageData = ctx.getImageData(0, 0, canvas.width, canvas.height);
			const data = imageData.data;

			let totalAlpha = 0;
			let visibleAlphaSum = 0;
			let transparentPixels = 0;
			let opaquePixels = 0;
			let semiTransparentPixels = 0;
			let visiblePixels = 0;
			let totalPixels = 0;

			// Analyze alpha values with better thresholds
			for (let i = 3; i < data.length; i += 4) {
				// Every 4th value is alpha
				const alpha = data[i] / 255;
				totalAlpha += alpha;
				totalPixels++;

				if (alpha < 0.01) {
					// Nearly fully transparent
					transparentPixels++;
				} else if (alpha > 0.99) {
					// Nearly fully opaque
					opaquePixels++;
					visibleAlphaSum += alpha;
					visiblePixels++;
				} else {
					// Semi-transparent
					semiTransparentPixels++;
					visibleAlphaSum += alpha;
					visiblePixels++;
				}
			}

			const averageAlpha = totalAlpha / totalPixels;
			const visibleAlpha = visiblePixels > 0 ? visibleAlphaSum / visiblePixels : 1.0;
			const hasTransparency = transparentPixels > 0 || semiTransparentPixels > 0;

			if (!hasTransparency) {
				console.log(`Opaque texture detected`);
				return {
					hasTransparency: false,
					transparencyType: "opaque",
					averageAlpha: 1.0,
					visibleAlpha: 1.0,
					opaquePixelCount: opaquePixels,
					transparentPixelCount: transparentPixels,
					semiTransparentPixelCount: semiTransparentPixels,
				};
			}

			// Better logic for determining transparency type
			const semiTransparentRatio = semiTransparentPixels / totalPixels;
			const transparentRatio = transparentPixels / totalPixels;

			let transparencyType: "cutout" | "blend";

			// If most pixels are either fully transparent or fully opaque, it's cutout
			if (
				semiTransparentRatio < 0.1 &&
				(transparentRatio > 0.1 || opaquePixels > totalPixels * 0.5)
			) {
				transparencyType = "cutout";
			} else {
				transparencyType = "blend";
			}

			console.log(`Texture transparency analysis: ${transparencyType}`);
			console.log(`  - Total pixels: ${totalPixels}`);
			console.log(
				`  - Transparent: ${transparentPixels} (${(transparentRatio * 100).toFixed(1)}%)`
			);
			console.log(
				`  - Semi-transparent: ${semiTransparentPixels} (${(semiTransparentRatio * 100).toFixed(
					1
				)}%)`
			);
			console.log(
				`  - Opaque: ${opaquePixels} (${((opaquePixels / totalPixels) * 100).toFixed(1)}%)`
			);
			console.log(`  - Average alpha: ${averageAlpha.toFixed(3)}`);
			console.log(`  - Visible alpha: ${visibleAlpha.toFixed(3)}`);

			return {
				hasTransparency: true,
				transparencyType,
				averageAlpha,
				visibleAlpha,
				opaquePixelCount: opaquePixels,
				transparentPixelCount: transparentPixels,
				semiTransparentPixelCount: semiTransparentPixels,
			};
		} catch (error) {
			console.warn("Could not analyze texture transparency:", error);
			return {
				hasTransparency: false,
				transparencyType: "opaque",
				averageAlpha: 1.0,
				visibleAlpha: 1.0,
				opaquePixelCount: 0,
				transparentPixelCount: 0,
				semiTransparentPixelCount: 0,
			};
		}
	}

	public getSharedAtlasTexture(): THREE.Texture | null {
		return this.textureAtlas; // Return the single shared instance
	}

	public getResourceGeneration(): number {
		return this.resourceGeneration;
	}

	/** Check the original tile, not the shared atlas (which also contains glass and padding). */
	private textureAlpha(
		texture: THREE.Texture,
		rect: { u: number; v: number; width: number; height: number } | null
	): TextureAlphaInfo {
		// Interpolated animations upload one frame at a time, but the depth pass
		// must be based on the original alpha of every frame in the sprite.
		const sourceAlpha = texture.userData.sourceAlpha as TextureAlphaInfo["alpha"] | undefined;
		if (!rect && sourceAlpha)
			return { alpha: sourceAlpha, hasOpaquePixels: !!texture.userData.sourceHasOpaquePixels };
		const key = rect ? `${rect.u}:${rect.v}:${rect.width}:${rect.height}` : "whole";
		let cache = this.textureOpacityCache.get(texture);
		if (cache?.has(key)) return cache.get(key)!;
		const image = texture.image as (HTMLImageElement | HTMLCanvasElement | ImageBitmap) | undefined;
		const unknown: TextureAlphaInfo = { alpha: "blend", hasOpaquePixels: false };
		if (!image?.width || !image?.height) return unknown;

		try {
			let pixels: ArrayLike<number>;
			if (rect) {
				const ctx = (image as HTMLCanvasElement).getContext("2d", { willReadFrequently: true });
				if (!ctx) return unknown;
				pixels = ctx.getImageData(
					Math.round(rect.u * image.width),
					Math.round(rect.v * image.height),
					Math.round(rect.width * image.width),
					Math.round(rect.height * image.height)
				).data;
			} else if (
				texture instanceof THREE.DataTexture &&
				texture.format === THREE.RGBAFormat &&
				texture.type === THREE.UnsignedByteType
			) {
				pixels = texture.image.data as Uint8Array;
			} else {
				const canvas = document.createElement("canvas");
				canvas.width = image.width;
				canvas.height = image.height;
				const ctx = canvas.getContext("2d");
				if (!ctx) return unknown;
				ctx.drawImage(image, 0, 0);
				pixels = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
			}
			const alpha = analyzeRGBA(pixels);
			if (!cache) this.textureOpacityCache.set(texture, (cache = new Map()));
			cache.set(key, alpha);
			return alpha;
		} catch {
			// If pixels cannot be read, retain the previous conservative material defaults.
			return unknown;
		}
	}

	public async getMaterial(
		texturePath: string,
		options: {
			transparent?: boolean;
			lightEmission?: number;
			tint?: THREE.Color;
			isLiquid?: boolean;
			isWater?: boolean;
			isLava?: boolean;
			isFlowing?: boolean;
			faceDirection?: string;
			forceAnimation?: boolean;
			alphaTest?: number;
			opacity?: number;
			biome?: string;
			useAtlas?: boolean;
		} = {}
	): Promise<THREE.Material> {
		if (this.disposed) throw new Error("AssetLoader disposed");
		const generation = this.resourceGeneration;
		const useAtlas = options.useAtlas ?? true;

		// Create cache key
		const cacheKey = `material:${texturePath}:${useAtlas ? "atlas" : "individual"}:${JSON.stringify(
			{
				transparent: options.transparent,
				lightEmission: options.lightEmission,
				isLiquid: options.isLiquid,
				isWater: options.isWater,
				isLava: options.isLava,
				faceDirection: options.faceDirection,
				alphaTest: options.alphaTest,
				opacity: options.opacity,
				tint: options.tint?.getHexString(),
			}
		)}`;

		// Return cached material (shared instance)
		if (this.materialCache.has(cacheKey)) {
			return this.materialCache.get(cacheKey)!;
		}

		// Keep the supplied still/flow water texture; waterfall sides use water_flow.
		const finalTexturePath = texturePath;

		let texture: THREE.Texture;
		let atlasUVData: {
			u: number;
			v: number;
			width: number;
			height: number;
		} | null = null;
		let usingAtlas = false;

		// A moving frame can't modify the UV transform of the static shared atlas.
		// Keep one individual texture per animated sprite; CPU and GPU meshes can
		// then share the same frame transform and resource-pack animation timeline.
		const isAnimated =
			options.isLiquid ||
			options.forceAnimation ||
			(await this.animatedTextureManager.isAnimated(`textures/${finalTexturePath}`));

		if (isAnimated) {
			const animatedTexture =
				await this.animatedTextureManager.createAnimatedTexture(finalTexturePath);
			texture = animatedTexture || (await this.getTexture(finalTexturePath));
		} else if (useAtlas && this.textureAtlas) {
			// Use shared atlas texture
			texture = this.getSharedAtlasTexture()!;

			// Get UV coordinates for this texture within the atlas
			atlasUVData = this.getTextureUV(finalTexturePath);

			if (
				!atlasUVData &&
				(!finalTexturePath.includes(":") || finalTexturePath.startsWith("minecraft:"))
			) {
				// Try variations
				const variations = [
					finalTexturePath.replace("minecraft:", ""),
					`block/${finalTexturePath.replace("minecraft:", "").replace("block/", "")}`,
					texturePath.replace("minecraft:", ""),
					`block/${texturePath.replace("minecraft:", "").replace("block/", "")}`,
					finalTexturePath.split("/").pop()
						? `block/${finalTexturePath.split("/").pop()}`
						: finalTexturePath,
					texturePath.split("/").pop() ? `block/${texturePath.split("/").pop()}` : texturePath,
				];

				for (const variation of variations) {
					atlasUVData = this.getTextureUV(variation);
					if (atlasUVData) break;
				}
			}

			if (!atlasUVData) {
				texture = await this.getTexture(finalTexturePath);
				usingAtlas = false;
			} else {
				usingAtlas = true;
			}
		} else {
			// Use individual texture
			texture = await this.getTexture(finalTexturePath);
			usingAtlas = false;
		}

		// Classify complete sprites (or their precise atlas tile), including all
		// animation frames. Cutouts are depth-writing, unlike blended transparency.
		const alphaInfo: TextureAlphaInfo = options.isLava
			? { alpha: "opaque", hasOpaquePixels: true }
			: options.isWater
				? { alpha: "blend", hasOpaquePixels: false }
				: this.textureAlpha(texture, atlasUVData);
		const { alpha } = alphaInfo;
		const blended = options.transparent ?? (alpha === "blend" || (options.opacity ?? 1) < 1);
		const materialOptions: any = {
			map: texture,
			transparent: blended,
			alphaTest: options.alphaTest ?? (alpha === "opaque" ? 0 : blended ? 0.01 : 0.5),
			depthWrite: !blended,
			side: THREE.FrontSide,
		};

		if (options.opacity !== undefined) {
			materialOptions.opacity = options.opacity;
		}

		// Handle liquid-specific properties
		if (options.isLiquid) {
			materialOptions.transparent = true;
			materialOptions.depthWrite = false;
			materialOptions.side = THREE.FrontSide;

			if (options.isWater) {
				materialOptions.opacity = options.opacity ?? WATER_OPACITY;
			} else if (options.isLava) {
				materialOptions.transparent = false;
				materialOptions.depthWrite = true;
				materialOptions.opacity = 1;
				materialOptions.emissive = new THREE.Color(0x331100);
			}
		}

		if (options.lightEmission) {
			materialOptions.emissiveMap = texture;
			materialOptions.emissive = new THREE.Color(0xffffff);
			materialOptions.emissiveIntensity = Math.min(15, Math.max(0, options.lightEmission)) / 15;
		}
		const material = new THREE.MeshStandardMaterial(materialOptions);
		material.userData.alphaClass = alpha;
		material.userData.hasOpaquePixels = alphaInfo.hasOpaquePixels;

		// Store atlas UV data in userData
		if (usingAtlas && atlasUVData) {
			material.userData.atlasUV = atlasUVData;
			material.userData.useAtlas = true;
			useCappedAtlasSampling(material);
			material.userData.texturePath = finalTexturePath;
		} else {
			material.userData.useAtlas = false;
			material.userData.texturePath = finalTexturePath;
		}

		// Apply tinting
		if (options.tint) {
			if (usingAtlas) {
				material.userData.tint = options.tint;
			}
			// Water in the atlas is already tinted; avoid multiplying the blue twice.
			if (!options.isWater || !usingAtlas) material.color = options.tint;
		}

		// Liquid-specific userData
		if (options.isWater) {
			material.userData.isWater = true;
			material.userData.faceDirection = options.faceDirection;
			material.userData.renderToWaterPass = true;
		}

		if (options.isLava) {
			material.userData.isLava = true;
			material.userData.faceDirection = options.faceDirection;
			material.userData.renderToLavaPass = true;
			material.userData.lavaAnimationParams = {
				pulseSpeed: 0.4,
				pulseMin: 0.4,
				pulseMax: 0.6,
			};
		}

		if (options.isLiquid) {
			material.userData.isLiquid = true;
		}

		if (options.biome) {
			material.userData.biome = options.biome;
		}

		// Cache and return the same instance (no cloning)
		if (generation !== this.resourceGeneration) {
			material.dispose();
			return this.getMaterial(texturePath, options);
		}
		this.materialCache.set(cacheKey, material);
		return material;
	}

	/**
	 * Build a per-tile mip chain for the atlas and configure the texture to use it.
	 *
	 * NearestFilter without mipmaps aliased every distant face into moiré arcs
	 * ("circular black lines" that grow with distance). Letting the GL generate
	 * mips would bleed adjacent tiles into each other, so every level is drawn
	 * tile-by-tile from the uvMap rects — tiles stay isolated down to 1px cells.
	 */
	private configureAtlasMips(
		tex: THREE.CanvasTexture,
		atlas: HTMLCanvasElement,
		uvMap: Map<string, { u: number; v: number; width: number; height: number }>
	): void {
		// Cutout-aware downsampling: thin alpha features (redstone dust lines, repeater
		// details, leaves) erode under plain box filtering — averaged alpha drops below
		// the 0.5 discard (see-through at oblique angles) and RGB is dragged to black by
		// transparent (0,0,0,0) texels. Downsample manually per tile with ALPHA-WEIGHTED
		// RGB (no black bleed) and MAX alpha (coverage never erodes).
		//
		// Tiles sit on a 16px grid with 16px gaps (AtlasBuilder), so each tile stays
		// whole down to level 4 (16px -> 1px) and keeps a gap of 16 >> level texels.
		// Sampling stops at ATLAS_MIP_CAP (level 3: 2x2 tiles, 2px gaps); levels 1-4
		// are still built per tile so the chain stays sensible below it.
		// Direct canvas uploads can swap red and blue in WebGL (Zen on Linux).
		// Give Three.js explicit RGBA pixels at every level, including level zero.
		const base = atlas
			.getContext("2d", { willReadFrequently: true })!
			.getImageData(0, 0, atlas.width, atlas.height);
		const levels = [base];
		let cur = base.data;
		const W = atlas.width;
		let curW = W;
		for (let lev = 1; lev <= 4; lev++) {
			const size = W >> lev;
			const next = new Uint8ClampedArray(size * size * 4);
			const rects: { x: number; y: number; width: number; height: number }[] = [];
			for (const t of uvMap.values()) {
				// tile rect in previous-level pixels
				const tx0 = Math.round(t.u * curW),
					ty0 = Math.round(t.v * curW);
				const tw = Math.max(1, Math.round(t.width * curW)),
					th = Math.max(1, Math.round(t.height * curW));
				const dx0 = Math.round(t.u * size),
					dy0 = Math.round(t.v * size);
				const dw = Math.max(1, Math.round(t.width * size)),
					dh = Math.max(1, Math.round(t.height * size));
				rects.push({ x: dx0, y: dy0, width: dw, height: dh });
				for (let dy = 0; dy < dh; dy++) {
					// Clamp both rows and columns of the 2x2 sample inside the tile.
					const sy0 = Math.min(th - 1, Math.floor((dy * th) / dh));
					const sy1 = Math.min(th - 1, sy0 + 1);
					const top = ((ty0 + sy0) * curW + tx0) * 4;
					const bottom = ((ty0 + sy1) * curW + tx0) * 4;
					for (let dx = 0; dx < dw; dx++) {
						const sx0 = Math.min(tw - 1, Math.floor((dx * tw) / dw));
						const sx1 = Math.min(tw - 1, sx0 + 1);
						let r = 0,
							g = 0,
							b = 0,
							weight = 0,
							alpha = 0;
						// Visit the four samples in row order without allocating coordinate pairs.
						for (let sample = 0; sample < 4; sample++) {
							const row = sample < 2 ? top : bottom;
							const offset = row + (sample & 1 ? sx1 : sx0) * 4;
							const a = cur[offset + 3];
							r += cur[offset] * a;
							g += cur[offset + 1] * a;
							b += cur[offset + 2] * a;
							weight += a;
							if (a > alpha) alpha = a;
						}
						const out = ((dy0 + dy) * size + dx0 + dx) * 4;
						if (weight > 0) {
							next[out] = r / weight;
							next[out + 1] = g / weight;
							next[out + 2] = b / weight;
						}
						next[out + 3] = alpha;
					}
				}
			}
			// Gutters after every body: each tile's own edge fills half the gap around it,
			// so filtering at a block edge stays on the block's own colours.
			extrudeTileGutters(next, size, rects, Math.max(1, (ATLAS_PADDING >> lev) >> 1));
			levels.push(new ImageData(next, size, size));
			cur = next;
			curW = size;
		}
		// levels below tiles (never sampled, see ATLAS_MIP_CAP): cascade whole-canvas for chain completeness
		let prev = document.createElement("canvas");
		prev.width = prev.height = curW;
		prev.getContext("2d")!.putImageData(levels[levels.length - 1], 0, 0);
		for (let size = W >> 5; size >= 1; size >>= 1) {
			const c = document.createElement("canvas");
			c.width = size;
			c.height = size;
			const g = c.getContext("2d")!;
			g.imageSmoothingEnabled = true;
			g.drawImage(prev, 0, 0, prev.width, prev.height, 0, 0, size, size);
			levels.push(g.getImageData(0, 0, size, size));
			prev = c;
		}
		tex.mipmaps = levels;
		tex.generateMipmaps = false;
		// trilinear minification: within-level BILINEAR kills the near-Nyquist dark-line
		// aliasing at distance; magFilter stays Nearest so close-ups keep the pixel look
		tex.minFilter = THREE.LinearMipmapLinearFilter;
		tex.magFilter = THREE.NearestFilter;
		tex.anisotropy = 8; // clamped to the renderer's max at upload; kills grazing-angle arcs
	}

	private invalidateFluidFrames(): void {
		const load = this.fluidFramesLoad;
		this.fluidFramesLoad = null;
		if (load) this.releaseFluidFrames(load);
	}

	private releaseFluidFrames(load: NonNullable<AssetLoader["fluidFramesLoad"]>): void {
		for (const [key] of FLUID_TEXTURES) {
			const texture = load.textures[key];
			if (!texture) continue;
			load.textures[key] = null;
			texture.dispose();
		}
	}

	/** The current pack generation's fluid frames; never shared across AssetLoaders. */
	public getFluidTextures(): FluidTextures {
		return this.fluidFramesLoad?.textures ?? this.noFluidTextures;
	}

	/** Decode once per pack generation, sharing concurrent callers even on atlas cache hits. */
	private loadFluidFrames(): Promise<void> {
		if (this.fluidFramesLoad) return this.fluidFramesLoad.promise;
		const load: NonNullable<AssetLoader["fluidFramesLoad"]> = {
			promise: Promise.resolve(),
			textures: emptyFluidTextures(),
		};
		this.fluidFramesLoad = load;
		load.promise = (async () => {
			const entries = await Promise.all(
				FLUID_TEXTURES.map(async ([key, path]) => {
					let image: ImageBitmap | undefined;
					let frames: THREE.DataArrayTexture | null = null;
					try {
						const blob = await this.getResourceBlob(`textures/block/${path}.png`);
						if (!blob) return [key, null] as const;
						image = await createImageBitmap(blob);
						const canvas = document.createElement("canvas");
						canvas.width = image.width;
						canvas.height = image.height;
						const context = canvas.getContext("2d", { willReadFrequently: true });
						if (context) {
							context.drawImage(image, 0, 0);
							const pixels = context.getImageData(0, 0, image.width, image.height).data;
							if (key.startsWith("water")) tintWaterPixels(pixels);
							const metadata = await this.animatedTextureManager.loadAnimationMetadata(
								`block/${path}`
							);
							frames = createFluidFrameTexture(
								pixels,
								image.width,
								image.height,
								metadata ?? undefined
							);
						}
					} catch (error) {
						console.warn(`Failed to load fluid texture block/${path}; using fallback:`, error);
					} finally {
						image?.close();
					}
					return [key, frames] as const;
				})
			);
			Object.assign(load.textures, Object.fromEntries(entries));
			// A pack switch or disposal can finish while the PNGs are decoding.
			if (this.fluidFramesLoad !== load) {
				this.releaseFluidFrames(load);
				return;
			}
		})().catch((error) => {
			if (this.fluidFramesLoad === load) this.fluidFramesLoad = null;
			this.releaseFluidFrames(load);
			throw error;
		});
		return load.promise;
	}

	public buildTextureAtlas(): Promise<THREE.Texture> {
		if (this.disposed) return Promise.reject(new Error("AssetLoader disposed"));
		const generation = this.resourceGeneration;
		if (this.atlasBuildLoad?.generation === generation) return this.atlasBuildLoad.promise;
		const promise = this.buildTextureAtlasGeneration(generation);
		this.atlasBuildLoad = { generation, promise };
		const clear = () => {
			if (this.atlasBuildLoad?.promise === promise) this.atlasBuildLoad = null;
		};
		void promise.then(clear, clear);
		return promise;
	}

	private async buildTextureAtlasGeneration(generation: number): Promise<THREE.Texture> {
		// Colormaps are independent of the atlas; load them before the early-return
		// so biome tints are available even when the atlas is served from cache.
		await this.loadColormaps();
		await this.loadFluidFrames();
		if (generation !== this.resourceGeneration) return this.buildTextureAtlas();

		if (this.textureAtlas) return this.textureAtlas;

		// Try to load from cache first if caching is enabled
		if (this.cacheEnabled && this.resourcePackHash) {
			const atlasBuilder = new AtlasBuilder(2048, ATLAS_PADDING, ATLAS_ALIGN, 4096);

			// Try cache with empty texture array first (just to check cache)
			try {
				const cacheResult = await atlasBuilder.buildAtlas(
					[],
					`${this.resourcePackHash}:fmt${AssetLoader.ATLAS_FORMAT_VERSION}`
				);
				if (generation !== this.resourceGeneration) return this.buildTextureAtlas();
				if (cacheResult.fromCache) {
					console.log(
						`🎯 Atlas loaded from cache with ${cacheResult.packingEfficiency.toFixed(
							1
						)}% efficiency`
					);

					// Create THREE.js texture from cached atlas
					const atlasTexture = new THREE.CanvasTexture(cacheResult.atlas);
					this.configureAtlasMips(atlasTexture, cacheResult.atlas, cacheResult.uvMap);
					atlasTexture.wrapS = THREE.RepeatWrapping;
					atlasTexture.wrapT = THREE.RepeatWrapping;
					atlasTexture.needsUpdate = true;

					// Store the atlas and UV mapping
					this.textureAtlas = atlasTexture;
					this.textureUVMap = cacheResult.uvMap;

					console.log(`📊 Loaded ${cacheResult.uvMap.size} textures from cache`);
					return atlasTexture;
				}
			} catch (error) {
				console.log("📦 No cache found, building atlas...");
			}
		}

		console.log("🚀 Building texture atlas...");
		const startTime = performance.now();

		// Simple whitelist - just add paths you want to include
		const allowedPaths = [
			"block/",
			"entity/", // chests etc. — model-unreferenced tiles the GPU paths need
			// 'item/',      // Uncomment to include items
			// 'gui/',       // Uncomment to include GUI
		];

		// LAZY DECODE: collect every texture name referenced by any model JSON in the
		// packs (parent chains are covered because parents are model files too — walking
		// ALL model files yields a superset of what any blockstate can reach). Decoding
		// only referenced textures cuts the cold-init atlas build, which is dominated by
		// PNG decode of ~1900 block/ textures of which many are never referenced.
		const referenced = new Set<string>();
		{
			const t0 = performance.now();
			for (const { zip } of this.getOrderedPacks()) {
				const modelFiles = Object.keys(zip.files).filter(
					(p) => /^assets\/[^/]+\/models\/.+\.json$/.test(p) && !zip.files[p].dir
				);
				const chunks: string[][] = [];
				for (let i = 0; i < modelFiles.length; i += 100) chunks.push(modelFiles.slice(i, i + 100));
				for (const chunk of chunks) {
					await Promise.all(
						chunk.map(async (mf) => {
							try {
								const m = JSON.parse(await zip.file(mf)!.async("string"));
								if (m && m.textures) {
									for (const raw of Object.values(m.textures)) {
										// modern models use object refs: {"sprite": "...", "force_translucent": true}
										const v = typeof raw === "object" && raw !== null ? (raw as any).sprite : raw;
										if (typeof v === "string" && !v.startsWith("#"))
											referenced.add(v.replace(/^minecraft:/, ""));
									}
								}
							} catch {
								/* skip malformed model */
							}
						})
					);
				}
			}
			console.log(
				`🎯 ${referenced.size} referenced textures (walked models in ${(performance.now() - t0).toFixed(0)}ms)`
			);
		}

		// Collect whitelisted textures only
		const allTextures = new Set<string>();
		let totalFound = 0;

		for (const { zip } of this.getOrderedPacks()) {
			const files = Object.keys(zip.files).filter(
				(path) => /^assets\/[^/]+\/textures\/.+\.png$/.test(path) && !zip.files[path].dir
			);

			// Chests render via getEntityTexture (entity/chest/*) which no blockstate
			// model references — seed those into the referenced set or they never pack
			// into the atlas and gpu-pull sweeps the whole atlas (black chests).
			for (const ep of [
				"entity/chest/normal",
				"entity/chest/ender",
				"entity/chest/trapped",
				// liquids + bubble columns have NO blockstate model referencing their
				// textures, so the lazy model-walk skips them — without a tile the
				// record path samples the whole atlas ("striped water")
				"block/water_still",
				"block/water_flow",
				"block/lava_still",
				"block/lava_flow",
				"block/bubble_column",
			])
				referenced.add(ep);
			for (const file of files) {
				const [, namespace, relativePath] = /^assets\/([^/]+)\/textures\/(.+)\.png$/.exec(file)!;
				const texturePath =
					namespace === "minecraft" ? relativePath : `${namespace}:${relativePath}`;

				totalFound++;

				// Check if texture path starts with any allowed path
				if (allowedPaths.some((allowed) => relativePath.startsWith(allowed))) {
					if (referenced.size === 0 || referenced.has(texturePath)) {
						allTextures.add(texturePath);
						if (relativePath.startsWith("entity/"))
							console.log(`[atlas] collected entity texture: ${texturePath}`);
					}
				}
			}
		}

		const texturePaths = Array.from(allTextures);
		console.log(`🖼️ Found ${totalFound} total textures, using ${texturePaths.length} whitelisted`);

		// OPTIMIZED: Parallel texture loading with batching and ImageBitmap
		const textures: { path: string; image: ImageBitmap }[] = [];
		const BATCH_SIZE = 50; // Load 50 textures concurrently
		let loadedCount = 0;

		// Process textures in parallel batches
		for (let i = 0; i < texturePaths.length; i += BATCH_SIZE) {
			const batch = texturePaths.slice(i, i + BATCH_SIZE);

			const batchResults = await Promise.all(
				batch.map(async (path) => {
					try {
						const blob = await this.getResourceBlob(`textures/${path}.png`);
						if (!blob) return null;

						// Preserve lava's native pixels; only water needs a biome tint.
						const image = await createImageBitmap(blob);
						if (path.startsWith("block/water_")) {
							const c = document.createElement("canvas");
							c.width = image.width;
							c.height = image.height;
							const cx = c.getContext("2d", { willReadFrequently: true });
							if (!cx) return { path, image };
							cx.drawImage(image, 0, 0);
							const id = cx.getImageData(0, 0, c.width, c.height);
							tintWaterPixels(id.data);
							cx.putImageData(id, 0, 0);
							const tinted = await createImageBitmap(c);
							image.close?.();
							return { path, image: tinted };
						}
						return { path, image };
					} catch (e) {
						// Silent fail for missing textures
						return null;
					}
				})
			);

			// Filter out nulls and add to textures
			for (const result of batchResults) {
				if (result) {
					textures.push(result);
					loadedCount++;
				}
			}

			if (loadedCount > 0 && (i + BATCH_SIZE) % 200 === 0) {
				console.log(`📈 Loaded ${loadedCount}/${texturePaths.length} textures`);
			}
		}

		const loadTime = performance.now() - startTime;
		console.log(`⚡ Loaded ${textures.length} textures in ${loadTime.toFixed(0)}ms`);

		// Build atlas using the AtlasBuilder with caching
		const atlasBuilder = new AtlasBuilder(2048, ATLAS_PADDING, ATLAS_ALIGN, 4096);
		// Keyed by the exact pack stack. Geometry is never persisted, so a stored atlas
		// always meets meshes built from its own UV map.
		const cacheKey =
			this.cacheEnabled && this.resourcePackHash
				? `${this.resourcePackHash}:fmt${AssetLoader.ATLAS_FORMAT_VERSION}`
				: undefined;
		const { atlas, uvMap, packingEfficiency } = await atlasBuilder
			.buildAtlas(textures, cacheKey)
			.finally(() => {
				for (const { image } of textures) image.close?.();
			});
		if (generation !== this.resourceGeneration) return this.buildTextureAtlas();

		console.log(`✅ Atlas built with ${packingEfficiency.toFixed(1)}% efficiency`);
		console.log(`📊 Packed ${uvMap.size} textures into ${atlas.width}x${atlas.height} atlas`);

		// Create THREE.js texture
		const atlasTexture = new THREE.CanvasTexture(atlas);
		this.configureAtlasMips(atlasTexture, atlas, uvMap);
		atlasTexture.wrapS = THREE.RepeatWrapping;
		atlasTexture.wrapT = THREE.RepeatWrapping;
		atlasTexture.needsUpdate = true;

		// Store the atlas and UV mapping
		this.textureAtlas = atlasTexture;
		this.textureUVMap = uvMap;
		return atlasTexture;
	}

	/**
	 * Cache management methods
	 */
	public enableCache(): void {
		this.cacheEnabled = true;
		console.log("🔧 Atlas caching enabled");
	}

	public disableCache(): void {
		this.cacheEnabled = false;
		console.log("🔧 Atlas caching disabled");
	}

	public async clearAtlasCache(): Promise<void> {
		await AtlasBuilder.clearAllCaches();
		console.log("🗑️ All atlas caches cleared");
	}

	public async getCacheInfo(): Promise<
		{
			key: string;
			size: string;
			age: string;
			textureCount: number;
			storage: string;
		}[]
	> {
		return AtlasBuilder.getCacheInfo();
	}

	public invalidateCache(): void {
		if (this.resourcePackHash) {
			localStorage.removeItem(`atlas_${this.resourcePackHash}`);
			console.log(`🔄 Cache invalidated for current resource pack`);
		}
	}

	/**
	 * Force rebuild atlas (ignores cache)
	 */
	public async rebuildTextureAtlas(): Promise<THREE.Texture> {
		if (this.disposed) throw new Error("AssetLoader disposed");
		const hash = this.resourcePackHash;
		this.invalidatePackAssets();
		this.resourcePackHash = hash;

		// Temporarily disable cache
		const wasCacheEnabled = this.cacheEnabled;
		this.cacheEnabled = false;

		try {
			const result = await this.buildTextureAtlas();
			console.log("🔄 Atlas rebuilt from scratch");
			return result;
		} finally {
			// Restore cache setting
			this.cacheEnabled = wasCacheEnabled;
		}
	}

	/**
	 * List all blockstate files in the resource pack
	 */
	public async listBlockstates(): Promise<string[]> {
		const blockstatesSet = new Set<string>();

		for (const { zip } of this.getOrderedPacks()) {
			const files = Object.keys(zip.files).filter(
				(path) => /^assets\/[^/]+\/blockstates\/.+\.json$/.test(path) && !zip.files[path].dir
			);

			for (const file of files) {
				const [, namespace, blockId] = /^assets\/([^/]+)\/blockstates\/(.+)\.json$/.exec(file)!;
				blockstatesSet.add(`${namespace}:${blockId}`);
			}
		}

		return Array.from(blockstatesSet);
	}

	public getTextureAtlas(): THREE.Texture | null {
		return this.textureAtlas;
	}

	public getTextureUV(
		path: string
	): { u: number; v: number; width: number; height: number } | null {
		return this.textureUVMap.get(path) || null;
	}

	public async getEntityTexture(entityName: string): Promise<THREE.Texture> {
		// Specialized texture paths for known entity types
		let texturePaths: string[] = [];

		if (entityName === "chest") {
			texturePaths = [
				"entity/chest/normal",
				"entity/chest",
				"entity/chest/chest",
				"entity/chest/single",
			];
		} else if (entityName === "ender_chest") {
			texturePaths = ["entity/chest/ender", "entity/chest/ender_chest"];
		} else if (entityName === "trapped_chest") {
			texturePaths = ["entity/chest/trapped", "entity/chest/trapped_chest"];
		} else {
			// Default paths for other entity types
			texturePaths = [
				`entity/${entityName}`,
				`entity/${entityName}/${entityName}`,
				`entity/${entityName}/model`,
			];
		}

		// Try each possible path
		for (const path of texturePaths) {
			try {
				const texture = await this.getTexture(path);
				if (texture) {
					return texture;
				}
			} catch (error) {}
		}

		// If we reach here, all paths failed
		console.warn(
			`Entity texture not found for ${entityName}. Tried paths: ${texturePaths.join(", ")}`
		);
		return this.createMissingTexture();
	}

	private createMissingTexture(): THREE.Texture {
		// Create a purple/black checkerboard for missing textures
		const size = 16;

		// Create a data array for pixels
		const data = new Uint8Array(size * size * 4);

		// Fill with magenta
		for (let i = 0; i < size * size; i++) {
			data[i * 4] = 255; // R
			data[i * 4 + 1] = 0; // G
			data[i * 4 + 2] = 255; // B
			data[i * 4 + 3] = 255; // A
		}

		// Add black checkerboard pattern
		for (let y = 0; y < size; y++) {
			for (let x = 0; x < size; x++) {
				if ((x < size / 2 && y < size / 2) || (x >= size / 2 && y >= size / 2)) {
					const i = (y * size + x) * 4;
					data[i] = 0; // R
					data[i + 1] = 0; // G
					data[i + 2] = 0; // B
					data[i + 3] = 255; // A
				}
			}
		}

		// Create texture directly from pixel data
		const texture = new THREE.DataTexture(data, size, size, THREE.RGBAFormat);

		texture.needsUpdate = true;
		texture.minFilter = THREE.NearestFilter;
		texture.magFilter = THREE.NearestFilter;

		return texture;
	}

	/**
	 * Clean up resources
	 */
	public dispose(): void {
		if (this.disposed) return;
		this.disposed = true;
		this.invalidatePackAssets();
		this.tintManager.setColormaps(null, null, null);

		// Clear resource packs
		this.resourcePacks.clear();
		this.resourcePackOrder = [];
		this.packManager = null;
		this.usePackManager = false;

		// Reset cache hash
		this.resourcePackHash = "";

		console.log("AssetLoader disposed");
	}
}
