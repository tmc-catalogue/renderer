import initWasm from "../wasm/mesh_builder_wasm.js";
// @ts-ignore - Vite's inline WASM asset URL.
import wasmBase64 from "../wasm/mesh_builder_wasm_bg.wasm?inline";
import { MeshBuilderWorkerRuntime } from "./MeshBuilderWorkerRuntime";
import { WasmChunkEngine } from "./WasmChunkEngine";
import { buildChunkGeometry } from "./MeshBuilderCore";

const engines = new Map<string, WasmChunkEngine>();
// Failed initialization remains a usable, protocol-compatible JS fallback.
let wasmReady = false;
const initialized = initWasm({ module_or_path: wasmBase64 }).then(
	() => {
		wasmReady = true;
	},
	(error) => {
		console.warn("[MeshBuilderWasm] Initialization failed; using CPU mesher", error);
	}
);
const runtime = new MeshBuilderWorkerRuntime(
	(message, transfer = []) => self.postMessage(message, { transfer }),
	(request, palette, id) =>
		engines.get(id)?.build(request, palette) ?? buildChunkGeometry(request, palette),
	(palette, id) => {
		if (!wasmReady) return;
		let engine = engines.get(id);
		if (!engine) engines.set(id, (engine = new WasmChunkEngine()));
		engine.update(palette);
	},
	(id) => {
		engines.get(id)?.dispose();
		engines.delete(id);
	}
);

self.onmessage = async (event: MessageEvent) => {
	await initialized;
	// Palette updates sent before this request have run on this worker.
	// Report the same engine selection used by the build callback above.
	if (event.data.type === "getBatchEngine") {
		const { meshContextId, chunkId } = event.data;
		const engine = engines.has(meshContextId) ? "wasm" : "js";
		self.postMessage({ type: "batchEngine", meshContextId, chunkId, engine });
		return;
	}
	runtime.handle(event.data);
};
