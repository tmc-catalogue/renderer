import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as THREE from "three";
import type { SchematicRenderer } from "./SchematicRenderer";
import type { SchematicRendererContext } from "./SchematicRendererContext";
import type { Cubane } from "./cubane";
import type { ChunkMeshes } from "./types";

const { postMessage, started, MockWorker } = vi.hoisted(() => {
	const postMessage = vi.fn();
	const started = vi.fn();
	class MockWorker {
		postMessage = postMessage;
		terminate = vi.fn();
		constructor() {
			started(this);
		}
	}
	return { postMessage, started, MockWorker };
});
vi.mock("nucleation", () => ({ default: vi.fn(), SchematicWrapper: class {} }));
vi.mock("./workers/MeshBuilder.worker?worker&inline", () => ({ default: MockWorker }));
vi.mock("./workers/MeshBuilderWasm.worker?worker&inline", () => ({ default: MockWorker }));
import { WorldMeshBuilder } from "./WorldMeshBuilder";
import { MaterialRegistry } from "./MaterialRegistry";
import { buildChestBlockMesh } from "./meshing/ChestModels";
import { AssetLoader } from "./cubane/AssetLoader";
import { MeshBuilderWorkerRuntime } from "./workers/MeshBuilderWorkerRuntime";
import { getSharedMemoryPool } from "./workers/SharedMemoryManager";
import * as paletteCache from "./meshing/PaletteCache";

interface PaletteDescriptor {
	index: number;
	category: keyof ChunkMeshes;
	occlusionFlags: number;
	fluid?: "water" | "lava";
	geometries: Array<{
		positions: Float32Array;
		indices: Uint16Array | Uint32Array;
		category: keyof ChunkMeshes;
		fluid?: "water" | "lava";
	}>;
}

const builders: WorldMeshBuilder[] = [];
const models: THREE.Object3D[] = [];

// Run the real constructor; mock only asset loading and worker transport.
function createBuilder(
	getBlockMesh: (state: string) => Promise<THREE.Object3D>,
	maxWorkers = 1,
	wasm = false,
	options: SchematicRenderer["options"] = {},
	assets = { getResourcePackHash: () => "", getResourceGeneration: () => 0 }
) {
	options.gpuComputeOptions = { enabled: false };
	options.wasmMeshBuilderOptions = { enabled: wasm, maxWorkers };
	const builder = new WorldMeshBuilder(
		{ options } as SchematicRenderer,
		{
			getBlockMesh,
			getBlockOptimizationData: async () => null,
			getAssetLoader: () => assets,
		} as unknown as Cubane
	);
	builders.push(builder);
	return builder;
}

function box(materialOptions: THREE.MeshBasicMaterialParameters = {}) {
	const mesh = new THREE.Mesh(
		new THREE.BoxGeometry(),
		new THREE.MeshBasicMaterial(materialOptions)
	);
	models.push(mesh);
	return mesh;
}

function withFluid(host: THREE.Mesh, fluid: "water" | "lava" = "water") {
	const liquid = box({ transparent: true, opacity: 0.6 });
	liquid.material.userData[fluid === "water" ? "isWater" : "isLava"] = true;
	const root = new THREE.Group();
	root.add(host, liquid);
	return root;
}

// Inspect the payload that actually reaches the mesher, not private builder fields.
function paletteSentToWorker(): PaletteDescriptor[] {
	expect(postMessage).toHaveBeenCalled();
	const message = postMessage.mock.lastCall?.[0];
	expect(message).toMatchObject({ type: "updatePalette", meshContextId: expect.any(String) });
	return message.paletteData;
}

beforeEach(() => {
	postMessage.mockReset();
	started.mockClear();
	vi.spyOn(console, "log").mockImplementation(() => {});
	vi.spyOn(console, "warn").mockImplementation(() => {});
});

afterEach(() => {
	// Palette processing catches exceptions; do not mistake a failed extraction for an empty model.
	const warnings = vi.mocked(console.warn).mock.calls.slice();
	builders.splice(0).forEach((builder) => builder.dispose());
	models.splice(0).forEach((root) => {
		root.traverse((child) => {
			if (!(child instanceof THREE.Mesh)) return;
			child.geometry.dispose();
			const materials = Array.isArray(child.material) ? child.material : [child.material];
			materials.forEach((material) => material.dispose());
		});
	});
	MaterialRegistry.clear();
	vi.restoreAllMocks();
	expect(warnings).toEqual([]);
});

describe("shared mesh worker lifetime", () => {
	function sharedBuilders(useSharedMemory = true) {
		vi.spyOn(performance, "now").mockReturnValue(0);
		vi.spyOn(console, "error").mockImplementation(() => {});
		vi.spyOn(getSharedMemoryPool(), "usingSharedMemory").mockReturnValue(useSharedMemory);
		const transport = {
			postMessage: vi.fn(),
			terminate: vi.fn(),
			onmessage: null as Worker["onmessage"],
		};
		const worker = transport as unknown as Worker;
		const context = {
			getSharedWorkers: () => [worker],
			sharedFreeWorkers: [worker],
			sharedWorkerQueue: [] as Array<(worker: Worker) => void>,
		} as unknown as SchematicRendererContext;
		const create = () => {
			const builder = new WorldMeshBuilder(
				{
					options: {
						context,
						meshBuildingMode: "gpu-pull",
						gpuComputeOptions: { enabled: false },
						// A sibling already created the shared pool with just one worker.
						wasmMeshBuilderOptions: { enabled: true, maxWorkers: 4 },
					},
				} as SchematicRenderer,
				{
					getAssetLoader: () => ({ getResourcePackHash: () => "", getResourceGeneration: () => 0 }),
				} as unknown as Cubane
			);
			builders.push(builder);
			return builder;
		};
		const reply = (data: unknown) => worker.onmessage?.call(worker, { data } as MessageEvent);
		const chunk = () => ({
			chunk_x: 0,
			chunk_y: 0,
			chunk_z: 0,
			blocks: Int32Array.of(0, 0, 0, 1),
		});
		const requests = (type: string) =>
			transport.postMessage.mock.calls.map(([message]) => message).filter((m) => m.type === type);
		return { create, context, transport, reply, chunk, requests };
	}

	it.each([true, false])(
		"cancels active and queued requests (shared memory: %s)",
		async (shared) => {
			const { create, context, transport, reply, chunk, requests } = sharedBuilders(shared);
			const old = create();
			const next = create();
			await Promise.all([
				old.precomputePaletteGeometries([]),
				next.precomputePaletteGeometries([]),
			]);
			const released = vi.spyOn(getSharedMemoryPool(), "releaseBuffers");
			const active = old.getChunkGeometries(chunk());
			const queued = old.getChunkGeometries(chunk());
			const sibling = next.getChunkGeometries(chunk());
			await vi.waitFor(() => expect(requests("buildChunk")).toHaveLength(1));
			expect(started).not.toHaveBeenCalled();
			expect(context.sharedWorkerQueue).toHaveLength(2);

			old.dispose();
			await vi.waitFor(() => expect(requests("buildChunk")).toHaveLength(2));
			const [stale, current] = requests("buildChunk");
			expect(requests("updatePalette").map((m) => m.meshContextId)).toEqual([
				stale.meshContextId,
				current.meshContextId,
			]);
			expect(requests("disposeContext")).toEqual([
				{ type: "disposeContext", meshContextId: stale.meshContextId },
			]);
			expect(current.chunkId).not.toBe(stale.chunkId);
			expect(context.sharedWorkerQueue).toHaveLength(0);
			const result = { type: "chunkBuilt", meshes: [], origin: [16, 0, 0] };
			// Replay a reply from the disposed renderer even if its chunk coordinates
			// coincide with the replacement request's coordinates.
			reply({ ...result, chunkId: current.chunkId, meshContextId: stale.meshContextId });
			expect(context.sharedFreeWorkers).toHaveLength(0);
			reply({ ...result, chunkId: current.chunkId, meshContextId: current.meshContextId });
			await expect(sibling).resolves.toEqual({ geometries: [], origin: [16, 0, 0] });
			for (const cancelled of [active, queued])
				await expect(cancelled).resolves.toEqual({ geometries: [], origin: [0, 0, 0] });
			expect(context.sharedFreeWorkers).toHaveLength(1);
			expect(transport.terminate).not.toHaveBeenCalled();
			if (shared) {
				expect(stale.sharedInputBuffer).toBeInstanceOf(SharedArrayBuffer);
				expect(released.mock.calls).toEqual([[stale.chunkId], [current.chunkId]]);
			} else {
				const stalePost = transport.postMessage.mock.calls.find(([message]) => message === stale);
				expect(stalePost?.[1]).toEqual([stale.blocks.buffer]);
				expect(released).not.toHaveBeenCalled();
			}
		}
	);

	it.each([false, true])(
		"returns a disposed batch lease once (finishing: %s)",
		async (finishing) => {
			const { create, context, reply, chunk, requests } = sharedBuilders();
			const old = create();
			const next = create();
			await Promise.all([
				old.precomputePaletteGeometries([]),
				next.precomputePaletteGeometries([]),
			]);
			const released = vi.spyOn(getSharedMemoryPool(), "releaseBuffers");
			const cancelled = expect(old.processChunksBatched([chunk()])).rejects.toThrow(
				"Mesh builder disposed"
			);
			const sibling = next.processChunksBatched([chunk()]);
			await vi.waitFor(() => expect(requests("buildChunkBatched")).toHaveLength(1));
			const [stale] = requests("buildChunkBatched");
			if (finishing) {
				reply({
					type: "chunkAccumulated",
					chunkId: stale.chunkId,
					meshContextId: stale.meshContextId,
				});
				await vi.waitFor(() => expect(requests("finishBatch")).toHaveLength(1));
			}
			old.dispose();
			await cancelled;
			await vi.waitFor(() => expect(requests("buildChunkBatched")).toHaveLength(2));
			const [, current] = requests("buildChunkBatched");
			expect(requests("updatePalette").map((m) => m.meshContextId)).toEqual([
				stale.meshContextId,
				current.meshContextId,
			]);
			reply({
				type: "chunkAccumulated",
				chunkId: current.chunkId,
				meshContextId: current.meshContextId,
			});
			await vi.waitFor(() => expect(requests("finishBatch")).toHaveLength(finishing ? 2 : 1));
			const finish = requests("finishBatch")[finishing ? 1 : 0];
			reply({ type: "batchFinished", chunkId: finish.chunkId, meshContextId: stale.meshContextId });
			reply({
				type: "batchFinished",
				chunkId: stale.chunkId,
				meshContextId: current.meshContextId,
			});
			expect(context.sharedFreeWorkers).toHaveLength(0);
			reply({
				type: "batchFinished",
				chunkId: finish.chunkId,
				meshContextId: current.meshContextId,
				meshes: [],
				origin: [0, 0, 0],
			});
			await expect(sibling).resolves.toEqual([]);
			expect(context.sharedFreeWorkers).toHaveLength(1);
			expect(stale.sharedInputBuffer).toBeInstanceOf(SharedArrayBuffer);
			expect(released.mock.calls).toEqual([[stale.chunkId], [current.chunkId]]);
		}
	);
});

describe("batched mesh scheduling", () => {
	const chunks = (count: number) =>
		Array.from({ length: count }, (_, i) => ({
			chunk_x: i,
			chunk_y: 0,
			chunk_z: 0,
			blocks: Int32Array.of(i * 16, -1, 0, i % 3),
			apronBlocks: Int32Array.of(i * 16 - 1, -1, 0, 0),
		}));

	// Keep the real JS worker and transfer/detach both ways. Only the WASM
	// startup result and optional first-chunk delay are simulated.
	function runBatchWorkers(engines: string[] = []) {
		const workers = new Map<Worker, MeshBuilderWorkerRuntime>();
		const transport = {
			delayFirstChunk: false,
			resume: (): void => {
				throw new Error("No suspended chunk");
			},
		};
		postMessage.mockImplementation(function (this: Worker, message, transfer = []) {
			const reply = (result: unknown, buffers?: Transferable[]) => {
				const data = structuredClone(result, { transfer: buffers });
				queueMicrotask(() => this.onmessage?.call(this, { data } as MessageEvent));
			};
			if (message.type === "getBatchEngine") {
				reply({ ...message, type: "batchEngine", engine: engines.shift() });
				return;
			}
			let runtime = workers.get(this);
			if (!runtime) {
				runtime = new MeshBuilderWorkerRuntime(reply);
				workers.set(this, runtime);
			}
			const request = structuredClone(message, { transfer });
			if (transport.delayFirstChunk && request.chunkOrigin?.[0] === 0) {
				transport.resume = () => runtime.handle(request);
				return;
			}
			runtime.handle(request);
		});
		return transport;
	}

	it("captures GPU oracle descriptors without any worker copies", async () => {
		vi.stubGlobal("__gpuOracle", true);
		vi.stubGlobal("__paletteDump", undefined);
		vi.stubGlobal("__paletteDescriptors", undefined);
		try {
			const builder = createBuilder(async () => box(), 8, true, { meshBuildingMode: "gpu-pull" });
			await builder.precomputePaletteGeometries([{ name: "stone" }]);
			expect(builder.isUsingWasmMeshBuilder()).toBe(true);
			expect(builder.isUsingSharedMemory()).toBe(getSharedMemoryPool().usingSharedMemory());
			expect(started).not.toHaveBeenCalled();
			expect(postMessage).not.toHaveBeenCalled();
			expect(Reflect.get(window, "__paletteDescriptors")).toMatchObject([
				{ index: 0, category: "solid", geometries: [{ positions: expect.any(Array) }] },
			]);
		} finally {
			vi.unstubAllGlobals();
		}
	});

	it.each(["gpu", "gpu-pull", "batched"] as const)(
		"copies the %s palette only to workers that need it, including on mode changes",
		async (meshBuildingMode) => {
			runBatchWorkers();
			const options: SchematicRenderer["options"] = { meshBuildingMode };
			const builder = createBuilder(async () => box(), 8, false, options);
			const palette = [{ name: "stone" }, { name: "dirt" }];
			const calls = (type: string) => postMessage.mock.calls.filter(([m]) => m.type === type);
			await builder.precomputePaletteGeometries(palette);
			await builder.processChunksBatched([]);
			expect(started).not.toHaveBeenCalled();
			expect(postMessage).not.toHaveBeenCalled();

			options.meshBuildingMode = "incremental";
			await builder.precomputePaletteGeometries(palette);
			const first = await builder.getChunkGeometries(chunks(1)[0]);
			expect(first.geometries).toHaveLength(1);
			expect(calls("updatePalette")).toHaveLength(1);
			const small = await builder.processChunksBatched(chunks(1));
			expect(started).toHaveBeenCalledTimes(1);
			expect(small).toHaveLength(1);
			expect(calls("updatePalette")).toHaveLength(1);
			const large = await builder.processChunksBatched(chunks(8));
			expect(started).toHaveBeenCalledTimes(2);
			expect(large).toHaveLength(1);
			expect(calls("updatePalette")).toHaveLength(2);
			for (const mesh of [...small, ...large]) mesh.geometry.dispose();

			options.meshBuildingMode = "gpu-pull";
			await builder.precomputePaletteGeometries([]);
			expect(calls("disposeContext")).toHaveLength(2);
			expect(calls("updatePalette")).toHaveLength(2);
			const empty = await builder.getChunkGeometries(chunks(1)[0]);
			expect(empty.geometries).toEqual([]);
			expect(calls("updatePalette")).toHaveLength(3);
			expect(calls("updatePalette")[2][0].paletteData).toEqual([]);
		}
	);

	it("grows the GPU fallback pool up to maxWorkers and queues excess requests", async () => {
		vi.spyOn(performance, "now").mockReturnValue(0);
		runBatchWorkers();
		const builder = createBuilder(async () => box(), 3, true, { meshBuildingMode: "gpu" });
		await builder.precomputePaletteGeometries([]);
		await builder.processChunksBatched(chunks(1));
		expect(started).toHaveBeenCalledTimes(1);

		// The batch and chunks compete for every slot. Waiting for a helper would
		// deadlock if several batches held the entire pool.
		const batches = Array.from({ length: 4 }, () => builder.processChunksBatched(chunks(8)));
		const requests = chunks(5).map((chunk) => builder.getChunkGeometries(chunk));
		await Promise.all([...batches, ...requests]);
		expect(started).toHaveBeenCalledTimes(3);
		expect(postMessage.mock.calls.filter(([m]) => m.type === "updatePalette")).toHaveLength(3);
		expect(postMessage.mock.calls.filter(([m]) => m.type === "buildChunk")).toHaveLength(5);
		builder.dispose();
		expect(builder.isUsingWasmMeshBuilder()).toBe(false);
		for (const [worker] of started.mock.calls) expect(worker.terminate).toHaveBeenCalledOnce();
	});

	it("returns a lease and retries a palette post if cloning fails", async () => {
		runBatchWorkers();
		const builder = createBuilder(async () => box(), 1, false, { meshBuildingMode: "gpu" });
		await builder.precomputePaletteGeometries([{ name: "stone" }]);
		postMessage.mockImplementationOnce(() => {
			throw new Error("clone failed");
		});
		await expect(builder.processChunksBatched(chunks(1))).rejects.toThrow("clone failed");
		const retry = await builder.getChunkGeometries(chunks(1)[0]);
		expect(retry.geometries).toHaveLength(1);
		expect(postMessage.mock.calls.filter(([m]) => m.type === "updatePalette")).toHaveLength(2);
	});

	it("stops a batch if invalidation releases its worker palette", async () => {
		runBatchWorkers();
		const builder = createBuilder(async () => box(), 1, false, { meshBuildingMode: "batched" });
		await builder.precomputePaletteGeometries([{ name: "stone" }]);
		const batch = builder.processChunksBatched(chunks(2), () => builder.invalidateCache());
		await expect(batch).rejects.toThrow("Palette changed during batch");
		expect(postMessage.mock.calls.filter(([m]) => m.type === "buildChunkBatched")).toHaveLength(1);
	});

	it.each([
		["wasm", "js"],
		["js", "wasm"],
		["wasm", "wasm"],
		["js", "js"],
	])("checks the engines before dispatch (primary %s, helper %s)", async (primary, helper) => {
		runBatchWorkers([primary, helper]);
		const builder = createBuilder(async () => box(), 4, true, { meshBuildingMode: "batched" });
		await builder.precomputePaletteGeometries([]);
		expect(postMessage).not.toHaveBeenCalled();
		await builder.processChunksBatched(chunks(12));
		expect(started).toHaveBeenCalledTimes(2);
		const workersFor = (type: string) =>
			postMessage.mock.contexts.filter((_, i) => postMessage.mock.calls[i][0].type === type);
		const checked = workersFor("getBatchEngine");
		expect(checked).toHaveLength(2);
		expect(workersFor("updatePalette")).toEqual(checked);
		expect(postMessage.mock.calls.slice(0, 2).map(([m]) => m.type)).toEqual([
			"updatePalette",
			"updatePalette",
		]);
		const active = workersFor("buildChunkBatched");
		expect(active).toHaveLength(12);
		expect(new Set(active)).toEqual(new Set(primary === helper ? checked : [checked[0]]));
	});

	it("returns a worker to queued work when animation frames stop without disposal", async () => {
		runBatchWorkers();
		const builder = createBuilder(async () => box(), 1);
		await builder.precomputePaletteGeometries([{ name: "stone" }]);
		vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
		const cancel = vi.fn();
		vi.stubGlobal("requestAnimationFrame", () => 42);
		vi.stubGlobal("cancelAnimationFrame", cancel);
		try {
			const build = builder.processChunksBatched(chunks(67));
			const queued = builder.getChunkGeometries(chunks(1)[0]);
			await vi.advanceTimersByTimeAsync(49);
			expect(postMessage.mock.calls.some(([m]) => m.type === "buildChunk")).toBe(false);
			await vi.advanceTimersByTimeAsync(1);
			expect(cancel).toHaveBeenCalledWith(42);
			const meshes = await build;
			expect(meshes).toHaveLength(2);
			meshes.forEach((mesh) => mesh.geometry.dispose());
			expect((await queued).geometries).toHaveLength(1);
			expect(started).toHaveBeenCalledOnce();
			expect(vi.getTimerCount()).toBe(0);
		} finally {
			vi.unstubAllGlobals();
			vi.useRealTimers();
		}
	});

	it("disposes completed meshes while the next animation frame is suspended", async () => {
		runBatchWorkers();
		const builder = createBuilder(async () => box(), 2);
		await builder.precomputePaletteGeometries([{ name: "stone" }]);
		const frame = vi.fn(() => 42);
		const cancel = vi.fn();
		vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
		vi.stubGlobal("requestAnimationFrame", frame);
		vi.stubGlobal("cancelAnimationFrame", cancel);
		try {
			const build = builder.processChunksBatched(chunks(65));
			await vi.advanceTimersByTimeAsync(0);
			expect(frame).toHaveBeenCalledOnce();
			const dispose = vi.spyOn(THREE.BufferGeometry.prototype, "dispose");
			builder.dispose();
			const paletteDisposals = dispose.mock.calls.length;
			await expect(build).rejects.toThrow("Mesh builder disposed");
			expect(cancel).toHaveBeenCalledWith(42);
			expect(vi.getTimerCount()).toBe(0);
			expect(dispose).toHaveBeenCalledTimes(paletteDisposals + 1);
			expect(postMessage.mock.calls.filter(([m]) => m.type === "buildChunkBatched")).toHaveLength(
				64
			);
		} finally {
			vi.unstubAllGlobals();
			vi.useRealTimers();
		}
	});

	it.each([false, true])(
		"matches serial buffers and groups with reversed worker completion (SAB: %s)",
		async (shared) => {
			vi.spyOn(getSharedMemoryPool(), "usingSharedMemory").mockReturnValue(shared);
			// Delay the first chunk so the entire second half can finish ahead of it.
			const transport = runBatchWorkers();
			let parallel = false;
			const run = async (maxWorkers: number) => {
				const builder = createBuilder(
					async (name) =>
						box({
							transparent: name.endsWith("blend"),
							color: name.endsWith("red") ? "red" : "white",
						}),
					maxWorkers
				);
				await builder.precomputePaletteGeometries(
					["stone", "red", "blend"].map((name) => ({ name }))
				);
				const progress = vi.fn();
				const input = chunks(73);
				transport.delayFirstChunk = parallel;
				const build = builder.processChunksBatched(input, progress);
				if (parallel) {
					await vi.waitFor(() => expect(progress).toHaveBeenCalledTimes(32));
					expect(
						postMessage.mock.calls.filter(([m]) => m.type === "buildChunkBatched")
					).toHaveLength(33);
					transport.resume();
				}
				const meshes = await build;
				expect(progress.mock.calls).toEqual(input.map((_, i) => [i + 1, input.length]));
				expect(input.every((chunk) => chunk.blocks.byteLength === (shared ? 16 : 0))).toBe(true);
				return meshes.map((mesh) => {
					const { attributes, groups, index } = mesh.geometry;
					mesh.geometry.dispose();
					return {
						name: mesh.name,
						groups,
						index: index?.array,
						positions: attributes.position.array,
						normals: attributes.normal.array,
						uvs: attributes.uv.array,
					};
				});
			};
			const serial = await run(1);
			expect(serial.map((m) => m.name)).toEqual([
				"batched_solid",
				"batched_transparent",
				"batched_solid",
				"batched_transparent",
			]);
			postMessage.mockClear();
			parallel = true;
			expect(await run(4)).toEqual(serial);
			expect(postMessage.mock.calls.filter(([m]) => m.type === "takeBatch")).toHaveLength(2);
		}
	);

	it.each(["error", "timeout", "dispose"])(
		"cancels both outstanding chunks on %s",
		async (failure) => {
			vi.spyOn(getSharedMemoryPool(), "usingSharedMemory").mockReturnValue(true);
			const builder = createBuilder(async () => box(), 2);
			await builder.precomputePaletteGeometries([]);
			const requests = () =>
				postMessage.mock.calls.map(([m]) => m).filter((m) => m.type === "buildChunkBatched");
			const progress = vi.fn();
			vi.useFakeTimers();
			try {
				const build = builder.processChunksBatched(chunks(12), progress);
				const cancelled = expect(build).rejects.toThrow(/failed|timeout|disposed/);
				await vi.advanceTimersByTimeAsync(0);
				const pending = requests();
				expect(pending).toHaveLength(2);
				for (const m of pending)
					expect(getSharedMemoryPool().getInputBuffer(m.chunkId)).toBeDefined();
				if (failure === "dispose") builder.dispose();
				else if (failure === "timeout") await vi.advanceTimersByTimeAsync(30000);
				else {
					const worker = postMessage.mock.contexts[
						postMessage.mock.calls.findIndex(([m]) => m === pending[1])
					] as Worker;
					worker.onmessage?.call(worker, {
						data: { ...pending[1], type: "error", error: "failed" },
					} as MessageEvent);
				}
				await cancelled;
				for (const m of pending)
					expect(getSharedMemoryPool().getInputBuffer(m.chunkId)).toBeUndefined();
				expect(requests()).toHaveLength(2);
				expect(progress).not.toHaveBeenCalled();
				expect(vi.getTimerCount()).toBe(0);
				if (failure !== "dispose") {
					const next = expect(builder.processChunksBatched(chunks(12))).rejects.toThrow("disposed");
					await vi.advanceTimersByTimeAsync(0);
					expect(requests()).toHaveLength(4);
					builder.dispose();
					await next;
				}
			} finally {
				vi.useRealTimers();
			}
		}
	);
});

describe("palette model lifetime", () => {
	const name = "minecraft:custom_host";
	const palette = [{ name }];
	// An empty model with a distinct root transform exercises the real replay path.
	const hit = new Map([
		[
			paletteCache.paletteCacheKey(name, "plains", false),
			{ matrix: new THREE.Matrix4().makeTranslation(1, 0, 0).toArray(), parts: [] },
		],
	]);

	function setup() {
		const assets = {
			getResourcePackHash: vi.fn(() => "A"),
			getResourceGeneration: vi.fn(() => 1),
		};
		const fresh = box();
		const getMesh = vi.fn(async () => fresh);
		const builder = createBuilder(getMesh, 1, false, {}, assets);
		const read = vi.spyOn(paletteCache, "readCachedStates").mockResolvedValue(new Map());
		return { builder, assets, fresh, read, getMesh };
	}

	it("uses a fresh model for the same state after a warm pack A hit and cold pack B miss", async () => {
		const { builder, assets, fresh, read, getMesh } = setup();
		read.mockResolvedValueOnce(hit);
		await builder.precomputePaletteGeometries(palette);
		expect((await builder.getBlockModel(name))?.position.x).toBe(1);
		expect(getMesh).not.toHaveBeenCalled();

		assets.getResourcePackHash.mockReturnValue("B");
		await builder.precomputePaletteGeometries(palette);
		expect(read).toHaveBeenLastCalledWith(paletteCache.paletteCacheGeneration("B"), [
			...hit.keys(),
		]);
		expect(await builder.getBlockModel(name)).toBe(fresh);
	});

	it("drops replayed models on palette replacement and explicit invalidation", async () => {
		const { builder, fresh, read } = setup();
		read.mockResolvedValueOnce(hit);
		await builder.precomputePaletteGeometries(palette);
		await builder.precomputePaletteGeometries([]);
		expect(await builder.getBlockModel(name)).toBe(fresh);
		read.mockResolvedValueOnce(hit);
		await builder.precomputePaletteGeometries(palette);
		builder.invalidateCache();
		expect(await builder.getBlockModel(name)).toBe(fresh);
	});

	it("skips replay after the atlas generation changes within the same pack", async () => {
		const { builder, assets, fresh, read } = setup();
		read.mockResolvedValueOnce(hit);
		await builder.precomputePaletteGeometries(palette);
		assets.getResourceGeneration.mockReturnValue(2);
		expect(await builder.getBlockModel(name)).toBe(fresh);
		await builder.precomputePaletteGeometries(palette);
		expect(read).toHaveBeenCalledTimes(2);
	});

	it("discards replayed models if worker setup fails", async () => {
		const { builder, fresh, read } = setup();
		read.mockResolvedValueOnce(hit);
		postMessage.mockImplementationOnce(() => {
			throw new Error("clone failed");
		});
		await expect(builder.precomputePaletteGeometries(palette)).rejects.toThrow("clone failed");
		expect(await builder.getBlockModel(name)).toBe(fresh);
		expect(builder.getPaletteStats().isReady).toBe(false);
	});

	it.each(["invalidate", "dispose"])("discards an old pending read on %s", async (action) => {
		const { builder, fresh, read } = setup();
		let resume!: () => void;
		const delayed = new Promise<typeof hit>((resolve) => {
			resume = () => resolve(hit);
		});
		const waiting = new Promise<void>((resolve) => {
			read.mockImplementationOnce(() => {
				resolve();
				return delayed;
			});
		});
		const old = builder.precomputePaletteGeometries(palette);
		await waiting;
		if (action === "dispose") builder.dispose();
		else {
			builder.invalidateCache();
			await builder.precomputePaletteGeometries(palette);
		}
		resume();
		await expect(old).rejects.toThrow(action === "dispose" ? /disposed/ : /invalidated/);
		if (action === "dispose") expect(builder.getPaletteStats().isReady).toBe(false);
		else {
			expect(await builder.getBlockModel(name)).toBe(fresh);
			expect(paletteSentToWorker()).toHaveLength(1);
		}
	});
});

describe("palette mesh extraction", () => {
	it("routes opaque obsidian to the solid pass even when its atlas contains alpha tiles", async () => {
		const loader = new AssetLoader(false);
		const atlas = document.createElement("canvas");
		atlas.width = 3;
		atlas.height = 1;
		const texture = new THREE.CanvasTexture(atlas);
		const readPixels = vi.fn((x: number) => ({
			data: new Uint8ClampedArray([20, 30, 40, [255, 0, 128][x]]),
		}));
		vi.spyOn(atlas, "getContext").mockReturnValue({ getImageData: readPixels } as any);
		const names = ["obsidian", "custom_cutout", "custom_blend"];
		Object.assign(loader, {
			textureAtlas: texture,
			textureUVMap: new Map(
				names.map((name, i) => [`block/${name}`, { u: i / 3, v: 0, width: 1 / 3, height: 1 }])
			),
		});
		const builder = createBuilder(async (state) => {
			const material = await loader.getMaterial(`block/${state.replace("minecraft:", "")}`);
			const mesh = new THREE.Mesh(new THREE.BoxGeometry(), material);
			models.push(mesh);
			return mesh;
		});
		try {
			await builder.precomputePaletteGeometries(
				names.map((name) => ({ name: `minecraft:${name}` })),
				true
			);
			const palette = paletteSentToWorker()
				.slice()
				.sort((a, b) => a.index - b.index);
			expect(palette.map((block) => block.category)).toEqual(["solid", "cutout", "transparent"]);
			expect(await loader.getMaterial("block/obsidian", { faceDirection: "north" })).toMatchObject({
				transparent: false,
				alphaTest: 0,
				depthWrite: true,
			});
			expect(readPixels).toHaveBeenCalledTimes(3);
			expect(readPixels).toHaveBeenCalledWith(0, 0, 1, 1);
		} finally {
			loader.dispose();
		}
	});

	it.each([
		"glass",
		"white_stained_glass",
		"blue_stained_glass_pane",
		"nether_portal",
		"end_portal",
		"end_gateway",
	])(
		"leaves %s to the shared surface pass instead of emitting duplicate templates",
		async (name) => {
			const builder = createBuilder(async () => box({ transparent: true }));
			await builder.precomputePaletteGeometries([{ name: "minecraft:" + name }], true);
			expect(paletteSentToWorker()).toEqual([]);
			expect(builder.getPaletteStats()).toMatchObject({ isReady: true, uniqueMaterials: 0 });
		}
	);

	it.each([
		{ name: "polished_andesite_stairs", material: {}, category: "solid" },
		{ name: "scaffolding", material: { alphaTest: 0.5 }, category: "cutout" },
		{ name: "kelp", material: { alphaTest: 0.5 }, category: "cutout" },
		{ name: "custom_host", material: { transparent: true, opacity: 0.5 }, category: "transparent" },
	])(
		"classifies the retained $name host from its own material",
		async ({ name, material, category }) => {
			const host = box(material);
			const builder = createBuilder(async () => withFluid(host));
			await builder.precomputePaletteGeometries(
				[{ name: "minecraft:" + name, properties: { waterlogged: "true" } }],
				true
			);
			const palette = paletteSentToWorker();
			expect(palette).toHaveLength(1);
			expect(palette[0]).toMatchObject({ category, occlusionFlags: category === "solid" ? 63 : 0 });
			expect(palette[0].geometries).toHaveLength(1);
			expect(palette[0].geometries[0].fluid).toBeUndefined();
			expect(palette[0].geometries[0].positions).toEqual(host.geometry.attributes.position.array);
		}
	);

	it.each(["water", "lava"] as const)(
		"does not let removed %s make an opaque host transparent",
		async (fluid) => {
			const builder = createBuilder(async () => withFluid(box(), fluid));
			await builder.precomputePaletteGeometries([{ name: "minecraft:custom_host" }], true);
			const palette = paletteSentToWorker();
			expect(palette).toHaveLength(1);
			expect(palette[0].category).toBe("solid");
			expect(palette[0].geometries).toHaveLength(1);
			expect(palette[0].geometries[0].fluid).toBeUndefined();
		}
	);

	it.each([
		{ name: "polished_andesite_stairs", properties: { waterlogged: "true" } },
		{ name: "kelp", properties: {} },
	])("keeps $name and its water in their own passes in legacy mode", async (state) => {
		const builder = createBuilder(async () => withFluid(box()));
		await builder.precomputePaletteGeometries([{ ...state, name: "minecraft:" + state.name }]);
		const palette = paletteSentToWorker();
		expect(palette).toHaveLength(1);
		expect(palette[0]).toMatchObject({ category: "solid", occlusionFlags: 63 });
		expect(palette[0].geometries.map((g) => g.category)).toEqual(["solid", "water"]);
		expect(palette[0].geometries.map((geometry) => geometry.fluid)).toEqual([undefined, "water"]);
	});

	it.each(["water", "lava"] as const)(
		"preserves standalone %s material category and fluid identity",
		async (fluid) => {
			const mesh = box({ transparent: fluid === "water" });
			mesh.material.userData[fluid === "water" ? "isWater" : "isLava"] = true;
			const builder = createBuilder(async () => mesh);
			await builder.precomputePaletteGeometries([{ name: "minecraft:" + fluid }]);
			expect(paletteSentToWorker()).toMatchObject([
				{
					category: fluid === "water" ? "water" : "solid",
					fluid,
					occlusionFlags: fluid === "water" ? 0 : 63,
					geometries: [{ fluid }],
				},
			]);
		}
	);

	it("does not force similarly named opaque blocks into translucent or water passes", async () => {
		const names = [
			"packed_ice",
			"blue_ice",
			"water_cauldron",
			"lava_cauldron",
			"custom_glass_solid",
		];
		const builder = createBuilder(async () => box());
		await builder.precomputePaletteGeometries(names.map((name) => ({ name: `minecraft:${name}` })));
		expect(
			paletteSentToWorker().every(
				(block) => block.category === "solid" && block.occlusionFlags === 63
			)
		).toBe(true);
	});

	it("compares every palette entry and snapshots in-place state mutations", async () => {
		const getMesh = vi.fn(async () => box());
		const builder = createBuilder(getMesh);
		const palette = [
			{ name: "minecraft:air" },
			{ name: "minecraft:stone", properties: { variant: "a" } },
			{ name: "minecraft:glass" },
		];
		await builder.precomputePaletteGeometries(palette);
		expect(getMesh).toHaveBeenCalledTimes(3);
		await builder.precomputePaletteGeometries(palette);
		expect(getMesh).toHaveBeenCalledTimes(3);
		palette[1].name = "minecraft:obsidian";
		await builder.precomputePaletteGeometries(palette);
		expect(getMesh).toHaveBeenCalledTimes(6);
		palette[1].properties!.variant = "b";
		await builder.precomputePaletteGeometries(palette);
		expect(getMesh).toHaveBeenCalledTimes(9);
	});

	it("keeps grouped opaque and cutout faces separate and only occludes actual opaque boundary faces", async () => {
		const opaque = new THREE.MeshBasicMaterial();
		const cutout = new THREE.MeshBasicMaterial({ alphaTest: 0.5 });
		const mesh = new THREE.Mesh(new THREE.BoxGeometry(), [
			opaque,
			cutout,
			opaque,
			opaque,
			opaque,
			opaque,
		]);
		models.push(mesh);
		const builder = createBuilder(async () => mesh);
		await builder.precomputePaletteGeometries([{ name: "minecraft:mixed" }]);
		const [block] = paletteSentToWorker();
		expect(block.geometries).toHaveLength(6);
		expect(block.geometries.filter((g) => g.category === "cutout")).toHaveLength(1);
		expect(block.geometries.every((g) => g.indices.length === 6 && g.positions.length === 12)).toBe(
			true
		);
		// Box group 1 is -X (west); its alpha holes cannot occlude.
		expect(block.occlusionFlags).toBe(62);
	});

	it.each([false, true])(
		"keeps same-name block states independent (transparent state first: %s)",
		async (transparentFirst) => {
			const states = transparentFirst ? [true, false] : [false, true];
			const builder = createBuilder(async (state) =>
				box({ transparent: state.includes("variant=clear") })
			);
			await builder.precomputePaletteGeometries(
				states.map((transparent) => ({
					name: "minecraft:custom_host",
					properties: { variant: transparent ? "clear" : "opaque" },
				}))
			);
			const palette = paletteSentToWorker()
				.slice()
				.sort((a, b) => a.index - b.index);
			expect(palette.map((block) => block.category)).toEqual(
				states.map((transparent) => (transparent ? "transparent" : "solid"))
			);
		}
	);

	it("recomputes classification after a resource pack changes the material", async () => {
		let transparent = true;
		const builder = createBuilder(async () => box({ transparent }));
		const palette = [{ name: "minecraft:custom_host" }];
		await builder.precomputePaletteGeometries(palette);
		expect(paletteSentToWorker()[0].category).toBe("transparent");
		transparent = false;
		builder.invalidateCache();
		await builder.precomputePaletteGeometries(palette);
		expect(paletteSentToWorker()[0].category).toBe("solid");
	});

	it.each(["hidden", "empty"])(
		"ignores %s transparent geometry when classifying an opaque host",
		async (kind) => {
			const root = new THREE.Group();
			const ignored = box({ transparent: true });
			if (kind === "hidden") ignored.visible = false;
			else ignored.geometry.setAttribute("position", new THREE.Float32BufferAttribute([], 3));
			root.add(box(), ignored);
			const builder = createBuilder(async () => root);
			await builder.precomputePaletteGeometries([{ name: "minecraft:custom_host" }]);
			const palette = paletteSentToWorker();
			expect(palette).toHaveLength(1);
			expect(palette[0].category).toBe("solid");
			expect(palette[0].geometries).toHaveLength(1);
		}
	);

	it("retains a chest returned as a root mesh", async () => {
		const texture = new THREE.Texture();
		const chest = await buildChestBlockMesh("minecraft:chest[type=left,facing=south]", {
			getTexture: async () => texture,
		});
		expect(chest).not.toBeNull();
		if (!chest) throw new Error("Expected a chest mesh");
		models.push(chest);
		const builder = createBuilder(async () => chest);
		const result = builder.extractAllMeshData(chest);
		expect(result).toHaveLength(1);
		expect(result[0].geometry.getAttribute("position").array).toEqual(
			chest.geometry.getAttribute("position").array
		);
		result.forEach(({ geometry }) => geometry.dispose());
		texture.dispose();
	});

	it("preserves child transforms relative to a rotated root", () => {
		const root = new THREE.Group();
		root.position.set(5, 2, 1);
		root.rotation.y = Math.PI / 2;
		const child = box();
		child.position.set(2, 0, 0);
		root.add(child);
		const builder = createBuilder(async () => root);
		const result = builder.extractAllMeshData(root);
		expect(result).toHaveLength(1);
		result[0].geometry.computeBoundingBox();
		const center = result[0].geometry.boundingBox?.getCenter(new THREE.Vector3());
		expect(center?.x).toBeCloseTo(2);
		expect(center?.y).toBeCloseTo(0);
		expect(center?.z).toBeCloseTo(0);
		result.forEach(({ geometry }) => geometry.dispose());
	});
});
