// viewer.ts — slim, embeddable viewer API for external apps (e.g. an Astro site).
// Wraps SchematicRenderer with the project's best-practice defaults: gpu-pull
// (WebGPU compute mesher + WebGL2 vertex pulling) when available, batched CPU
// fallback otherwise; gunzip + boss-class JS-NBT handling for big files; status
// callbacks for UI; one-call URL loading.
//
//	const viewer = await createSchematicViewer(container, { vanillaPackUrl: "/pack.zip" });
//	await viewer.load("https://example.com/build.litematic");
//	viewer.dispose();
import * as THREE from "three";
import { SchematicRenderer } from "./SchematicRenderer";
import { FloorGrid } from "./viewer/FloorGrid";
import { ViewController, type ViewMode } from "./viewer/ViewController";

export type { ViewMode };

export type ViewerMode = "auto" | "gpu" | "cpu";
export type ViewerControls = "orbit" | "shulkr" | "fps";

export interface SchematicViewerOptions {
	/** Build mode. "auto" (default): gpu-pull on WebGPU, batched CPU otherwise. */
	mode?: ViewerMode;
	/** Camera controls flavor (default "shulkr" — smooth orbit + WASD). */
	controls?: ViewerControls;
	/** Optional URL of a vanilla resource pack zip; without it blocks use placeholder textures. */
	vanillaPackUrl?: string;
	/** Scene background color (default 0x0f1117). */
	background?: string | number;
	onStatus?: (status: { phase: string; message?: string }) => void;
	onError?: (error: unknown) => void;
	/** Passthrough of renderer options (see SchematicRendererOptions). */
	rendererOptions?: Record<string, unknown>;
	/** Show the ground grid under the build (default true). */
	grid?: boolean;
}

export interface MaterialCount {
	/** Block id without its state, e.g. "minecraft:redstone_wire". */
	id: string;
	count: number;
}

export interface PickedBlock {
	/** Position inside the schematic. */
	position: { x: number; y: number; z: number };
	id: string;
	properties: Record<string, string>;
	/** Full state string, e.g. "minecraft:lever[face=wall,powered=false]". */
	state: string;
	blockEntity?: unknown;
}

export interface SchematicInfo {
	name: string;
	/** Tight size of the placed blocks (width, height, length). */
	size: [number, number, number];
	blockCount: number;
	uniqueBlocks: number;
	regions: string[];
}

export type SchematicFormat = "litematic" | "schem" | "mcstructure";

const EXPORTERS: Record<SchematicFormat, { method: string; extension: string }> = {
	litematic: { method: "to_litematic", extension: "litematic" },
	schem: { method: "to_schematic", extension: "schem" },
	mcstructure: { method: "to_mcstructure", extension: "mcstructure" },
};

const hasWebGPU = (): boolean => typeof navigator !== "undefined" && "gpu" in navigator;

export class SchematicViewer {
	private renderer: SchematicRenderer | null = null;
	private canvas: HTMLCanvasElement | null = null;
	private ro: ResizeObserver | null = null;
	private mode: string;
	private currentUrl: string | null = null;
	private loadGen = 0;
	private loadChain: Promise<void> = Promise.resolve();
	private grid: FloorGrid | null = null;
	private view: ViewController | null = null;
	private materialCache: MaterialCount[] | null = null;
	private highlight: THREE.LineSegments | null = null;

	constructor(
		private container: HTMLElement,
		private options: SchematicViewerOptions = {}
	) {
		this.mode = this.resolveMode(options.mode);
	}

	private resolveMode(mode?: ViewerMode): string {
		if (mode === "gpu") return "gpu-pull";
		if (mode === "cpu") return "batched";
		return hasWebGPU() ? "gpu-pull" : "batched";
	}

	/** Create the canvas + renderer. Resolves when ready to load. */
	async init(): Promise<SchematicViewer> {
		if (this.renderer) return this;
		const canvas = document.createElement("canvas");
		canvas.style.width = "100%";
		canvas.style.height = "100%";
		canvas.style.display = "block";
		this.container.appendChild(canvas);
		this.canvas = canvas;

		const defaultPacks: Record<string, () => Promise<Blob>> = {};
		const packUrl = this.options.vanillaPackUrl;
		if (packUrl) {
			defaultPacks.vanillaPack = async () => {
				// cache: "no-cache" — revalidate with the server's etag on every boot.
				// The default pack is hash-compared against the stored blob (see
				// ResourcePackManager), but that comparison is useless if fetch()
				// serves a stale pack.zip from the browser HTTP cache (max-age).
				const res = await fetch(packUrl, { cache: "no-cache" });
				if (!res.ok) throw new Error(`vanillaPack fetch failed: ${res.status}`);
				return await res.blob();
			};
		}

		const renderer: any = new SchematicRenderer(
			canvas,
			{},
			defaultPacks as any,
			{
				meshBuildingMode: this.mode as any,
				enableProgressBar: false,
				singleSchematicMode: true, // loadSchematic auto-removes the previous build
				enableDragAndDrop: false, // the page provides its own drop handler
				wasmMeshBuilderOptions: { enabled: true, greedyMeshingEnabled: false },
				...(this.options.rendererOptions || {}),
			} as any
		);
		this.renderer = renderer as any;
		// controls flavor (consumer-reported: this option was accepted but never
		// wired — enableShulkrControls had zero call sites, so every consumer got
		// plain orbit regardless of the option):
		//   "shulkr" (default) = smooth orbit + WASD via the ShulkrControls layer
		//   "orbit"             = plain orbit only
		//   "fps"               = fly controls with pointer-lock mouse look
		const flavor: ViewerControls = this.options.controls ?? "shulkr";
		try {
			const cm: any = renderer.cameraManager;
			if (flavor === "fps") {
				cm.switchControls("fly");
				cm.initializeFlyControls();
			} else {
				cm.switchControls("orbit");
				if (flavor === "shulkr") cm.enableShulkrControls();
				else cm.disableShulkrControls?.();
			}
		} catch {
			/* presets optional */
		}
		// damping config on the ACTIVE control; the app tick (CameraManager.update)
		// drives controls.update(dt) — NO extra RAF loops here (stacked
		// change-listener chains caused the motion lag)
		try {
			const cm2: any = renderer.cameraManager;
			const ocx = cm2.controls.get(cm2.activeControlKey);
			if (ocx && "enableDamping" in ocx) {
				ocx.enableDamping = true;
				(ocx as any).__baseDamping = 0.12;
				ocx.dampingFactor = 0.12;
				ocx.rotateSpeed = 0.7;
				(ocx as any).zoomToCursor = true;
				(ocx as any).panSpeed = 0.6;
			}
		} catch {
			/* damping optional */
		}
		if (this.options.background !== undefined) {
			renderer.sceneManager.scene.background = new THREE.Color(this.options.background as any);
		}
		this.setupNavigation(renderer);
		// the canvas only follows window resizes on its own; panels, dialogs and
		// orientation changes resize the container without one
		this.ro = new ResizeObserver(() => {
			const r = this.renderer as any;
			if (!this.container.clientWidth || !this.container.clientHeight) return;
			r?.renderManager?.updateCanvasSize();
			r?.invalidate();
		});
		this.ro.observe(this.container);
		this.options.onStatus?.({ phase: "ready", message: `mode: ${this.mode}` });
		return this;
	}

	/** Resolves once packs are restored and the renderer can build. */
	async ready(): Promise<void> {
		await this.init();
		const r = this.renderer as any;
		if (r.schematicManager && r.worldMeshBuilder) return;
		await new Promise<void>((resolve) =>
			this.canvas!.addEventListener("rendererInitialized", () => resolve(), { once: true })
		);
	}

	/**
	 * Install a resource pack above every other pack, once. Packs persist in IndexedDB,
	 * so later visits only re-enable / re-rank the stored copy (and prune duplicates
	 * older builds stacked up). Lower priority wins; an unset one lands under vanilla.
	 * Call before load() so the first build already uses it (a pack change after a
	 * build re-meshes everything).
	 */
	async ensureTopPack(url: string, name: string): Promise<void> {
		await this.ready();
		const packs = (this.renderer as any).packs;
		const all: { id: string; sourceUrl?: string; priority: number; enabled: boolean }[] =
			packs.getAllPacks();
		const [pack, ...extra] = all.filter((p) => p.sourceUrl === url);
		const top = Math.min(0, ...all.filter((p) => p.sourceUrl !== url).map((p) => p.priority)) - 1;
		packs.beginPackBatchUpdate();
		try {
			for (const p of extra) await packs.removePack(p.id);
			if (!pack) {
				await packs.loadPackFromUrl(url, { name, priority: top });
			} else {
				if (!pack.enabled) await packs.enablePack(pack.id);
				if (pack.priority > top) await packs.setPackPriority(pack.id, top);
			}
		} finally {
			await packs.endPackBatchUpdate();
		}
	}

	/** Fetch (and gunzip if needed) a schematic URL and build it.
	 * Loads are SERIALIZED and latest-wins: the page's default autoload can still be
	 * mid-flight when the user drag-drops — unserialized, the slower default finished
	 * last and silently replaced the dropped file. */
	async load(url: string, name?: string): Promise<void> {
		const gen = ++this.loadGen;
		const prev = this.loadChain;
		const run = (async () => {
			await prev.catch(() => {
				/* previous load's errors are already reported */
			});
			if (gen !== this.loadGen) return; // a newer load superseded this one
			await this.doLoad(url, name);
		})();
		this.loadChain = run;
		return run;
	}

	private async doLoad(url: string, name?: string): Promise<void> {
		if (!this.renderer) await this.init();
		this.currentUrl = url;
		const displayName =
			name || new URL(url, location.href).pathname.split("/").pop() || "schematic";
		try {
			this.options.onStatus?.({ phase: "fetching", message: displayName });
			const res = await fetch(url);
			if (!res.ok) throw new Error(`fetch failed: ${res.status} ${url}`);
			let buffer = await res.arrayBuffer();
			this.options.onStatus?.({ phase: "building", message: `${this.mode}` });
			// the constructor's async initialize() may still be mid-flight regardless of
			// the onRendererInitialized callback timing — wait for the manager to exist
			const r = this.renderer as any;
			for (let i = 0; i < 120 && !(r && r.schematicManager); i++) {
				await new Promise((res) => setTimeout(res, 500));
			}
			if (!r || !r.schematicManager) {
				throw new Error("renderer initialization did not complete (schematicManager missing)");
			}
			// NOTE: do NOT removeAllSchematics here — loadSchematics replaces the
			// current schematic itself in singleSchematicMode; a second, racing remove
			// disposed the in-flight build and the next render came up black
			await r.schematicManager.loadSchematics({
				[displayName]: () => Promise.resolve(buffer),
			});
			// reframe on the replaced build (single mode swaps the schematic out; the
			// old framing leaves a tiny build as an invisible speck) + force a present
			// loadSchematics resolves before the (async) mesh build lands; framing an
			// empty scene and dropping the loader early read as a blank viewer
			await this.schematic?.whenMeshesReady?.();
			this.materialCache = null;
			this.highlightBlock(null);
			this.fitGrid();
			try {
				if (this.view) this.view.frame();
				else (r as any).cameraManager?.focusOnSchematics({ animationDuration: 0 });
			} catch {
				/* framing optional */
			}
			try {
				(r as any).renderManager?.render();
			} catch {
				/* */
			}
			this.options.onStatus?.({ phase: "done", message: displayName });
		} catch (err) {
			this.options.onError?.(err);
			this.options.onStatus?.({ phase: "error", message: String(err) });
			throw err;
		}
	}

	/** Switch build mode (rebuilds the current schematic). */
	async setMode(mode: ViewerMode): Promise<void> {
		const next: string = this.resolveMode(mode);
		if (next === this.mode || !this.currentUrl) return;
		this.mode = next;
		if (this.renderer) {
			(this.renderer as any).options.meshBuildingMode = next;
			await (this.renderer as any).schematicManager.removeAllSchematics();
		}
		await this.load(this.currentUrl);
	}

	private setupNavigation(renderer: any): void {
		const cm = renderer.cameraManager;
		if (!cm || this.options.controls === "fps") return;
		const camera = () => cm.activeCamera.camera as THREE.PerspectiveCamera;
		const controls = () => cm.controls.get(cm.activeControlKey) ?? null;
		this.grid = new FloorGrid();
		this.grid.setVisible(this.options.grid ?? true);
		renderer.sceneManager.scene.add(this.grid.mesh);
		this.view = new ViewController({
			canvas: this.canvas!,
			camera,
			controls,
			bounds: () => this.worldBounds(),
			invalidate: () => renderer.invalidate(),
			setContinuous: (reason, active) => renderer.setContinuous(reason, active),
			setGlideEnabled: (enabled) => cm.shulkrControls?.setEnabled(enabled),
		});
		const focus = new THREE.Vector3();
		cm.frameHooks.add((dt: number) => {
			this.view?.update(dt);
			const target = controls()?.target;
			this.grid?.update(camera(), focus.copy(target ?? camera().position));
		});
	}

	/** The loaded schematic (single-schematic mode keeps exactly one). */
	private get schematic(): any {
		const manager = (this.renderer as any)?.schematicManager;
		return manager?.getAllSchematics?.()[0] ?? null;
	}

	/** World-space box around the placed blocks. */
	private worldBounds(): THREE.Box3 | null {
		const schematic = this.schematic;
		if (!schematic) return null;
		const min = schematic.getTightBoundsMin?.();
		const max = schematic.getTightBoundsMax?.();
		if (!min || !max) return null;
		const origin = schematic.group.position as THREE.Vector3;
		// block (x, y, z) is centred on origin + (x, y, z)
		return new THREE.Box3(
			new THREE.Vector3(min[0], min[1], min[2]).add(origin).subScalar(0.5),
			new THREE.Vector3(max[0], max[1], max[2]).add(origin).addScalar(0.5)
		);
	}

	private fitGrid(): void {
		const box = this.worldBounds();
		if (!this.grid || !box) return;
		this.grid.setGroundY(box.min.y);
		this.grid.setExtent(box.getSize(new THREE.Vector3()).length() / 2);
	}

	// ── navigation ──────────────────────────────────────────────────────────

	get viewMode(): ViewMode {
		return this.view?.viewMode ?? "orbit";
	}

	/** Glide to orbit (3/4 view), plan (top-down) or explore (free flight). */
	setViewMode(mode: ViewMode): void {
		this.view?.setViewMode(mode);
	}

	onViewModeChange(listener: (mode: ViewMode) => void): () => void {
		return this.view?.onModeChange(listener) ?? (() => {});
	}

	/** Re-frame the build from the default angle. */
	resetView(): void {
		this.view?.frame();
	}

	/** Touch joystick input for explore mode, each axis in -1..1. */
	flyMove(forward: number, strafe: number): void {
		this.view?.flyMove(forward, strafe);
	}

	flyVertical(vertical: number): void {
		this.view?.flyVertical(vertical);
	}

	setFlySpeed(blocksPerSecond: number): void {
		if (this.view) this.view.flySpeed = Math.max(1, blocksPerSecond);
	}

	setGridVisible(visible: boolean): void {
		this.grid?.setVisible(visible);
		(this.renderer as any)?.invalidate();
	}

	get gridVisible(): boolean {
		return this.grid?.visible ?? false;
	}

	// ── schematic data ──────────────────────────────────────────────────────

	/** Block counts of the loaded schematic, most common first (air excluded). */
	getMaterials(): MaterialCount[] {
		if (this.materialCache) return this.materialCache;
		const wrapper = this.schematic?.schematicWrapper;
		if (!wrapper) return [];
		// blocks() builds an object per block (80s+ and gigabytes on a 1M-block build);
		// indices into the palette are a few hundred ms
		const palette: { name: string }[] = wrapper.get_palette();
		const perIndex = new Map<number, number>();
		for (const entry of wrapper.blocks_indices() as number[][]) {
			perIndex.set(entry[3], (perIndex.get(entry[3]) ?? 0) + 1);
		}
		const counts = new Map<string, number>();
		for (const [index, count] of perIndex) {
			const id = palette[index]?.name;
			if (!id || /:(cave_|void_)?air$/.test(id)) continue;
			counts.set(id, (counts.get(id) ?? 0) + count);
		}
		this.materialCache = [...counts]
			.map(([id, count]) => ({ id, count }))
			.sort((a, b) => b.count - a.count || a.id.localeCompare(b.id));
		return this.materialCache;
	}

	getInfo(): SchematicInfo | null {
		const schematic = this.schematic;
		if (!schematic) return null;
		const wrapper = schematic.schematicWrapper;
		const materials = this.getMaterials();
		return {
			name: schematic.name,
			size: schematic.getTightDimensions(),
			blockCount: materials.reduce((sum, m) => sum + m.count, 0),
			uniqueBlocks: materials.length,
			regions: wrapper.get_region_names?.() ?? [],
		};
	}

	/**
	 * The block under a viewport point (client coordinates), found by stepping the
	 * view ray through the block grid. Works for every build mode, including the
	 * GPU path whose geometry three.js cannot raycast.
	 */
	pickBlock(clientX: number, clientY: number): PickedBlock | null {
		const schematic = this.schematic;
		const cm = (this.renderer as any)?.cameraManager;
		if (!schematic || !cm || !this.canvas) return null;
		const rect = this.canvas.getBoundingClientRect();
		const ndc = new THREE.Vector2(
			((clientX - rect.left) / rect.width) * 2 - 1,
			-((clientY - rect.top) / rect.height) * 2 + 1
		);
		const raycaster = new THREE.Raycaster();
		raycaster.setFromCamera(ndc, cm.activeCamera.camera);
		const box = this.worldBounds();
		if (!box) return null;
		const ray = raycaster.ray;
		const entry = box.containsPoint(ray.origin)
			? ray.origin.clone()
			: ray.intersectBox(box, new THREE.Vector3());
		if (!entry) return null;

		// local block space: block (x, y, z) spans [x - 0.5, x + 0.5]
		const origin = (schematic.group.position as THREE.Vector3).clone().subScalar(0.5);
		const p = entry.clone().sub(origin).addScaledVector(ray.direction, 1e-4);
		const cell = new THREE.Vector3(Math.floor(p.x), Math.floor(p.y), Math.floor(p.z));
		const dir = ray.direction;
		const step = new THREE.Vector3(Math.sign(dir.x), Math.sign(dir.y), Math.sign(dir.z));
		const delta = new THREE.Vector3(Math.abs(1 / dir.x), Math.abs(1 / dir.y), Math.abs(1 / dir.z));
		const next = (pos: number, c: number, d: number) => (d > 0 ? c + 1 - pos : pos - c);
		const tMax = new THREE.Vector3(
			next(p.x, cell.x, dir.x) * delta.x,
			next(p.y, cell.y, dir.y) * delta.y,
			next(p.z, cell.z, dir.z) * delta.z
		);
		const wrapper = schematic.schematicWrapper;
		const size = box.getSize(new THREE.Vector3()).length() + 2;
		for (let i = 0; i < size * 3; i++) {
			const state: string | undefined = wrapper.get_block_string(cell.x, cell.y, cell.z);
			const id = state?.split("[")[0];
			if (id && !id.endsWith(":air") && !id.endsWith("cave_air") && !id.endsWith("void_air")) {
				return this.describeBlock(wrapper, cell, state!);
			}
			if (tMax.x < tMax.y && tMax.x < tMax.z) {
				cell.x += step.x;
				tMax.x += delta.x;
			} else if (tMax.y < tMax.z) {
				cell.y += step.y;
				tMax.y += delta.y;
			} else {
				cell.z += step.z;
				tMax.z += delta.z;
			}
		}
		return null;
	}

	private describeBlock(wrapper: any, cell: THREE.Vector3, state: string): PickedBlock {
		const [id, props = ""] = state.replace(/\]$/, "").split("[");
		const properties: Record<string, string> = {};
		for (const pair of props.split(",")) {
			const [key, value] = pair.split("=");
			if (key && value !== undefined) properties[key] = value;
		}
		let blockEntity: unknown;
		try {
			blockEntity = wrapper.get_block_entity(cell.x, cell.y, cell.z) ?? undefined;
		} catch {
			/* no block entity */
		}
		return {
			position: { x: cell.x, y: cell.y, z: cell.z },
			id,
			properties,
			state,
			blockEntity,
		};
	}

	/** Outline one block (schematic coordinates), or clear the outline with null. */
	highlightBlock(position: { x: number; y: number; z: number } | null): void {
		const renderer = this.renderer as any;
		const schematic = this.schematic;
		if (!renderer) return;
		if (!this.highlight) {
			const edges = new THREE.EdgesGeometry(new THREE.BoxGeometry(1.004, 1.004, 1.004));
			this.highlight = new THREE.LineSegments(
				edges,
				new THREE.LineBasicMaterial({ color: 0xffffff, depthTest: false, transparent: true })
			);
			this.highlight.renderOrder = 999;
			this.highlight.raycast = () => {};
			renderer.sceneManager.scene.add(this.highlight);
		}
		this.highlight.visible = !!position && !!schematic;
		if (position && schematic) {
			this.highlight.position
				.set(position.x, position.y, position.z)
				.add(schematic.group.position as THREE.Vector3);
		}
		renderer.invalidate();
	}

	/** Re-encode the loaded schematic in another format. */
	exportAs(format: SchematicFormat): { blob: Blob; filename: string } {
		const schematic = this.schematic;
		if (!schematic) throw new Error("no schematic loaded");
		const { method, extension } = EXPORTERS[format];
		const bytes: Uint8Array = schematic.schematicWrapper[method]();
		const base = String(schematic.name).replace(
			/\.(litematic|schem|schematic|nbt|mcstructure)$/i,
			""
		);
		return {
			blob: new Blob([bytes as BlobPart], { type: "application/octet-stream" }),
			filename: `${base}.${extension}`,
		};
	}

	/** PNG of the current view at the canvas resolution (or a given size). */
	async screenshot(options: { width?: number; height?: number; transparent?: boolean } = {}) {
		const renderer = this.renderer as any;
		if (!renderer) throw new Error("viewer not initialized");
		const hidden = this.grid?.visible && options.transparent;
		if (hidden) this.grid!.setVisible(false);
		try {
			return (await renderer.takeScreenshot({ format: "image/png", ...options })) as Blob;
		} finally {
			if (hidden) this.grid!.setVisible(true);
		}
	}

	get activeMode(): string {
		return this.mode;
	}
	get raw(): SchematicRenderer | null {
		return this.renderer;
	}

	dispose(): void {
		this.ro?.disconnect();
		this.view?.dispose();
		this.grid?.dispose();
		this.view = null;
		this.grid = null;
		this.highlight?.geometry.dispose();
		this.highlight = null;
		try {
			this.renderer?.dispose?.();
		} catch {
			/* best effort */
		}
		this.canvas?.parentElement?.removeChild(this.canvas);
		this.renderer = null;
		this.canvas = null;
	}
}

export function createSchematicViewer(
	container: HTMLElement,
	options?: SchematicViewerOptions
): SchematicViewer {
	return new SchematicViewer(container, options);
}
