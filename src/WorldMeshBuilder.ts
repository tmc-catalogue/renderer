import * as THREE from "three";
import { SchematicRenderer } from "./SchematicRenderer";
import { SchematicObject } from "./managers/SchematicObject";
import { MaterialRegistry } from "./MaterialRegistry";
import type {
	ChunkMeshes,
	ProcessedBlockGeometry,
	PaletteMaterialGroup,
	PaletteBlockData,
	PaletteCache,
	ChunkGeometryData,
} from "./types";
// @ts-ignore
import { Cubane } from "./cubane";
import { InstancedBlockRenderer } from "./InstancedBlockRenderer";
import { performanceMonitor } from "./performance/PerformanceMonitor";
// Worker imports - Vite handles bundling
// @ts-ignore
import MeshBuilderWorker from "./workers/MeshBuilder.worker?worker&inline";
// @ts-ignore
import MeshBuilderWasmWorker from "./workers/MeshBuilderWasm.worker?worker&inline";
import { GPUCapabilityManager } from "./gpu/GPUCapabilityManager";
import { ComputeMeshBuilder } from "./gpu/ComputeMeshBuilder";
import { getSharedMemoryPool, SharedMemoryPool } from "./workers/SharedMemoryManager";
import { resultTransferables } from "./workers/MeshBuilderWorkerRuntime";
import type { ChunkResult } from "./workers/MeshBuilderCore";
import { isSurfaceBlock } from "./meshing/ConnectedGlass";
import {
	SchematicBlocks,
	fluidPaletteStates,
	forEachIndexedBlock,
} from "./meshing/SchematicBlocks";
import { atlasSigns } from "./meshing/SignAtlas";
import type { FaceMaterialRecipe } from "./cubane/BlockMeshBuilder";
import {
	cacheableState,
	paletteCacheGeneration,
	paletteCacheKey,
	readCachedStates,
	replayCachedModel,
	replayCachedState,
	writeCachedStates,
	type CachedState,
} from "./meshing/PaletteCache";

export const INVISIBLE_BLOCKS = new Set([
	"minecraft:air",
	"minecraft:cave_air",
	"minecraft:void_air",
	"minecraft:structure_void",
	"minecraft:light",
	"minecraft:barrier",
]);

// Constants matching worker
const POSITION_SCALE = 1024;

/**
 * Convert Int8 normals to Float32 for WebGPU compatibility.
 * WebGPU requires vertex buffer strides to be multiples of 4 bytes.
 * Int8 with 3 components has stride 3, which is invalid for WebGPU.
 */
function convertInt8NormalsToFloat32(int8Normals: Int8Array): Float32Array {
	const float32Normals = new Float32Array(int8Normals.length);
	for (let i = 0; i < int8Normals.length; i++) {
		// Normalize from [-128, 127] to [-1.0, 1.0]
		float32Normals[i] = int8Normals[i] / 127.0;
	}
	return float32Normals;
}

type BatchReply = "batchEngine" | "chunkAccumulated" | "batchFinished";

interface ActivePalette extends PaletteCache {
	packHash: string;
	resourceGeneration: number;
	fluidSurface: boolean;
	cachedModels: Map<string, CachedState>;
}

interface BatchChunk {
	blocks: Int32Array | number[][];
	chunk_x: number;
	chunk_y: number;
	chunk_z: number;
	// Neighbouring boundary blocks for cross-chunk culling (occlusion only).
	apronBlocks?: Int32Array;
}

export class WorldMeshBuilder {
	// @ts-ignore
	private schematicRenderer: SchematicRenderer;
	private cubane: Cubane;
	private paletteCache: ActivePalette | null = null;
	private paletteEpoch = 0;
	private instancedRenderer: InstancedBlockRenderer | null = null;
	private useInstancedRendering: boolean = false;

	// Worker Pool. Each builder has a unique meshContextId so that when several
	// builders share one context's worker pool, their palettes stay separate in
	// the workers (one WASM MeshBuilder per id). Single-instance use is unaffected.
	private static nextMeshContextId = 0;
	private readonly meshContextId = `mctx-${WorldMeshBuilder.nextMeshContextId++}`;
	private nextWorkerRequest = 0;
	private workers: Worker[] = [];
	private sharedWorkers = false;
	private freeWorkers: Worker[] = [];
	private workerQueue: ((worker: Worker) => void)[] = []; // Queue for waiting tasks
	private readonly leasedWorkers = new Set<Worker>();
	// Per meshContextId, even when another builder borrows the same workers.
	private readonly workersWithPalette = new Set<Worker>();
	private readonly workerWaiters = new Map<(worker: Worker) => void, (reason: Error) => void>();
	private disposed = false;
	private pendingRequests = new Map<
		string,
		{ resolve: (value: any) => void; reject: (reason?: any) => void; worker: Worker }
	>();
	// Cap at 8 workers - more than that has diminishing returns and increases startup overhead
	private maxWorkers: number = Math.min(navigator.hardwareConcurrency || 4, 8);

	// Chunk size configuration for buffer sizing
	private chunkSize: number = 16; // Default Minecraft chunk size

	// Phase 2 optimizations configuration
	private useQuantization: boolean = false;

	// WebGPU Compute
	private useGPUCompute: boolean = false;
	private computeMeshBuilder: ComputeMeshBuilder | null = null;
	private gpuInitPromise: Promise<boolean> | null = null;

	// WASM Mesh Builder
	private useWasmMeshBuilder: boolean = false;

	// Timing stats for performance debugging
	private _timingStats: {
		count: number;
		worker: number;
		buffer: number;
		tile: number;
		maxWorker: number;
		maxBuffer: number;
		maxTile: number;
	} | null = null;

	// SharedArrayBuffer for zero-copy transfers
	private sharedMemoryPool: SharedMemoryPool | null = null;
	private useSharedMemory: boolean = false;

	constructor(schematicRenderer: SchematicRenderer, cubane: Cubane) {
		this.cubane = cubane;
		this.schematicRenderer = schematicRenderer;
		this.chunkSize = schematicRenderer.options.chunkSideLength ?? this.chunkSize;
		// Check WASM option (enabled by default)
		this.useWasmMeshBuilder = schematicRenderer.options.wasmMeshBuilderOptions?.enabled ?? true;
		// Check for custom maxWorkers setting
		const configuredMaxWorkers = schematicRenderer.options.wasmMeshBuilderOptions?.maxWorkers;
		if (configuredMaxWorkers && configuredMaxWorkers > 0) {
			this.maxWorkers = configuredMaxWorkers;
		}
		// Try GPU compute first, fall back to workers
		this.initializeGPUCompute();
	}

	/**
	 * Initialize WebGPU compute for mesh building
	 * Falls back to workers if WebGPU is not available
	 */
	private async initializeGPUCompute(): Promise<boolean> {
		if (this.gpuInitPromise) {
			return this.gpuInitPromise;
		}

		this.gpuInitPromise = this._doInitializeGPU();
		return this.gpuInitPromise;
	}

	private async _doInitializeGPU(): Promise<boolean> {
		try {
			// Check if GPU compute is enabled in options
			const gpuOptions = this.schematicRenderer.options.gpuComputeOptions;
			if (!gpuOptions?.enabled) {
				this.initializeWorkers();
				return false;
			}

			// Check if WebGPU is available
			const isAvailable = await GPUCapabilityManager.isWebGPUAvailable();
			if (this.disposed) return false;
			if (!isAvailable) {
				this.initializeWorkers();
				return false;
			}

			// Initialize compute mesh builder
			const builder = new ComputeMeshBuilder();
			this.computeMeshBuilder = builder;
			const success = await builder.initialize();
			if (this.disposed) {
				builder.dispose();
				return false;
			}

			if (success) {
				this.useGPUCompute = true;
				console.warn("  WARNING: GPU compute is ~6x SLOWER than workers due to GPU→CPU readback!");
				console.warn("  Textures will not render correctly (wireframe only).");
				console.warn("  Set gpuComputeOptions.enabled = false for better performance.");
				return true;
			} else {
				console.warn("[WorldMeshBuilder] GPU compute init failed, using worker fallback");
				this.computeMeshBuilder = null;
				this.initializeWorkers();
				return false;
			}
		} catch (error) {
			if (this.disposed) return false;
			console.warn("[WorldMeshBuilder] GPU compute error, using worker fallback:", error);
			this.computeMeshBuilder = null;
			this.initializeWorkers();
			return false;
		}
	}

	/**
	 * Check if GPU compute is being used
	 */
	public isUsingGPUCompute(): boolean {
		return this.useGPUCompute && this.computeMeshBuilder !== null;
	}

	private shouldPreloadWorkers(): boolean {
		const mode = this.schematicRenderer.options.meshBuildingMode;
		return mode !== "gpu" && mode !== "gpu-pull" && mode !== "batched";
	}

	private initializeWorkers() {
		if (this.disposed || this.sharedMemoryPool) return;

		// Initialize shared memory pool for zero-copy transfers
		this.sharedMemoryPool = getSharedMemoryPool();
		this.useSharedMemory = this.sharedMemoryPool.usingSharedMemory();

		const context = this.schematicRenderer.options.context;
		// Sharing is supported only for the WASM worker (the default), whose palette
		// is namespaced per meshContextId. The JS worker stays per-renderer.
		if (context && this.useWasmMeshBuilder) {
			// Share one worker pool across every renderer on this context (WASM is
			// initialized once per worker; palettes are namespaced by meshContextId).
			// onmessage is (re)bound per acquire in getFreeWorker, since workers are
			// borrowed exclusively by one builder at a time.
			this.workers = context.getSharedWorkers(this.maxWorkers, true);
			this.sharedWorkers = true;
			this.freeWorkers = context.sharedFreeWorkers;
			this.workerQueue = context.sharedWorkerQueue;
			return;
		}

		// GPU builds usually need no workers and each batch uses at most two.
		// Keep startup parallel with asset loading for modes that fan out chunks.
		if (this.shouldPreloadWorkers()) {
			while (this.workers.length < this.maxWorkers) this.addPrivateWorker();
		}
	}

	private addPrivateWorker(): void {
		const worker = this.useWasmMeshBuilder ? new MeshBuilderWasmWorker() : new MeshBuilderWorker();
		this.workers.push(worker);
		this.freeWorkers.push(worker);
	}

	/**
	 * Report the configured worker backend even before the first lazy lease.
	 */
	public isUsingWasmMeshBuilder(): boolean {
		return this.useWasmMeshBuilder && this.sharedMemoryPool !== null && !this.disposed;
	}

	/**
	 * Check if using SharedArrayBuffer
	 */
	public isUsingSharedMemory(): boolean {
		return this.useSharedMemory && this.sharedMemoryPool !== null;
	}

	// Greedy meshing state
	private greedyMeshingEnabled = false;

	/**
	 * Enable or disable greedy meshing optimization
	 * Greedy meshing merges coplanar faces into larger quads, reducing vertex count significantly
	 */
	public setGreedyMeshing(enabled: boolean): void {
		// The old greedy implementation assumes unit cubes and repeats the whole
		// atlas instead of the selected tile. Retain exact culled model geometry.
		this.greedyMeshingEnabled = false;
		if (enabled)
			console.warn(
				"[WorldMeshBuilder] Greedy meshing is unavailable until atlas-aware face merging is supported."
			);

		// Notify all workers
		for (const worker of this.workers) {
			worker.postMessage({
				type: "setGreedyMeshing",
				enabled: false,
				meshContextId: this.meshContextId,
			});
		}
	}

	/**
	 * Check if greedy meshing is enabled
	 */
	public isGreedyMeshingEnabled(): boolean {
		return this.greedyMeshingEnabled;
	}

	// Static stats collector
	static stats = {
		totalSetup: 0,
		totalSort: 0,
		totalMerge: 0,
		totalWorkerTime: 0,
		chunkCount: 0,
	};

	static resetStats() {
		this.stats = {
			totalSetup: 0,
			totalSort: 0,
			totalMerge: 0,
			totalWorkerTime: 0,
			chunkCount: 0,
		};
	}

	// A leased batch worker has at most one request in flight. Match the
	// request ID as well, since a timed-out reply may arrive on a later lease.
	private batchRequests = new Map<
		Worker,
		{
			id: string;
			reply: BatchReply;
			resolve: (data: unknown) => void;
			reject: (error: unknown) => void;
		}
	>();
	private readonly batchYields = new Set<(reason: Error) => void>();

	private handleWorkerMessage(worker: Worker, event: MessageEvent) {
		const { type, meshContextId, chunkId, error, timings, ...data } = event.data;
		if (meshContextId !== this.meshContextId) return;

		// Keep the lease through the final merge. Returning it on an intermediate
		// reply lets another builder rebind onmessage mid-batch.
		const batch = this.batchRequests.get(worker);
		if (batch && batch.id === chunkId) {
			if (type === "error") batch.reject(new Error(error));
			else if (type === batch.reply) batch.resolve(data);
			return;
		}
		if (type === "chunkBuilt") {
			if (timings) {
				WorldMeshBuilder.stats.totalSetup += timings.setup;
				WorldMeshBuilder.stats.totalSort += timings.sort;
				WorldMeshBuilder.stats.totalMerge += timings.merge;
				WorldMeshBuilder.stats.totalWorkerTime += timings.total;
				WorldMeshBuilder.stats.chunkCount++;

				if (WorldMeshBuilder.stats.chunkCount % 50 === 0) {
					const avg = (val: number) => (val / WorldMeshBuilder.stats.chunkCount).toFixed(2);
					console.log(
						`[WorkerStats] Avg (n=${WorldMeshBuilder.stats.chunkCount}): Setup ${avg(WorldMeshBuilder.stats.totalSetup)}ms, Sort ${avg(WorldMeshBuilder.stats.totalSort)}ms, Merge ${avg(WorldMeshBuilder.stats.totalMerge)}ms, Total ${avg(WorldMeshBuilder.stats.totalWorkerTime)}ms`
					);
				}
			}

			const request = this.pendingRequests.get(chunkId);
			if (request?.worker === worker) {
				request.resolve(data);
				this.pendingRequests.delete(chunkId);

				// Return worker to pool
				this.returnWorker(worker);
			}
		} else if (type === "error") {
			if (chunkId) {
				const request = this.pendingRequests.get(chunkId);
				if (request?.worker === worker) {
					request.reject(new Error(error));
					this.pendingRequests.delete(chunkId);
					this.returnWorker(worker);
				}
			} else {
				console.error("[WorldMeshBuilder] Worker error:", error);
			}
		} else if (type === "paletteUpdated") {
			// Optional: handle palette update confirmation
		}
	}

	private returnWorker(worker: Worker) {
		if (!this.leasedWorkers.delete(worker)) return;

		if (this.workerQueue.length > 0) {
			const resolve = this.workerQueue.shift()!;
			resolve(worker);
		} else {
			worker.onmessage = null;
			this.freeWorkers.push(worker);
		}
	}

	private newWorkerRequestId(): string {
		return `${this.meshContextId}:${this.nextWorkerRequest++}`;
	}

	public setChunkSize(newChunkSize: number): void {
		if (newChunkSize <= 0 || newChunkSize > 64) {
			throw new Error("Chunk size must be between 1 and 64");
		}
		this.chunkSize = newChunkSize;
	}

	public getChunkSize(): number {
		return this.chunkSize;
	}

	public setQuantization(enabled: boolean): void {
		this.useQuantization = enabled;
	}

	public getQuantization(): boolean {
		return this.useQuantization;
	}

	// Removed unused isBlockOccluding method

	// Use the actual transformed template instead of unrotated model bounds.
	// A flag requires two opaque boundary triangles that together cover the
	// entire cell face. Ambiguous/subdivided coverage is conservatively visible.
	private computeOcclusionFlags(geometries: any[]): number {
		const masks: Set<number>[] = Array.from({ length: 6 }, () => new Set());
		let flags = 0;
		const EPS = 0.0001;
		for (const g of geometries) {
			if (g.category !== "solid" || !g.normals || !g.indices) continue;
			for (let i = 0; i + 2 < g.indices.length; i += 3) {
				const n = g.indices[i] * 3;
				let axis = -1,
					sign = 0;
				for (let a = 0; a < 3; a++)
					if (Math.abs(Math.abs(g.normals[n + a]) - 1) < EPS) {
						axis = a;
						sign = Math.sign(g.normals[n + a]);
						break;
					}
				if (axis < 0) continue;
				const face = axis * 2 + (sign > 0 ? 1 : 0);
				if (flags & (1 << face)) continue;
				const u = (axis + 1) % 3,
					v = (axis + 2) % 3;
				let mask = 0,
					valid = true;
				for (let j = 0; j < 3; j++) {
					const p = g.indices[i + j] * 3;
					if (
						Math.abs(g.positions[p + axis] - sign * 0.5) > EPS ||
						Math.abs(Math.abs(g.positions[p + u]) - 0.5) > EPS ||
						Math.abs(Math.abs(g.positions[p + v]) - 0.5) > EPS
					) {
						valid = false;
						break;
					}
					mask |= 1 << ((g.positions[p + u] > 0 ? 1 : 0) + (g.positions[p + v] > 0 ? 2 : 0));
				}
				if (!valid || ![7, 11, 13, 14].includes(mask)) continue;
				for (const previous of masks[face]) {
					const diagonal = previous & mask;
					if ((previous | mask) === 15 && (diagonal === 6 || diagonal === 9)) {
						flags |= 1 << face;
						break;
					}
				}
				masks[face].add(mask);
			}
			if (flags === 63) break;
		}
		return flags;
	}

	/**
	 * Invalidate the palette cache to force re-computation of geometries.
	 * Call this when textures/materials change (e.g., resource pack change).
	 */
	public invalidateCache(): void {
		// Explicit invalidation also cancels precomputes still awaiting assets.
		this.paletteEpoch++;
		this.releasePalette();
	}

	private releasePalette(): void {
		console.log("[WorldMeshBuilder] Invalidating cache");
		// The next palette may need fewer workers or none. Drop the old copies
		// now, including their WASM engines. dispose() already cleans up the pool.
		if (!this.disposed) {
			for (const worker of this.workersWithPalette) this.releaseWorkerContext(worker);
		}
		this.workersWithPalette.clear();
		if (this.paletteCache) {
			this.paletteCache.cachedModels.clear();
			this.releasePaletteBlocks(this.paletteCache.blockData);
			this.paletteCache = null;
		}
	}

	private releaseWorkerContext(worker: Worker): void {
		try {
			worker.postMessage({ type: "disposeContext", meshContextId: this.meshContextId });
		} catch (error) {
			// A failed transport must not prevent cleanup or returning shared leases.
			console.error("[WorldMeshBuilder] Worker context cleanup failed:", error);
		}
	}

	private releasePaletteBlocks(blocks: PaletteBlockData[]): void {
		for (const block of blocks) {
			if (!block) continue;
			for (const group of block.materialGroups) {
				MaterialRegistry.releaseMaterial(group.material);
				group.baseGeometry?.dispose();
			}
		}
	}

	private materialFromRecipe = (recipe: FaceMaterialRecipe) =>
		this.cubane.getBlockMeshBuilder().materialFromRecipe(recipe);

	private hasCurrentAssets(packHash: string, resourceGeneration: number): boolean {
		const assets = this.cubane.getAssetLoader();
		return (
			assets.getResourcePackHash() === packHash &&
			assets.getResourceGeneration() === resourceGeneration
		);
	}

	/** A block model, replayed from the palette cache when the palette pass found one. */
	public async getBlockModel(state: string): Promise<THREE.Object3D | null> {
		const palette = this.paletteCache;
		const cached = palette?.cachedModels.get(state);
		if (cached && palette && this.hasCurrentAssets(palette.packHash, palette.resourceGeneration))
			return replayCachedModel(cached, this.materialFromRecipe);
		return this.cubane.getBlockMesh(state, "plains", true);
	}

	public async precomputePaletteGeometries(palette: any[], fluidSurface = false): Promise<void> {
		if (this.disposed) throw new Error("Mesh builder disposed");
		performanceMonitor.startOperation("precomputePaletteGeometries");
		const assets = this.cubane.getAssetLoader();
		const packHash = assets.getResourcePackHash();
		const resourceGeneration = assets.getResourceGeneration();
		const epoch = this.paletteEpoch;
		const invalidated = () =>
			this.disposed ||
			epoch !== this.paletteEpoch ||
			!this.hasCurrentAssets(packHash, resourceGeneration);

		// Check if palette is effectively the same
		if (
			this.paletteCache?.isReady &&
			this.paletteCache.packHash === packHash &&
			this.paletteCache.resourceGeneration === resourceGeneration &&
			this.paletteCache.fluidSurface === fluidSurface &&
			this.paletteCache.palette.length === palette.length
		) {
			// Palette indices are part of the geometry contract; matching endpoints
			// cannot prove that the model at any intervening index is unchanged.
			if (
				palette.every((entry, i) => {
					const cached = this.paletteCache!.palette[i];
					return (
						entry.name === cached.name &&
						JSON.stringify(entry.properties) === JSON.stringify(cached.properties)
					);
				})
			) {
				performanceMonitor.endOperation("precomputePaletteGeometries");
				return;
			}
		}

		// Reset stats on start
		WorldMeshBuilder.resetStats();
		if (this.paletteCache) this.releasePalette();

		// Re-initialize GPU compute if it was disposed (e.g., during cleanup between runs)
		// This must happen BEFORE worker initialization to allow GPU to take precedence
		if (!this.gpuInitPromise && this.schematicRenderer.options.gpuComputeOptions?.enabled) {
			this.gpuInitPromise = this._doInitializeGPU();
		}

		// Wait for GPU init if in progress - GPU init will create workers as fallback if needed
		if (this.gpuInitPromise) {
			await this.gpuInitPromise;
		} else {
			// Only initialize workers if GPU is not being used
			this.initializeWorkers();
		}
		const paletteBlockData: PaletteBlockData[] = new Array(palette.length);
		const checkPalette = () => {
			if (!invalidated()) return;
			this.releasePaletteBlocks(paletteBlockData);
			throw new Error(
				this.disposed ? "Mesh builder disposed" : "Palette invalidated during precompute"
			);
		};
		checkPalette();

		const globalMaterialMap = new Map<string, number>();
		const globalMaterials: THREE.Material[] = [];
		const paletteGeometryData: any[] = [];
		try {
			if ((window as any).__gpuOracle) {
				(window as any).__paletteDump = palette.map((entry: any, i: number) => ({
					index: i,
					name: entry?.name || "?",
					properties: entry?.properties || {},
				}));
			}
		} catch {}

		const cacheGeneration = packHash ? paletteCacheGeneration(packHash) : "";
		const cacheKeys = palette.map((entry) =>
			paletteCacheKey(this.createBlockStringFromPaletteEntry(entry), "plains", fluidSurface)
		);
		const cachedStates = cacheGeneration
			? await readCachedStates(cacheGeneration, cacheKeys)
			: new Map<string, CachedState>();
		const freshStates: Array<[string, CachedState]> = [];
		const cachedModels = new Map<string, CachedState>();

		// Process all palette entries
		const CONCURRENCY_LIMIT = 8;
		let currentIndex = 0;
		const workerPromises: Promise<void>[] = [];

		const processBlock = async (index: number) => {
			const blockState = palette[index];
			const blockString = this.createBlockStringFromPaletteEntry(blockState);
			const biome = "plains";

			try {
				const cached = cachedStates.get(cacheKeys[index]);
				let extractedGeometries: ProcessedBlockGeometry[];
				if (cached) {
					extractedGeometries = await replayCachedState(cached, this.materialFromRecipe);
				} else {
					// Get geometry from Cubane (Main Thread)
					const cubaneObj = await this.cubane.getBlockMesh(blockString, biome, true);
					extractedGeometries = cubaneObj
						? this.extractAllMeshData(cubaneObj)
						: this.extractAllMeshData(this.createFallbackObject3D(blockString));
					// Serialize before the passes below dispose surface and fluid parts.
					const state =
						cubaneObj && cacheGeneration && cacheableState(cubaneObj, extractedGeometries);
					if (state) freshStates.push([cacheKeys[index], state]);
				}
				if (invalidated()) return;

				// Create material groups for this block type
				const materialGroups: PaletteMaterialGroup[] = [];
				const geometryData: any[] = [];
				const geometryCategories = new Set<keyof ChunkMeshes>();

				for (const { geometry, material } of extractedGeometries) {
					if (geometry.attributes.position.count === 0) continue;
					// World-dependent glass connections and portal surfaces are rendered
					// once by the shared surface pass in every build mode.
					if (isSurfaceBlock(blockString) && !material.userData.isWater) {
						geometry.dispose();
						continue;
					}
					if (fluidSurface && (material.userData.isWater || material.userData.isLava)) {
						geometry.dispose();
						continue;
					}

					// Each retained geometry has its own pass. A cutout has depth-writing
					// opaque pixels; it is not a translucent surface, nor can it make an
					// opaque geometry elsewhere in the same block translucent.
					const geometryCategory = this.getMaterialCategory(material);
					geometryCategories.add(geometryCategory);

					// Get or create shared material
					const sharedMaterial = MaterialRegistry.getMaterial(material);
					const materialKey = sharedMaterial.uuid;

					// Get or assign global material index
					let materialIndex = globalMaterialMap.get(materialKey);
					if (materialIndex === undefined) {
						materialIndex = globalMaterials.length;
						globalMaterialMap.set(materialKey, materialIndex);
						globalMaterials.push(sharedMaterial);
					}
					const globalMaterial = globalMaterials[materialIndex];

					materialGroups.push({
						material: globalMaterial,
						baseGeometry: geometry,
						positions: [],
						materialIndex: materialIndex,
					});

					// Extract buffers for worker
					// strip animation params (liquid still/flow): signed frames ride in
					// uv.w of the template tables (positive = frame-cycle, negative =
					// world-Y flow scroll); the frame step rides in pos.w
					const animSrc = (material.userData as any)?.anim;
					let anim: { frames: number; step: number; vTop: number } | null = null;
					if (animSrc && animSrc.frames > 1) {
						// cycle vs scroll is decided by FACE NORMAL, not texture: sides
						// (|n.y| < 0.5) scroll by world space (connected flow), horizontal
						// faces frame-cycle — works no matter which strip the material uses
						const nrmArr = geometry.attributes.normal?.array;
						let ny = 1;
						if (nrmArr && nrmArr.length >= 3) {
							let s = 0,
								n = 0;
							for (let i = 1; i < nrmArr.length; i += 3) {
								s += Math.abs(nrmArr[i]);
								n++;
							}
							ny = n ? s / n : 1;
						}
						const isSide = !!(material.userData.isWater || material.userData.isLava) && ny < 0.5;
						// vTop = frame-0 content TOP in GL/geometry V (flipY: 1 - image-space v)
						const auv = (material.userData as any)?.atlasUV;
						anim = {
							frames: isSide ? -animSrc.frames : animSrc.frames,
							step: animSrc.step,
							vTop: auv ? 1 - auv.v : 0,
						};
					}
					geometryData.push({
						positions: geometry.attributes.position.array,
						normals: geometry.attributes.normal?.array,
						uvs: geometry.attributes.uv?.array,
						indices: geometry.index?.array || null,
						materialIndex: materialIndex,
						category: geometryCategory,
						anim,
						// Use the original material: the registry may share atlas materials
						// between water and blocks with otherwise identical settings.
						fluid: material.userData.isWater
							? "water"
							: material.userData.isLava
								? "lava"
								: undefined,
					});
				}

				// Summary only for legacy consumers (actual passes are per geometry).
				const category = geometryCategories.has("solid")
					? "solid"
					: geometryCategories.has("cutout")
						? "cutout"
						: geometryCategories.has("transparent")
							? "transparent"
							: geometryCategories.has("water")
								? "water"
								: "solid";

				paletteBlockData[index] = {
					blockName: blockState.name,
					materialGroups,
					category,
				};

				// Add to worker payload
				if (geometryData.length > 0) {
					const occlusionFlags = this.computeOcclusionFlags(geometryData);
					const fluid = geometryData.every((g) => g.fluid === "water")
						? "water"
						: geometryData.every((g) => g.fluid === "lava")
							? "lava"
							: undefined;
					paletteGeometryData.push({
						index,
						category,
						occlusionFlags: occlusionFlags,
						fluid,
						isCubic: occlusionFlags === 63, // Optimization: All 6 faces are occluding = full cube
						geometries: geometryData,
					});
				}
				if (cached) cachedModels.set(blockString, cached);
			} catch (error) {
				console.warn(`Error processing palette index ${index}:`, error);
			}
		};

		// Process with concurrency limit
		while (!invalidated() && (currentIndex < palette.length || workerPromises.length > 0)) {
			while (workerPromises.length < CONCURRENCY_LIMIT && currentIndex < palette.length) {
				const index = currentIndex++;
				const promise = processBlock(index).then(() => {
					const idx = workerPromises.indexOf(promise);
					if (idx > -1) workerPromises.splice(idx, 1);
				});
				workerPromises.push(promise);
			}

			if (workerPromises.length > 0) {
				await Promise.race(workerPromises.map((p) => p.catch(() => {})));
			} else if (currentIndex >= palette.length) {
				break;
			}
		}
		checkPalette();
		if (freshStates.length) void writeCachedStates(cacheGeneration, freshStates);

		const nextPalette: ActivePalette = {
			packHash,
			resourceGeneration,
			fluidSurface,
			cachedModels,
			// Snapshot caller-owned entries, including nested properties, to detect in-place edits.
			palette: palette.map((entry) => ({
				...entry,
				properties: entry.properties && { ...entry.properties },
			})),
			blockData: paletteBlockData,
			globalMaterials,
			paletteGeometryData, // GPU mesher consumes this (index/category/occlusionFlags/geometries)
			isReady: true,
		};

		// Upload to GPU if using GPU compute.
		if (this.useGPUCompute && this.computeMeshBuilder) {
			// Legacy chunk compute emits one material group (index 0). Keep that
			// optimization only for equivalent single-material opaque palettes;
			// modern explicit GPU modes use their separate record pipeline.
			if (
				this.chunkSize <= 16 &&
				globalMaterials.length === 1 &&
				paletteGeometryData.every(
					(d) =>
						d.category === "solid" &&
						d.isCubic &&
						!d.fluid &&
						d.geometries.every((g: any) => g.category === "solid")
				)
			) {
				try {
					await this.computeMeshBuilder.uploadPaletteData(nextPalette);
				} catch (error) {
					this.releasePaletteBlocks(paletteBlockData);
					throw error;
				}
				checkPalette();
			} else {
				this.useGPUCompute = false;
				this.initializeWorkers();
			}
		}
		this.initializeWorkers();
		{
			try {
				// ORACLE: capture the exact descriptors the wasm mesher receives
				// (category + occlusion flags per blockstate) for the reference mesher.
				if ((window as any).__gpuOracle)
					(window as any).__paletteDescriptors = paletteGeometryData.map((d: any) => ({
						index: d.index,
						category: d.category,
						occlusionFlags: d.occlusionFlags,
						geometries: (d.geometries || []).map((g: any) => ({
							positions: Array.from(g.positions || []),
							normals: Array.from(g.normals || []),
							uvs: Array.from(g.uvs || []),
							indices: Array.from(g.indices || []),
							materialIndex: g.materialIndex,
						})),
					}));
			} catch {}
		}
		// Another concurrent precompute may have published a palette while we awaited models.
		if (this.paletteCache) this.releasePalette();
		this.paletteCache = nextPalette;
		try {
			if (this.shouldPreloadWorkers()) {
				for (const worker of this.workers) this.ensureWorkerPalette(worker);
			}
		} catch (error) {
			this.releasePalette();
			throw error;
		}
	}

	private ensureWorkerPalette(worker: Worker): void {
		if (this.disposed) throw new Error("Mesh builder disposed");
		if (this.workersWithPalette.has(worker)) return;
		const paletteData = this.paletteCache?.paletteGeometryData;
		if (!paletteData) throw new Error("Palette cache not ready");
		// Worker messages are FIFO. Mark the copy only after a successful post.
		worker.postMessage({ type: "updatePalette", paletteData, meshContextId: this.meshContextId });
		this.workersWithPalette.add(worker);
	}

	// Helper to acquire a worker. Rebinds onmessage to THIS builder so that, with a
	// shared pool, responses route back to the builder that borrowed the worker
	// (workers are lent exclusively until returnWorker).
	private async getFreeWorker(): Promise<Worker> {
		if (this.disposed) throw new Error("Mesh builder disposed");
		const bind = (worker: Worker): Worker => {
			this.leasedWorkers.add(worker);
			worker.onmessage = (event: MessageEvent) => this.handleWorkerMessage(worker, event);
			return worker;
		};
		if (!this.sharedWorkers && !this.freeWorkers.length && this.workers.length < this.maxWorkers)
			this.addPrivateWorker();
		if (this.freeWorkers.length > 0) {
			return bind(this.freeWorkers.pop()!);
		}
		// Wait for a worker to become free
		return new Promise<Worker>((resolve, reject) => {
			const acquire = (worker: Worker) => {
				this.workerWaiters.delete(acquire);
				resolve(bind(worker));
			};
			this.workerWaiters.set(acquire, reject);
			this.workerQueue.push(acquire);
		});
	}

	private async buildChunkWithWorker(
		chunkId: string,
		blocks: Int32Array | number[][],
		chunkOrigin: [number, number, number],
		apronBlocks?: Int32Array
	): Promise<{ meshes: any[]; origin: number[] }> {
		if (!blocks.length) return { meshes: [], origin: chunkOrigin };
		this.initializeWorkers();
		const startedAt = performance.now();
		const worker = await this.getFreeWorker();
		if (this.disposed) throw new Error("Mesh builder disposed");
		const waitTime = performance.now() - startedAt;
		if (waitTime > 10) {
			console.warn(
				`[WorkerPool] getFreeWorker took ${waitTime.toFixed(0)}ms (free: ${this.freeWorkers.length}/${this.workers.length}, queue: ${this.workerQueue.length})`
			);
		}
		return new Promise((resolve, reject) => {
			const requestId = this.newWorkerRequestId();
			const flat = blocks instanceof Int32Array ? blocks : null;
			const input = this.useSharedMemory && flat ? this.sharedMemoryPool : null;
			const timeout = setTimeout(() => {
				this.pendingRequests.delete(requestId);
				input?.releaseBuffers(requestId);
				this.returnWorker(worker);
				reject(new Error(`Chunk build timeout for ${chunkId}`));
			}, 30000);
			const cleanup = () => {
				clearTimeout(timeout);
				input?.releaseBuffers(requestId);
			};
			this.pendingRequests.set(requestId, {
				resolve: (result) => {
					cleanup();
					resolve(result);
				},
				reject: (error) => {
					cleanup();
					reject(error);
				},
				worker,
			});
			const message = {
				type: "buildChunk",
				chunkId: requestId,
				chunkOrigin,
				apronBlocks,
				meshContextId: this.meshContextId,
			};
			try {
				this.ensureWorkerPalette(worker);
				if (input && flat) {
					const sharedInputBuffer = input.writeChunkInput(requestId, flat, ...chunkOrigin);
					worker.postMessage({ ...message, sharedInputBuffer });
				} else {
					worker.postMessage({ ...message, blocks }, flat ? [flat.buffer] : []);
				}
			} catch (error) {
				this.pendingRequests.delete(requestId);
				cleanup();
				this.returnWorker(worker);
				reject(error);
			}
		});
	}

	private batchRequest<T>(
		worker: Worker,
		reply: BatchReply,
		timeoutMessage: string,
		send: (id: string) => void
	): Promise<T> {
		if (this.disposed) throw new Error("Mesh builder disposed");
		const id = this.newWorkerRequestId();
		return new Promise<T>((resolve, reject) => {
			const cleanup = () => {
				clearTimeout(timer);
				this.batchRequests.delete(worker);
				if (reply === "chunkAccumulated" && this.useSharedMemory)
					this.sharedMemoryPool?.releaseBuffers(id);
			};
			const fail = (error: unknown) => {
				cleanup();
				reject(error);
			};
			const timer = setTimeout(() => fail(new Error(timeoutMessage)), 30000);
			this.batchRequests.set(worker, {
				id,
				reply,
				resolve: (data) => {
					cleanup();
					resolve(data as T);
				},
				reject: fail,
			});
			try {
				send(id);
			} catch (error) {
				fail(error);
			}
		});
	}

	private batchEngine(worker: Worker) {
		return this.batchRequest<{ engine: "wasm" | "js" }>(
			worker,
			"batchEngine",
			"Batched mesh engine check timeout",
			(chunkId) =>
				worker.postMessage({ type: "getBatchEngine", chunkId, meshContextId: this.meshContextId })
		);
	}

	// A schematic can unload without disposing the shared builder. Never hold
	// worker leases indefinitely if the tab stops receiving animation frames.
	private yieldBetweenBatches(): Promise<void> {
		if (this.disposed) throw new Error("Mesh builder disposed");
		if (
			typeof requestAnimationFrame !== "function" ||
			(typeof document !== "undefined" && document.hidden)
		)
			return Promise.resolve();
		return new Promise<void>((resolve, reject) => {
			const resume = () => {
				this.batchYields.delete(cancel);
				resolve();
			};
			const frame = requestAnimationFrame(() => {
				clearTimeout(timer);
				timer = setTimeout(resume, 0);
			});
			let timer = setTimeout(() => {
				cancelAnimationFrame(frame);
				resume();
			}, 50);
			const cancel = (reason: Error) => {
				cancelAnimationFrame(frame);
				clearTimeout(timer);
				reject(reason);
			};
			this.batchYields.add(cancel);
		});
	}

	private accumulateChunk(worker: Worker, chunkData: BatchChunk): Promise<void> {
		// Convert blocks to Int32Array if needed
		let blocksArray: Int32Array;
		if (chunkData.blocks instanceof Int32Array) {
			blocksArray = chunkData.blocks;
		} else {
			blocksArray = new Int32Array(chunkData.blocks.length * 4);
			for (let i = 0; i < chunkData.blocks.length; i++) {
				const block = chunkData.blocks[i];
				blocksArray[i * 4] = block[0];
				blocksArray[i * 4 + 1] = block[1];
				blocksArray[i * 4 + 2] = block[2];
				blocksArray[i * 4 + 3] = block[3];
			}
		}

		// Calculate origin
		let minX = Infinity,
			minY = Infinity,
			minZ = Infinity;
		for (let i = 0; i < blocksArray.length; i += 4) {
			minX = Math.min(minX, blocksArray[i]);
			minY = Math.min(minY, blocksArray[i + 1]);
			minZ = Math.min(minZ, blocksArray[i + 2]);
		}
		const originX = isFinite(minX) ? minX : 0;
		const originY = isFinite(minY) ? minY : 0;
		const originZ = isFinite(minZ) ? minZ : 0;

		return this.batchRequest(
			worker,
			"chunkAccumulated",
			`Batched chunk build timeout for ${chunkData.chunk_x},${chunkData.chunk_y},${chunkData.chunk_z}`,
			(chunkId) => {
				const message = {
					type: "buildChunkBatched",
					chunkId,
					chunkOrigin: [originX, originY, originZ],
					apronBlocks: chunkData.apronBlocks,
					meshContextId: this.meshContextId,
				};
				if (this.useSharedMemory && this.sharedMemoryPool) {
					const sharedInputBuffer = this.sharedMemoryPool.writeChunkInput(
						chunkId,
						blocksArray,
						originX,
						originY,
						originZ
					);
					worker.postMessage({ ...message, sharedInputBuffer });
				} else {
					worker.postMessage({ ...message, blocks: blocksArray }, [blocksArray.buffer]);
				}
			}
		);
	}

	/** Merge chunks in fixed groups to bound intermediate and final mesh sizes. */
	public async processChunksBatched(
		allChunks: BatchChunk[],
		onProgress?: (processed: number, total: number) => void
	): Promise<THREE.Mesh[]> {
		if (!this.paletteCache?.isReady) {
			throw new Error("Palette cache not ready. Call precomputePaletteGeometries() first.");
		}
		this.initializeWorkers();

		const totalChunks = allChunks.length;
		if (!totalChunks) return [];
		const palette = this.paletteCache;
		const checkPalette = () => {
			if (this.disposed) throw new Error("Mesh builder disposed");
			if (this.paletteCache !== palette) throw new Error("Palette changed during batch");
		};
		const SUB_BATCH_SIZE = 64;
		const MIN_PARALLEL_CHUNKS = 8;
		const meshes: THREE.Mesh[] = [];
		const meshContextId = this.meshContextId;
		let processed = 0;
		let cancelled = false;
		const accumulate = async (worker: Worker, start: number, end: number) => {
			checkPalette();
			worker.postMessage({ type: "startBatch", meshContextId });
			for (let i = start; i < end; i++) {
				checkPalette();
				await this.accumulateChunk(worker, allChunks[i]);
				if (cancelled) return;
				if (this.disposed) throw new Error("Mesh builder disposed");
				processed++;
				onProgress?.(processed, totalChunks);
			}
		};

		const primary = await this.getFreeWorker();
		let helper: Worker | undefined;
		try {
			// Never wait for a second lease or take one from a shared pool.
			// Avoid the extra worker handoff for small groups.
			if (
				!this.sharedWorkers &&
				totalChunks >= MIN_PARALLEL_CHUNKS &&
				(this.freeWorkers.length > 0 || this.workers.length < this.maxWorkers)
			)
				helper = await this.getFreeWorker();

			// The WASM engine is created by updatePalette, before getBatchEngine.
			checkPalette();
			this.ensureWorkerPalette(primary);
			if (helper) this.ensureWorkerPalette(helper);

			// WASM initialization can fail independently per worker. Check both
			// before transferring any inputs so a mismatch can run on the primary.
			if (helper && this.useWasmMeshBuilder) {
				const [a, b] = await Promise.all([this.batchEngine(primary), this.batchEngine(helper)]);
				if (a.engine !== b.engine) {
					this.returnWorker(helper);
					helper = undefined;
				}
			}

			for (let start = 0; start < totalChunks; start += SUB_BATCH_SIZE) {
				const end = Math.min(start + SUB_BATCH_SIZE, totalChunks);
				let tail: ChunkResult[] | undefined;
				if (helper && end - start >= MIN_PARALLEL_CHUNKS) {
					// Contiguous halves keep exactly the same chunk, category and
					// material order regardless of which worker finishes first.
					const secondary = helper;
					const mid = start + Math.ceil((end - start) / 2);
					await Promise.all([accumulate(primary, start, mid), accumulate(secondary, mid, end)]);
					const result = await this.batchRequest<{ chunks: ChunkResult[] }>(
						secondary,
						"batchFinished",
						"Batched mesh finalization timeout",
						(chunkId) => secondary.postMessage({ type: "takeBatch", chunkId, meshContextId })
					);
					tail = result.chunks;
				} else {
					await accumulate(primary, start, end);
				}

				// Transfer the compact half without copying its arrays. Merge once
				// on the primary so only 64 chunks total await a world-space merge.
				const result = await this.batchRequest<ChunkResult>(
					primary,
					"batchFinished",
					"Batched mesh finalization timeout",
					(chunkId) =>
						primary.postMessage(
							{ type: "finishBatch", chunkId, meshContextId, tail },
							tail ? tail.flatMap(resultTransferables) : []
						)
				);
				checkPalette();
				meshes.push(...this.createMeshesFromBatchResult(result));
				if (end < totalChunks) await this.yieldBetweenBatches();
			}
			return meshes;
		} catch (error) {
			cancelled = true;
			// Stop the other half immediately, including its timer and SAB lease.
			for (const worker of [primary, helper]) {
				if (!worker || this.disposed) continue;
				this.batchRequests.get(worker)?.reject(error);
				try {
					worker.postMessage({ type: "cancelBatch", meshContextId });
				} catch {
					// Keep the original error if the worker's transport also failed.
				}
			}
			meshes.forEach((mesh) => mesh.geometry.dispose());
			throw error;
		} finally {
			this.returnWorker(primary);
			if (helper) this.returnWorker(helper);
		}
	}

	/**
	 * Helper to create Three.js meshes from a batch result
	 */
	private createMeshesFromBatchResult(batchResult: any): THREE.Mesh[] {
		const meshes: THREE.Mesh[] = [];

		// ORACLE: canonical hash of this sub-batch's emitted geometry (render-equivalence
		// fixture). Triangles are normalized (translate to block grid, quantize) and sorted,
		// so vertex order differences don't matter but the visible triangle SET must match.
		try {
			const w = window as any;
			if (w.__gpuOracle) w.__meshHashes = w.__meshHashes || [];
			for (const md of w.__gpuOracle ? batchResult.meshes : []) {
				const pos = md.positions,
					idx = md.indices;
				let h = 0x811c9dc5;
				const tris: string[] = [];
				for (let t = 0; t + 2 < idx.length; t += 3) {
					const v = [];
					for (let k = 0; k < 3; k++) {
						const o = idx[t + k] * 3;
						v.push(
							Math.round((pos[o] ?? 0) * 1024) +
								"," +
								Math.round((pos[o + 1] ?? 0) * 1024) +
								"," +
								Math.round((pos[o + 2] ?? 0) * 1024)
						);
					}
					v.sort();
					tris.push(v.join(";"));
				}
				tris.sort();
				for (const t of tris)
					for (let c = 0; c < t.length; c++) {
						h ^= t.charCodeAt(c);
						h = (h * 0x01000193) >>> 0;
					}
				w.__meshHashes.push({ category: md.category, tris: tris.length, hash: h.toString(16) });
				if (w.__gpuOracle) {
					(w.__cpuDump = w.__cpuDump || {})[md.category] = { posArr: pos, idxArr: idx };
				}
			}
		} catch (e) {
			/* oracle must never break the build */
		}

		for (const meshData of batchResult.meshes) {
			// OPTIMIZATION: Sort geometry by material index to minimize draw calls
			// Even within a single mesh, multiple groups cause multiple draw calls
			const optimized = this.optimizeGeometryGroups(meshData);

			const geometry = new THREE.BufferGeometry();

			if (optimized.positions) {
				const posAttr = new THREE.BufferAttribute(optimized.positions, 3);
				geometry.setAttribute("position", posAttr);
			}

			if (optimized.normals) {
				geometry.setAttribute("normal", this.batchNormalAttribute(optimized.normals));
			}

			if (optimized.uvs) {
				const uvAttr = new THREE.BufferAttribute(optimized.uvs, 2);
				geometry.setAttribute("uv", uvAttr);
			}

			if (optimized.indices) {
				geometry.setIndex(new THREE.BufferAttribute(optimized.indices, 1));
			}

			if (optimized.groups) {
				for (const group of optimized.groups) {
					geometry.addGroup(group.start, group.count, group.materialIndex);
				}
			}

			const mesh = new THREE.Mesh(geometry, this.paletteCache!.globalMaterials);
			mesh.name = `batched_${meshData.category}`;

			this.configureMeshForCategory(mesh, meshData.category as keyof ChunkMeshes);
			meshes.push(mesh);
		}

		return meshes;
	}

	private batchNormalAttribute(normals: Int8Array | Float32Array): THREE.BufferAttribute {
		if (!(normals instanceof Int8Array)) return new THREE.BufferAttribute(normals, 3);

		// WebGL and Three's normalized getters both decode these components exactly.
		// Other values can differ from Float32 rounding, and -128 would clamp to -1.
		if (this.schematicRenderer.renderManager?.renderer?.isWebGLRenderer === true) {
			for (let i = 0; i < normals.length; i++) {
				const value = normals[i];
				if (value !== 0 && value !== 127 && value !== -127) {
					return new THREE.BufferAttribute(convertInt8NormalsToFloat32(normals), 3);
				}
			}
			return new THREE.BufferAttribute(normals, 3, true);
		}
		return new THREE.BufferAttribute(convertInt8NormalsToFloat32(normals), 3);
	}

	/**
	 * OPTIMIZATION: Sort geometry data by material index to merge groups
	 * This reduces draw calls from N_blocks to N_materials per mesh
	 */
	private optimizeGeometryGroups(meshData: any): any {
		if (!meshData.groups || meshData.groups.length <= 1) {
			return meshData;
		}

		// Check if already sorted/minimal (heuristic: count groups vs materials)
		// If groups.length is huge but unique materials is small, we need to optimize
		const uniqueMaterials = new Set(meshData.groups.map((g: any) => g.materialIndex)).size;
		if (meshData.groups.length <= uniqueMaterials * 1.5) {
			// Already optimized enough
			return meshData;
		}

		// Prepare new arrays
		const positions = meshData.positions;
		const normals = meshData.normals; // Int8Array usually
		const uvs = meshData.uvs;
		const indices = meshData.indices;

		// const vertexCount = positions.length / 3;
		// const indexCount = indices ? indices.length : vertexCount;

		// We need to reorder everything based on material index
		// 1. Group all existing groups by material index
		const groupsByMaterial = new Map<number, any[]>();
		for (const group of meshData.groups) {
			if (!groupsByMaterial.has(group.materialIndex)) {
				groupsByMaterial.set(group.materialIndex, []);
			}
			groupsByMaterial.get(group.materialIndex)!.push(group);
		}

		// 2. Calculate new size (same as old)
		// const newPositions = new Float32Array(positions.length);
		// const newNormals = normals ? new Float32Array(normals.length) : null;
		// const newUVs = uvs ? new Float32Array(uvs.length) : null;
		// Use same type for indices (Uint16 or Uint32)
		const NewIndexType = indices instanceof Uint16Array ? Uint16Array : Uint32Array;
		const newIndices = indices ? new NewIndexType(indices.length) : null;

		const newGroups: any[] = [];
		let currentIndexOffset = 0;
		const currentVertexOffset = 0; // Only relevant if not using indices (unlikely)

		// 3. Iterate materials and rebuild buffers
		for (const [materialIndex, groups] of groupsByMaterial.entries()) {
			const groupStart = newIndices ? currentIndexOffset : currentVertexOffset;
			let groupCount = 0;

			for (const group of groups) {
				// Copy data for this group
				// Note: Groups refer to INDICES range (start, count)
				// But vertices are not necessarily contiguous for the group!
				// Wait, standard Three.js groups just define a range of the INDEX buffer to render.
				// If the index buffer points to vertices all over the place, that's fine.
				// BUT we want to make the INDEX buffer contiguous for this material.

				if (newIndices && indices) {
					// Copy indices for this group
					// We can copy them directly, but we need to verify if vertices need reordering.
					// If we just reorder indices, that's enough for draw calls!
					// Vertices can stay where they are.
					// Optimization: Just reorder indices.

					const sourceStart = group.start;
					const count = group.count;

					// Copy slice of indices
					const subIndices = indices.subarray(sourceStart, sourceStart + count);
					newIndices.set(subIndices, currentIndexOffset);

					currentIndexOffset += count;
					groupCount += count;
				} else {
					// Non-indexed geometry: we must move vertices.
					// This is rarer but possible.
					// We assume indexed for now as WorldMeshBuilder generates indices.
				}
			}

			newGroups.push({
				start: groupStart,
				count: groupCount,
				materialIndex: materialIndex,
			});
		}

		// If we only reordered indices, we can reuse vertex buffers!
		// This is much faster than moving vertices.
		if (newIndices) {
			return {
				positions: positions, // Unchanged
				normals,
				uvs: uvs, // Unchanged
				indices: newIndices, // REORDERED
				groups: newGroups, // OPTIMIZED
				category: meshData.category,
			};
		}

		// Fallback for non-indexed (should not happen with current builder)
		return meshData;
	}

	public async getChunkGeometries(
		chunkData: {
			blocks: Array<number[]> | Int32Array;
			chunk_x: number;
			chunk_y: number;
			chunk_z: number;
		},
		renderingBounds?: {
			min: THREE.Vector3;
			max: THREE.Vector3;
			enabled?: boolean;
		}
	): Promise<{ geometries: ChunkGeometryData[]; origin: number[] }> {
		const chunkId = `${chunkData.chunk_x},${chunkData.chunk_y},${chunkData.chunk_z}`;

		if (!this.paletteCache?.isReady) {
			throw new Error("Palette cache not ready. Call precomputePaletteGeometries() first.");
		}

		if (chunkData.blocks.length === 0) return { geometries: [], origin: [0, 0, 0] };

		// Filter blocks based on bounds
		let blocksToProcess = chunkData.blocks;
		const skipBoundsCheck = !renderingBounds?.enabled;

		if (!skipBoundsCheck) {
			if (chunkData.blocks instanceof Int32Array) {
				const filtered: number[] = [];
				const blocks = chunkData.blocks;
				for (let i = 0; i < blocks.length; i += 4) {
					const x = blocks[i];
					const y = blocks[i + 1];
					const z = blocks[i + 2];
					if (
						x >= renderingBounds!.min.x &&
						x < renderingBounds!.max.x &&
						y >= renderingBounds!.min.y &&
						y < renderingBounds!.max.y &&
						z >= renderingBounds!.min.z &&
						z < renderingBounds!.max.z
					) {
						filtered.push(x, y, z, blocks[i + 3]);
					}
				}
				blocksToProcess = new Int32Array(filtered);
			} else {
				blocksToProcess = chunkData.blocks.filter((block) => {
					const [x, y, z] = block;
					return (
						x >= renderingBounds!.min.x &&
						x < renderingBounds!.max.x &&
						y >= renderingBounds!.min.y &&
						y < renderingBounds!.max.y &&
						z >= renderingBounds!.min.z &&
						z < renderingBounds!.max.z
					);
				});
			}
		}

		if (blocksToProcess.length === 0) return { geometries: [], origin: [0, 0, 0] };

		const originX = chunkData.chunk_x * this.chunkSize;
		const originY = chunkData.chunk_y * this.chunkSize;
		const originZ = chunkData.chunk_z * this.chunkSize;

		// GPU Compute path
		if (this.useGPUCompute && this.computeMeshBuilder?.isReady) {
			try {
				const gpuResult = await this.computeMeshBuilder.buildChunk(
					blocksToProcess as Int32Array,
					[originX, originY, originZ],
					chunkId
				);

				if (gpuResult) {
					return {
						geometries: gpuResult.geometries,
						origin: gpuResult.origin,
					};
				}
			} catch (error) {
				console.warn("[WorldMeshBuilder] GPU compute failed, falling back to workers:", error);
				// Fall through to worker path
			}
		}

		try {
			const workerResult = await this.buildChunkWithWorker(chunkId, blocksToProcess, [
				originX,
				originY,
				originZ,
			]);
			return {
				geometries: workerResult.meshes as ChunkGeometryData[],
				origin: workerResult.origin || [originX, originY, originZ],
			};
		} catch (error) {
			console.error("Error building chunk geometry:", error);
			return { geometries: [], origin: [0, 0, 0] };
		}
	}

	/**
	 * Render sign block entities as standalone meshes, independent of the build mode.
	 *
	 * The `batched` and `instanced` build paths don't process block entities at all,
	 * and even the chunk path's tile-entity handling lacks the blockstate properties
	 * (facing/rotation) signs need. Signs require BOTH per-instance NBT (the text) and
	 * the blockstate (orientation), so we render them here once per schematic build and
	 * the caller adds the results to the schematic group. The greedy/palette paths emit
	 * nothing for signs (cubane returns empty when called without NBT), so there's no
	 * doubling.
	 */
	public async buildSignMeshes(
		schematicObject: SchematicObject,
		{
			beforeBake,
			isCancelled,
		}: { beforeBake?: () => Promise<void>; isCancelled?: () => boolean } = {}
	): Promise<THREE.Object3D[]> {
		const schematic = schematicObject.schematicWrapper;
		const signId = (id: string) => typeof id === "string" && id.toLowerCase().endsWith("sign");
		const blocks = new SchematicBlocks(schematic);
		// Locate signs through the block grid: converting every block entity
		// (hopper and chest inventories included) took half a second on large builds.
		const isSign = fluidPaletteStates(blocks.palette).map((state) =>
			/(?:^|[:_])sign$/.test(state.split("[", 1)[0])
		);
		if (!isSign.some(Boolean)) return [];
		const bounds = schematicObject.getMeshRenderingBounds();
		const signs = new Map<string, [number, number, number]>();
		const iterator = blocks.create_lazy_chunk_iterator(32, 32, 32, "bottom_up", 0, 0, 0, bounds);
		try {
			while (iterator.has_next()) {
				const indexed = iterator.next()?.blocks;
				if (!indexed?.length) continue;
				forEachIndexedBlock(indexed, (x, y, z, index) => {
					if (isSign[index]) signs.set(`${x},${y},${z}`, [x, y, z]);
				});
			}
		} finally {
			iterator.free();
		}

		const out: THREE.Object3D[] = [];

		for (const [key, pos] of signs) {
			if (isCancelled?.()) break;
			if (schematicObject.hiddenCells?.has(key)) continue;
			if (
				bounds?.enabled &&
				(pos[0] < bounds.min.x ||
					pos[0] >= bounds.max.x ||
					pos[1] < bounds.min.y ||
					pos[1] >= bounds.max.y ||
					pos[2] < bounds.min.z ||
					pos[2] >= bounds.max.z)
			)
				continue;

			const blockString = blocks.readState(pos[0], pos[1], pos[2]);
			const name = blockString?.split("[", 1)[0];
			if (!blockString || !name || !/(?:^|[:_])sign$/.test(name)) continue;
			const entity = blocks.readBlockEntity(...pos, signId);
			if (!entity) continue;
			const nbt = entity.nbt || entity;
			if (beforeBake) {
				await beforeBake();
				beforeBake = undefined;
				if (isCancelled?.()) break;
			}

			try {
				const mesh = await this.cubane.getBlockMesh(blockString, "plains", false, nbt);
				if (!mesh) continue;
				// cubane builds block geometry centred on the integer coordinate (c/16 - 0.5),
				// so the sign (already centred [-0.5,0.5]) goes straight at the block position
				// to line up with the surrounding blocks.
				const off = mesh.position.clone();
				mesh.position.set(pos[0] + off.x, pos[1] + off.y, pos[2] + off.z);
				mesh.name = `sign_${name}_${pos[0]}_${pos[1]}_${pos[2]}`;
				out.push(mesh);
			} catch (e) {
				console.warn("[WorldMeshBuilder] sign build failed", blockString, e);
			}
		}

		return isCancelled?.() ? out : atlasSigns(out);
	}

	public async getChunkMesh(
		chunkData: {
			blocks: Array<number[]> | Int32Array;
			chunk_x: number;
			chunk_y: number;
			chunk_z: number;
			// Neighbouring chunks' boundary blocks for cross-chunk face culling (occlusion only).
			apronBlocks?: Int32Array;
		},
		schematicObject: SchematicObject,
		renderingBounds?: {
			min: THREE.Vector3;
			max: THREE.Vector3;
			enabled?: boolean;
		},
		preFilteredEntities?: any[] // Optimization: entities already filtered by WASM
	): Promise<THREE.Object3D[]> {
		const chunkId = `${chunkData.chunk_x},${chunkData.chunk_y},${chunkData.chunk_z}`;

		if (!this.paletteCache?.isReady) {
			throw new Error("Palette cache not ready. Call precomputePaletteGeometries() first.");
		}

		if (chunkData.blocks.length === 0) return [];

		// Filter blocks based on bounds
		let blocksToProcess = chunkData.blocks;
		// Optimization: Skip main-thread filtering if bounds are disabled or cover full chunk
		const skipBoundsCheck = !renderingBounds?.enabled;

		if (!skipBoundsCheck) {
			if (chunkData.blocks instanceof Int32Array) {
				const filtered: number[] = [];
				const blocks = chunkData.blocks;
				for (let i = 0; i < blocks.length; i += 4) {
					const x = blocks[i];
					const y = blocks[i + 1];
					const z = blocks[i + 2];
					if (
						x >= renderingBounds!.min.x &&
						x < renderingBounds!.max.x &&
						y >= renderingBounds!.min.y &&
						y < renderingBounds!.max.y &&
						z >= renderingBounds!.min.z &&
						z < renderingBounds!.max.z
					) {
						filtered.push(x, y, z, blocks[i + 3]);
					}
				}
				blocksToProcess = new Int32Array(filtered);
			} else {
				blocksToProcess = chunkData.blocks.filter((block) => {
					const [x, y, z] = block;
					return (
						x >= renderingBounds!.min.x &&
						x < renderingBounds!.max.x &&
						y >= renderingBounds!.min.y &&
						y < renderingBounds!.max.y &&
						z >= renderingBounds!.min.z &&
						z < renderingBounds!.max.z
					);
				});
			}
		}

		const visibleCell = (x: number, y: number, z: number) =>
			(!schematicObject.hiddenCells?.size || !schematicObject.hiddenCells.has(`${x},${y},${z}`)) &&
			(!renderingBounds?.enabled ||
				(x >= renderingBounds.min.x &&
					x < renderingBounds.max.x &&
					y >= renderingBounds.min.y &&
					y < renderingBounds.max.y &&
					z >= renderingBounds.min.z &&
					z < renderingBounds.max.z));
		const filterFlat = (blocks: Int32Array) => {
			const out: number[] = [];
			for (let i = 0; i < blocks.length; i += 4) {
				if (visibleCell(blocks[i], blocks[i + 1], blocks[i + 2]))
					out.push(blocks[i], blocks[i + 1], blocks[i + 2], blocks[i + 3]);
			}
			return new Int32Array(out);
		};
		if (schematicObject.hiddenCells?.size) {
			blocksToProcess =
				blocksToProcess instanceof Int32Array
					? filterFlat(blocksToProcess)
					: blocksToProcess.filter(([x, y, z]) => visibleCell(x, y, z));
		}
		const apronBlocks =
			chunkData.apronBlocks && (renderingBounds?.enabled || schematicObject.hiddenCells?.size)
				? filterFlat(chunkData.apronBlocks)
				: chunkData.apronBlocks;
		if (blocksToProcess.length === 0) return [];

		// Identify tile entities separately - Optimized
		const tileEntityBlocks: any[] = [];
		// Optimization: Pass all blocks to worker directly. Worker filters invisible blocks.
		const workerBlocks = blocksToProcess;

		// Use cached map from SchematicObject instead of fetching all entities every chunk
		// If preFilteredEntities is provided (WASM optimized path), use that directly

		if (preFilteredEntities) {
			for (const entity of preFilteredEntities) {
				// With WASM getChunkData, we get entity ID but not the full block state string.
				// However, the block at this position determines the visual appearance.
				// We need to query the block state to handle rotation/variants properly.

				// Note: entity.position from getChunkData is [x, y, z]
				const pos = entity.position; // [x, y, z]
				if (!visibleCell(pos[0], pos[1], pos[2])) continue;

				// Bounds checking is already done by WASM, but double check against renderingBounds if needed
				// (WASM getChunkData cuts by chunk, but renderingBounds might be tighter)
				if (renderingBounds?.enabled) {
					if (
						pos[0] < renderingBounds.min.x ||
						pos[0] >= renderingBounds.max.x ||
						pos[1] < renderingBounds.min.y ||
						pos[1] >= renderingBounds.max.y ||
						pos[2] < renderingBounds.min.z ||
						pos[2] >= renderingBounds.max.z
					) {
						continue;
					}
				}

				const blockName = schematicObject.schematicWrapper.get_block(pos[0], pos[1], pos[2]);

				if (
					// Signs are handled by the mode-independent buildSignMeshes pass.
					blockName &&
					(blockName.includes("chest") || blockName.includes("banner"))
				) {
					tileEntityBlocks.push({
						x: pos[0],
						y: pos[1],
						z: pos[2],
						paletteIndex: -1,
						blockName: blockName,
						nbtData: entity, // The entity structure from WASM is compatible enough or we use it as is
					});
				}
			}
		} else {
			// Fallback: JS-side filtering using cached spatial index
			const blockEntityMap = schematicObject.getBlockEntitiesMap(true);

			// Only scan for entities if map is not empty and reasonably sized
			// For very large entity maps, skip to avoid O(E*C) complexity
			if (blockEntityMap.size > 0 && blockEntityMap.size < 10000) {
				// Use spatial cache if available, otherwise build it once
				let spatialCache = (schematicObject as any)._entitySpatialCache as
					| Map<string, any[]>
					| undefined;

				if (!spatialCache) {
					spatialCache = new Map<string, any[]>();
					for (const [, entity] of blockEntityMap) {
						const pos = entity.position;
						const chunkKey = `${Math.floor(pos[0] / this.chunkSize)},${Math.floor(pos[1] / this.chunkSize)},${Math.floor(pos[2] / this.chunkSize)}`;
						if (!spatialCache.has(chunkKey)) {
							spatialCache.set(chunkKey, []);
						}
						spatialCache.get(chunkKey)!.push(entity);
					}
					(schematicObject as any)._entitySpatialCache = spatialCache;
				}

				// O(1) lookup for this chunk's entities
				const chunkKey = `${chunkData.chunk_x},${chunkData.chunk_y},${chunkData.chunk_z}`;
				const chunkEntities = spatialCache.get(chunkKey);

				if (chunkEntities && chunkEntities.length > 0) {
					for (const entity of chunkEntities) {
						const pos = entity.position;
						if (!visibleCell(pos[0], pos[1], pos[2])) continue;
						const blockName = schematicObject.schematicWrapper.get_block(pos[0], pos[1], pos[2]);

						if (
							// Signs are handled by the mode-independent buildSignMeshes pass.
							blockName &&
							(blockName.includes("chest") || blockName.includes("banner"))
						) {
							tileEntityBlocks.push({
								x: pos[0],
								y: pos[1],
								z: pos[2],
								paletteIndex: -1,
								blockName: blockName,
								nbtData: entity,
							});
						}
					}
				}
			}
		}

		// Determine chunk origin
		const originX = chunkData.chunk_x * this.chunkSize;
		const originY = chunkData.chunk_y * this.chunkSize;
		const originZ = chunkData.chunk_z * this.chunkSize;

		const resultMeshes: THREE.Object3D[] = [];

		// TIMING: Track operation timings
		const timings = {
			workerDispatch: 0,
			bufferGeometry: 0,
			tileEntities: 0,
		};
		let timingStart = performance.now();

		// Try GPU compute first, then fall back to workers
		let buildResult: { meshes: any[]; origin: number[] } | null = null;

		// GPU Compute path
		if (this.useGPUCompute && this.computeMeshBuilder?.isReady && !apronBlocks?.length) {
			try {
				const gpuResult = await this.computeMeshBuilder.buildChunk(
					workerBlocks as Int32Array,
					[originX, originY, originZ],
					chunkId
				);

				if (gpuResult) {
					buildResult = {
						meshes: gpuResult.geometries,
						origin: gpuResult.origin,
					};
				}
			} catch (error) {
				console.warn("[WorldMeshBuilder] GPU compute failed, falling back to workers:", error);
				// Fall through to worker path
			}
		}

		if (!buildResult) {
			buildResult = await this.buildChunkWithWorker(
				chunkId,
				workerBlocks,
				[originX, originY, originZ],
				apronBlocks
			);
		}
		timings.workerDispatch = performance.now() - timingStart;
		timingStart = performance.now();

		try {
			// Process build result (same for GPU and worker)
			const workerResult = buildResult;

			if (!workerResult) {
				console.warn("[WorldMeshBuilder] No build result available");
				return resultMeshes;
			}

			// Reconstruct meshes from worker buffers
			if (workerResult.meshes) {
				for (const meshData of workerResult.meshes) {
					const geometry = new THREE.BufferGeometry();

					// Handle quantized positions
					// Worker sends Int16Array, we load it as BufferAttribute
					if (meshData.positions) {
						// BufferAttribute(array, itemSize, normalized)
						// Int16Array with normalized=false sends raw integer values to shader, which are cast to float
						const posAttr = new THREE.BufferAttribute(meshData.positions, 3, false);
						geometry.setAttribute("position", posAttr);
					}

					if (meshData.normals) {
						// Convert Int8 normals to Float32 for WebGPU compatibility
						const float32Normals = convertInt8NormalsToFloat32(meshData.normals);
						const normAttr = new THREE.BufferAttribute(float32Normals, 3);
						geometry.setAttribute("normal", normAttr);
					}

					if (meshData.uvs) {
						// Float32Array for UVs to support tiling > 1.0
						const uvAttr = new THREE.BufferAttribute(meshData.uvs, 2);
						geometry.setAttribute("uv", uvAttr);
					}

					if (meshData.indices) {
						geometry.setIndex(new THREE.BufferAttribute(meshData.indices, 1));
					}

					// Groups
					if (meshData.groups) {
						for (const group of meshData.groups) {
							geometry.addGroup(group.start, group.count, group.materialIndex);
						}
					}

					const mesh = new THREE.Mesh(geometry, this.paletteCache.globalMaterials);
					mesh.name = `${meshData.category}_chunk`;

					// Apply de-quantization scale for position
					// 1.0 / POSITION_SCALE
					const scale = meshData.positions instanceof Int16Array ? 1.0 / POSITION_SCALE : 1;
					mesh.scale.setScalar(scale);

					// Apply chunk origin offset
					// The worker produces geometry relative to this origin
					if (workerResult.origin) {
						mesh.position.set(
							workerResult.origin[0],
							workerResult.origin[1],
							workerResult.origin[2]
						);
					}

					this.configureMeshForCategory(mesh, meshData.category as keyof ChunkMeshes);
					resultMeshes.push(mesh);
				}
			}
			timings.bufferGeometry = performance.now() - timingStart;
			timingStart = performance.now();

			// Process tile entities (Main Thread)
			if (tileEntityBlocks.length > 0) {
				// const palette = this.paletteCache.palette; // Not needed if we use blockName
				for (const tileBlock of tileEntityBlocks) {
					const { x, y, z, paletteIndex, blockName, nbtData } = tileBlock;

					// If we have direct blockName, use it. Otherwise look up via paletteIndex (legacy path)
					let blockString = "";
					if (blockName) {
						blockString = blockName;
						// Note: We might need properties. get_block returns just name?
						// get_block returns full state string "minecraft:chest[facing=north]" usually?
						// Actually nucleation get_block returns just name or state?
						// Let's assume we might need to fetch full state if get_block returns only "minecraft:chest"

						// Optimization: If needed, we can assume 'blockName' from the loop above is sufficient
						// or fetch properties if missing.
					} else if (paletteIndex >= 0) {
						const blockState = this.paletteCache.palette[paletteIndex];
						blockString = this.createBlockStringFromPaletteEntry(blockState);
					}

					if (blockString) {
						try {
							// const blockString = this.createBlockStringFromPaletteEntry(blockState);
							const customMesh = await this.cubane.getBlockMesh(
								blockString,
								"plains",
								false,
								nbtData.nbt || nbtData
							);
							if (customMesh) {
								const currentOffset = customMesh.position.clone();
								customMesh.position.set(
									x + currentOffset.x,
									y + currentOffset.y,
									z + currentOffset.z
								);
								customMesh.name = `tile_entity_${blockString}_${x}_${y}_${z}`;
								resultMeshes.push(customMesh);
							}
						} catch (e) {
							console.warn("Tile entity error", e);
						}
					}
				}
			}
			timings.tileEntities = performance.now() - timingStart;
		} catch (error) {
			console.error("Error building chunk mesh:", error);
		}

		// Log detailed timing every 10 chunks
		if (!this._timingStats) {
			this._timingStats = {
				count: 0,
				worker: 0,
				buffer: 0,
				tile: 0,
				maxWorker: 0,
				maxBuffer: 0,
				maxTile: 0,
			};
		}
		this._timingStats.count++;
		this._timingStats.worker += timings.workerDispatch;
		this._timingStats.buffer += timings.bufferGeometry;
		this._timingStats.tile += timings.tileEntities;
		this._timingStats.maxWorker = Math.max(this._timingStats.maxWorker, timings.workerDispatch);
		this._timingStats.maxBuffer = Math.max(this._timingStats.maxBuffer, timings.bufferGeometry);
		this._timingStats.maxTile = Math.max(this._timingStats.maxTile, timings.tileEntities);

		if (this._timingStats.count % 10 === 0) {
			const n = this._timingStats.count;
			console.log(
				`[ChunkTiming n=${n}] avg: worker=${(this._timingStats.worker / n).toFixed(1)}ms, buffer=${(this._timingStats.buffer / n).toFixed(1)}ms, tile=${(this._timingStats.tile / n).toFixed(1)}ms | max: w=${this._timingStats.maxWorker.toFixed(0)}, b=${this._timingStats.maxBuffer.toFixed(0)}, t=${this._timingStats.maxTile.toFixed(0)}`
			);
		}

		return resultMeshes;
	}

	// Helper methods...
	private createBlockStringFromPaletteEntry(blockState: any): string {
		let blockString = blockState.name || "minecraft:stone";
		if (!blockString.includes(":")) blockString = `minecraft:${blockString}`;

		if (blockState.properties && Object.keys(blockState.properties).length > 0) {
			const props = Object.entries(blockState.properties)
				.map(([k, v]) => `${k}=${v}`)
				.join(",");
			blockString += `[${props}]`;
		}
		return blockString;
	}

	private getMaterialCategory(material: THREE.Material): keyof ChunkMeshes {
		if (material.userData.isWater) return "water";
		if (material.transparent || material.opacity < 1) return "transparent";
		if (material.alphaTest > 0) return "cutout";
		return "solid";
	}

	private configureMeshForCategory(mesh: THREE.Mesh, category: keyof ChunkMeshes): void {
		mesh.castShadow = true;
		mesh.receiveShadow = true;
		mesh.frustumCulled = true;

		// Optimization: Material properties are now handled in precomputePaletteGeometries via MaterialRegistry keys.
		// We only set mesh-level properties here.
		switch (category) {
			case "emissive":
				mesh.renderOrder = 1;
				break;
			case "redstone":
				mesh.userData.isDynamic = true;
				break;
		}
	}

	public extractAllMeshData(rootCubaneObject: THREE.Object3D): ProcessedBlockGeometry[] {
		const allMeshData: ProcessedBlockGeometry[] = [];
		rootCubaneObject.updateMatrixWorld(true);
		const inverseRoot = rootCubaneObject.matrixWorld.clone().invert();

		rootCubaneObject.traverseVisible((child) => {
			if (child instanceof THREE.Mesh && child.geometry && child.material && child.visible) {
				const matrixRelativeToRoot = inverseRoot.clone().multiply(child.matrixWorld);
				const source = child.geometry as THREE.BufferGeometry;
				if (!source.attributes.position?.count) return;
				const indexCount = source.index?.count ?? source.attributes.position.count;
				const rangeStart = Math.max(0, source.drawRange.start);
				const rangeEnd = Math.min(indexCount, rangeStart + source.drawRange.count);
				const emit = (material: THREE.Material, start: number, end: number) => {
					if (!material || !(material instanceof THREE.Material) || end <= start) return;
					let geometry: THREE.BufferGeometry;
					if (start === 0 && end === indexCount) {
						geometry = source.clone();
						if (!geometry.index) geometry.setIndex(Array.from({ length: indexCount }, (_, i) => i));
					} else {
						// Compact only vertices used by the material's index range.
						geometry = new THREE.BufferGeometry();
						const vertices: number[] = [];
						const remap = new Map<number, number>();
						const indices: number[] = [];
						for (let i = start; i < end; i++) {
							const old = source.index ? source.index.getX(i) : i;
							let next = remap.get(old);
							if (next === undefined) {
								next = vertices.length;
								remap.set(old, next);
								vertices.push(old);
							}
							indices.push(next);
						}
						for (const [name, attr] of Object.entries(source.attributes)) {
							// Palette geometry is float attributes; use getComponent to also
							// deinterleave normalized attributes of imported entity models.
							const array = new Float32Array(vertices.length * attr.itemSize);
							for (let i = 0; i < vertices.length; i++)
								for (let c = 0; c < attr.itemSize; c++)
									array[i * attr.itemSize + c] = attr.getComponent(vertices[i], c);
							geometry.setAttribute(name, new THREE.BufferAttribute(array, attr.itemSize));
						}
						geometry.setIndex(indices);
					}
					geometry.clearGroups();
					geometry.setDrawRange(0, Infinity);
					geometry.applyMatrix4(matrixRelativeToRoot);
					allMeshData.push({ geometry, material });
				};
				if (Array.isArray(child.material)) {
					for (const group of source.groups)
						emit(
							child.material[group.materialIndex ?? 0],
							Math.max(rangeStart, group.start),
							Math.min(rangeEnd, group.start + group.count)
						);
				} else emit(child.material, rangeStart, rangeEnd);
			}
		});
		return allMeshData;
	}

	private createFallbackObject3D(blockString: string): THREE.Object3D {
		const mesh = new THREE.Mesh(
			new THREE.BoxGeometry(0.7, 0.7, 0.7),
			new THREE.MeshBasicMaterial({
				color: 0xee00ee,
				wireframe: true,
				name: `fallback-mat-${blockString}`,
			})
		);
		mesh.name = `fallback-mesh-${blockString}`;
		const group = new THREE.Group();
		group.add(mesh);
		group.name = `fallback-object-${blockString}`;
		return group;
	}

	public getPaletteStats() {
		return {
			isReady: this.paletteCache?.isReady || false,
			paletteSize: this.paletteCache?.blockData.length || 0,
			uniqueMaterials: this.paletteCache?.globalMaterials.length || 0,
			memoryEstimate:
				this.paletteCache?.blockData.reduce((total, blockData) => {
					return (
						total +
						blockData.materialGroups.reduce((subtotal, group) => {
							return subtotal + (group.baseGeometry.attributes.position?.count || 0) * 3 * 4;
						}, 0)
					);
				}, 0) || 0,
		};
	}

	public enableInstancedRendering(group: THREE.Group, merged: boolean = false): void {
		this.useInstancedRendering = true;
		this.instancedRenderer = new InstancedBlockRenderer(group, this.paletteCache);

		if (merged) {
			this.instancedRenderer.initializeInstancedMeshesMerged();
		} else {
			this.instancedRenderer.initializeInstancedMeshes();
		}
	}

	public disableInstancedRendering(): void {
		this.useInstancedRendering = false;
		if (this.instancedRenderer) {
			this.instancedRenderer.disposeInstancedMeshes();
			this.instancedRenderer = null;
		}
	}

	public async renderSchematicInstanced(schematicObject: SchematicObject): Promise<void> {
		if (!this.useInstancedRendering || !this.instancedRenderer) {
			throw new Error("Instanced rendering not enabled. Call enableInstancedRendering() first.");
		}

		const schematic = schematicObject.schematicWrapper;

		const source = new SchematicBlocks(schematic);

		const allBlocks: Array<{
			x: number;
			y: number;
			z: number;
			paletteIndex: number;
		}> = [];

		const renderingBounds = schematicObject.getMeshRenderingBounds();
		source.forEachBlock(
			(x, y, z, paletteIndex) => {
				if (schematicObject.hiddenCells?.has(`${x},${y},${z}`)) return;
				if (
					renderingBounds?.enabled &&
					(x < renderingBounds.min.x ||
						x >= renderingBounds.max.x ||
						y < renderingBounds.min.y ||
						y >= renderingBounds.max.y ||
						z < renderingBounds.min.z ||
						z >= renderingBounds.max.z)
				)
					return;
				allBlocks.push({ x, y, z, paletteIndex });
			},
			source,
			renderingBounds
		);

		this.instancedRenderer.renderBlocksInstanced(allBlocks);
	}

	public dispose(): void {
		if (this.disposed) return;
		this.disposed = true;
		const disposed = new Error("Mesh builder disposed");
		// Remove only this builder's waiters from the shared queue.
		for (const [acquire, reject] of this.workerWaiters) {
			const index = this.workerQueue.indexOf(acquire);
			if (index >= 0) this.workerQueue.splice(index, 1);
			reject(disposed);
		}
		this.workerWaiters.clear();
		// Reject any pending requests before destroying workers
		this.pendingRequests.forEach((request) => request.reject(disposed));
		this.pendingRequests.clear();
		for (const request of this.batchRequests.values()) request.reject(disposed);
		for (const cancel of this.batchYields) cancel(disposed);
		this.batchYields.clear();

		if (this.paletteCache) this.invalidateCache();

		// Dispose GPU compute resources
		if (this.computeMeshBuilder) {
			this.computeMeshBuilder.dispose();
			this.computeMeshBuilder = null;
		}
		this.useGPUCompute = false;
		this.gpuInitPromise = null;

		// Terminate workers only if we own them. A shared-context pool is owned by
		// the context (and terminated when it disposes), so a context-backed builder
		// must not terminate workers still used by sibling renderers.
		if (!this.sharedWorkers) {
			this.workers.forEach((w) => w.terminate());
		} else {
			// Run context cleanup after earlier messages and before handing the
			// worker to a sibling. Replies already in flight are context-tagged.
			for (const worker of this.workers) this.releaseWorkerContext(worker);
			for (const worker of this.leasedWorkers) this.returnWorker(worker);
		}
		this.leasedWorkers.clear();
		this.workers = [];
		this.freeWorkers = [];
		this.workerQueue = [];

		console.log("[WorldMeshBuilder] Disposed palette cache, GPU compute, and workers.");
		console.log("[WorldMeshBuilder] dispose() called from:", new Error().stack);
	}
}
