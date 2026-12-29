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
import type { SchematicObject } from "./managers/SchematicObject";
import type { PickedEntity } from "./meshing/EntityPicking";
import { SchematicBlocks, fluidPaletteStates, type BlockBounds } from "./meshing/SchematicBlocks";
import { BlockShapes, isPickable } from "./viewer/BlockShapes";
import type { SchematicWrapper } from "./nucleationExports";
import { FloorGrid } from "./viewer/FloorGrid";
import {
	DEFAULT_FLY_SPEED,
	DEFAULT_LOOK_SENSITIVITY,
	ViewController,
	type ViewMode,
} from "./viewer/ViewController";
import { isKnownBlock, type MaterialItemCount, type MaterialList } from "./viewer/MaterialItems";
import { countSchematicMaterials } from "./viewer/SchematicMaterials";
import {
	blockStatePropertyKeys,
	formatBlockState,
	matchesBlockState,
	parseBlockState,
	replacementState,
	type BlockStateParts,
} from "./viewer/BlockReplace";
import { paletteState } from "./meshing/BlockStates";
import { NavCube } from "./viewer/NavCube";

export type { ViewMode };
export type { PickedEntity };
export type PickedTarget = (PickedBlock & { kind: "block" }) | PickedEntity;

const ENTITY_HIGHLIGHT = 0xffd54a;
const HIGHLIGHT_SIZE = 1.004;

export type ViewerMode = "auto" | "gpu" | "cpu";
export type ViewerControls = "orbit" | "fps";

export interface ViewerStatus {
	phase: string;
	message?: string;
	/** 0..1 within the phase, when it can be measured. */
	progress?: number;
}

export interface SchematicViewerOptions {
	/** Build mode. "auto" (default): gpu-pull on WebGPU, batched CPU otherwise. */
	mode?: ViewerMode;
	/** Orientation cube in the top-left corner while orbiting (default true). */
	navCube?: boolean;
	/** Camera controls mode. Defaults to "orbit". */
	controls?: ViewerControls;
	/** Optional URL of a vanilla resource pack zip; without it blocks use placeholder textures. */
	vanillaPackUrl?: string;
	/**
	 * With a split pack (scripts/split-pack.mjs), the URL of its pack-assets/ folder:
	 * vanillaPackUrl then points at the smaller core zip and the rest loads on demand.
	 */
	vanillaPackAssetsUrl?: string;
	/**
	 * Resource packs applied over the vanilla pack, the one on top first. They are
	 * fetched with it and added before the first texture atlas is built, so the atlas
	 * is built once for the whole stack. A pack the user already has keeps its place.
	 */
	packs?: Array<{ name: string; url: string }>;
	/** Scene background color (default 0x0f1117). */
	background?: string | number;
	onStatus?: (status: ViewerStatus) => void;
	onError?: (error: unknown) => void;
	/** Passthrough of renderer options (see SchematicRendererOptions). */
	rendererOptions?: Record<string, unknown>;
	/** Show the ground grid under the build (default true). */
	grid?: boolean;
	/** Show saved entities (default true). Also governs their hitboxes and picking. */
	entitiesVisible?: boolean;
	/** Show entity hitboxes (default false). */
	entityHitboxes?: boolean;
}

export interface MaterialCount {
	/** Block id without its state, e.g. "minecraft:redstone_wire". */
	id: string;
	count: number;
}

export interface PickedBlock {
	position: { x: number; y: number; z: number };
	id: string;
	properties: Record<string, string>;
	/** Full state string, e.g. "minecraft:lever[face=wall,powered=false]". */
	state: string;
	blockEntity?: unknown;
}

export interface SchematicInfo {
	name: string;
	/** Size of the placed blocks (width, height, length). */
	size: [number, number, number];
	blockCount: number;
	uniqueBlocks: number;
	regions: string[];
}

export interface BlockReplaceOptions {
	/**
	 * Carry the old block's properties over (facing, half, waterlogged, ...) where the
	 * new block uses them. Properties written in the target always win. Default true.
	 */
	keepProperties?: boolean;
	/** Only these blocks (e.g. picked ones) instead of every match in the build. */
	positions?: ReadonlyArray<{ x: number; y: number; z: number }>;
	/** Only matches inside this box (inclusive, schematic coordinates). */
	bounds?: { min: [number, number, number]; max: [number, number, number] };
}

export interface BlockReplaceResult {
	/** The state pattern that was matched, normalized, e.g. "minecraft:oak_stairs[half=top]". */
	from: string;
	/** The target as given, normalized. Kept properties can make each block's final state richer. */
	to: string;
	/** Blocks that changed. */
	count: number;
}

export type LayerAxis = "x" | "y" | "z";
export type LayerDirection = "below" | "above";

export interface LayerView {
	/** Inclusive cutoff in the schematic's coordinates along the chosen axis. */
	top: number;
	/** Show just the cutoff layer. */
	single?: boolean;
	/** Defaults to Y. */
	axis?: LayerAxis;
	/** Which side of the cutoff to include when showing multiple layers. Defaults to below. */
	direction?: LayerDirection;
}

const LAYER_AXIS_INDEX: Record<LayerAxis, number> = { x: 0, y: 1, z: 2 };

/** Bounds passed to SchematicObject use an exclusive maximum. */
function getLayerClip(bounds: BlockBounds | null, view: LayerView | null): BlockBounds | null {
	if (!bounds || !view) return null;
	const index = LAYER_AXIS_INDEX[view.axis ?? "y"];
	const lowest = bounds.min[index];
	const highest = bounds.max[index];
	const cutoff = Math.trunc(THREE.MathUtils.clamp(view.top, lowest, highest));
	const above = view.direction === "above";
	if (!view.single && (above ? cutoff === lowest : cutoff === highest)) return null;

	const min: BlockBounds["min"] = [...bounds.min];
	const max: BlockBounds["max"] = [bounds.max[0] + 1, bounds.max[1] + 1, bounds.max[2] + 1];
	if (view.single || above) min[index] = cutoff;
	if (view.single || !above) max[index] = cutoff + 1;
	return { min, max };
}

type LayerSourceVersion = { wrapper: SchematicWrapper; revision: number };

export type SchematicFormat = "litematic" | "schem" | "mcstructure";

const EXPORTERS: Record<SchematicFormat, { method: string; extension: string }> = {
	litematic: { method: "to_litematic", extension: "litematic" },
	schem: { method: "to_schematic", extension: "schem" },
	mcstructure: { method: "to_mcstructure", extension: "mcstructure" },
};

const hasWebGPU = (): boolean => typeof navigator !== "undefined" && "gpu" in navigator;

/** Undo steps kept per build; resetReplacements() can always go back to the loaded file. */
const MAX_REPLACE_UNDO = 32;

const isAir = (id: string | undefined) => !id || /:(cave_|void_)?air$/.test(id);

// Copying palettes is only necessary for resolving overlaps. Check each time:
// direct native edits can add a region without advancing the viewer revision.
function regionResolver(wrapper: SchematicWrapper): SchematicBlocks | undefined {
	return wrapper.get_region_names?.()?.length === 1 ? undefined : new SchematicBlocks(wrapper);
}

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
	private navCube: NavCube | null = null;
	private materialCache: {
		schematic: SchematicObject;
		wrapper: SchematicWrapper;
		revision: number;
		counts: ReturnType<typeof countSchematicMaterials>;
	} | null = null;
	private flySpeedListeners = new Set<(speed: number) => void>();
	private highlight: THREE.LineSegments | null = null;
	private highlightingEntity = false;
	private highlightRequest = 0;
	private blockShapes?: BlockShapes;
	private source: any = null;
	private observedSource: any = null;
	private refreshLayerListener?: () => void;
	private pickedEntities?: {
		source: any;
		revision: number;
		read: ReturnType<SchematicBlocks["createBlockEntityReader"]>;
	};
	private pickedStates?: {
		source: any;
		revision: number;
		values: Map<string, string | undefined>;
	};
	private slice: any = null;
	private layers: LayerView | null = null;
	private layerGen = 0;
	private layerBuild = 0;
	private layerChain: Promise<void> = Promise.resolve();
	private layerRun?: { gen: number; promise: Promise<void> };
	private editChain: Promise<unknown> = Promise.resolve();
	private replaceUndo: { result: BlockReplaceResult; before: Uint8Array }[] = [];
	private originalSnapshot: Uint8Array | null = null;
	private viewBuild = 0;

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

		const defaultPacks: Record<string, { load: () => Promise<Blob>; priority?: number }> = {};
		// cache: "no-cache" — revalidate with the server's etag on every boot.
		// Default packs are hash-compared against the stored blob (see
		// ResourcePackManager), but that comparison is useless if fetch()
		// serves a stale pack.zip from the browser HTTP cache (max-age).
		const download = (url: string, name: string) => async () => {
			const res = await fetch(url, { cache: "no-cache" });
			if (!res.ok) throw new Error(`${name} fetch failed: ${res.status}`);
			return await res.blob();
		};
		const packUrl = this.options.vanillaPackUrl;
		if (packUrl) defaultPacks.vanillaPack = { load: download(packUrl, "vanillaPack") };
		// Lower priorities sit on top of vanilla's 0; the first pack listed is the top one.
		const extra = this.options.packs ?? [];
		extra.forEach(({ name, url }, i) => {
			defaultPacks[name] = { load: download(url, name), priority: i - extra.length };
		});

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
				vanillaPackAssetsUrl: this.options.vanillaPackAssetsUrl,
				...(this.options.rendererOptions || {}),
				showEntities: this.entitiesVisible,
				showEntityHitboxes: this.entityHitboxesVisible,
			} as any
		);
		this.renderer = renderer as any;
		renderer.eventEmitter.on("entitiesVisibilityChanged", (visible: boolean) => {
			if (!visible && this.highlightingEntity) this.highlightEntity(null);
		});
		// Plan and Explore handle movement keys themselves. Disable the raw
		// renderer's WASD glide layer so Orbit only uses pointer controls.
		const flavor: ViewerControls = this.options.controls ?? "orbit";
		try {
			const cm: any = renderer.cameraManager;
			if (flavor === "fps") {
				cm.switchControls("fly");
				cm.initializeFlyControls();
			} else {
				cm.switchControls("orbit");
				cm.disableOrbitKeyboardControls?.();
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
		// the renderer itself only follows window resizes
		this.ro = new ResizeObserver(() => {
			const r = this.renderer as any;
			if (!this.container.clientWidth || !this.container.clientHeight) return;
			r?.renderManager?.updateCanvasSize();
			// resizing clears the canvas; draw before this frame paints or it flashes black
			try {
				r?.renderManager?.render();
			} catch {
				/* not ready yet */
			}
		});
		this.ro.observe(this.container);
		this.options.onStatus?.({ phase: "ready", message: `mode: ${this.mode}` });
		return this;
	}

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
	 * so later visits only re-enable or re-rank the stored copy. Call before load(): a
	 * pack change after a build re-meshes everything.
	 */
	async ensureTopPack(url: string, name: string): Promise<void> {
		await this.ready();
		const packs = (this.renderer as any).packs;
		const all: { id: string; sourceUrl?: string; priority: number; enabled: boolean }[] =
			packs.getAllPacks();
		const [pack, ...extra] = all.filter((p) => p.sourceUrl === url);
		// lower priority wins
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

	/** Remove the displayed schematic, leaving an empty scene ready for the next load. */
	async unload(): Promise<void> {
		const gen = ++this.loadGen;
		const prev = this.loadChain;
		const run = (async () => {
			await prev.catch(() => {});
			if (gen !== this.loadGen) return;
			const r = this.renderer as any;
			this.layerGen++;
			this.layers = null;
			this.slice = null;
			this.observeLayerSource(null);
			this.pickedEntities = undefined;
			this.pickedStates = undefined;
			this.forgetReplacements();
			this.highlightBlock(null);
			this.source = null;
			this.currentUrl = null;
			this.materialCache = null;
			await r?.schematicManager?.removeAllSchematics?.();
			this.syncNavCube();
			r?.invalidate?.();
		})();
		this.loadChain = run;
		return run;
	}

	private async download(url: string): Promise<ArrayBuffer> {
		const res = await fetch(url);
		if (!res.ok) throw new Error(`fetch failed: ${res.status} ${url}`);
		const total = Number(res.headers.get("content-length")) || 0;
		if (!res.body || !total) return res.arrayBuffer();
		const reader = res.body.getReader();
		const chunks: Uint8Array[] = [];
		let size = 0;
		for (;;) {
			const { done, value } = await reader.read();
			if (done) break;
			chunks.push(value);
			size += value.length;
			// content-length is the compressed size when the response is gzipped
			this.options.onStatus?.({ phase: "fetching", progress: Math.min(size / total, 1) });
		}
		const out = new Uint8Array(size);
		let offset = 0;
		for (const chunk of chunks) {
			out.set(chunk, offset);
			offset += chunk.length;
		}
		return out.buffer;
	}

	private async doLoad(url: string, name?: string): Promise<void> {
		if (!this.renderer) await this.init();
		this.currentUrl = url;
		const displayName =
			name || new URL(url, location.href).pathname.split("/").pop() || "schematic";
		const r = this.renderer as any;
		const onBuild = ({ progress }: { progress: number }) =>
			this.options.onStatus?.({ phase: "building", progress });
		// The terrain can be shown before fluids, entities and surfaces finish.
		let previewed = false;
		const onPreview = () => {
			previewed = true;
			this.frameLoaded();
			this.options.onStatus?.({ phase: "preview", message: displayName });
		};
		try {
			this.options.onStatus?.({ phase: "fetching", message: displayName, progress: 0 });
			const buffer = await this.download(url);
			this.options.onStatus?.({ phase: "building", message: this.mode, progress: 0 });
			// The constructor's async initialize() may still be mid-flight; a 500 ms
			// poll for the manager here cost up to half a second per load.
			await r?.initialized;
			if (!r || !r.schematicManager) {
				throw new Error("renderer initialization did not complete (schematicManager missing)");
			}
			this.layerGen++;
			this.layers = null;
			this.slice = null;
			this.observeLayerSource(null);
			this.pickedEntities = undefined;
			this.pickedStates = undefined;
			this.forgetReplacements();
			this.source = null;
			r.eventEmitter.on("buildProgress", onBuild);
			r.eventEmitter.on("meshesPreview", onPreview);
			// NOTE: do NOT removeAllSchematics here — loadSchematics replaces the
			// current schematic itself in singleSchematicMode; a second, racing remove
			// disposed the in-flight build and the next render came up black
			await r.schematicManager.loadSchematics({
				[displayName]: () => Promise.resolve(buffer),
			});
			this.source = r.schematicManager.getAllSchematics()[0] ?? null;
			// loadSchematics resolves before the mesh build lands
			await this.source?.whenMeshesReady?.();
			this.materialCache = null;
			this.highlightBlock(null);
			this.syncNavCube();
			const wrapper = this.source?.schematicWrapper;
			this.shapes.clear();
			if (wrapper)
				void this.shapes.prefetch(fluidPaletteStates(new SchematicBlocks(wrapper).palette));
			if (!previewed) this.frameLoaded();
			this.options.onStatus?.({ phase: "done", message: displayName, progress: 1 });
		} catch (err) {
			this.options.onError?.(err);
			this.options.onStatus?.({ phase: "error", message: String(err) });
			throw err;
		} finally {
			r?.eventEmitter?.off("buildProgress", onBuild);
			r?.eventEmitter?.off("meshesPreview", onPreview);
		}
	}

	private frameLoaded(): void {
		const r = this.renderer as any;
		this.fitGrid();
		try {
			if (this.view) this.view.frame();
			else r.cameraManager?.focusOnSchematics({ animationDuration: 0 });
		} catch {
			/* framing optional */
		}
		try {
			r.renderManager?.render();
		} catch {
			/* */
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
		// The unused creative preset binds PointerLockControls to this canvas, so it
		// reacts to explore's pointer lock and covers the view with a "click to begin"
		// menu on every unlock.
		renderer.uiManager?.fpvOverlay?.remove();
		for (const control of cm.controls.values()) {
			if (control?.isLocked !== undefined) control.disconnect?.();
		}
		const camera = () => cm.activeCamera.camera as THREE.PerspectiveCamera;
		const controls = () => cm.controls.get(cm.activeControlKey) ?? null;
		this.grid = new FloorGrid();
		this.grid.setVisible(this.options.grid ?? true);
		renderer.sceneManager.scene.add(this.grid.mesh);
		this.view = new ViewController({
			canvas: this.canvas!,
			camera,
			controls,
			bounds: (visibleOnly) => this.worldBounds(visibleOnly),
			invalidate: () => renderer.invalidate(),
			setContinuous: (reason, active) => renderer.setContinuous(reason, active),
			onFlySpeedChange: (speed) => {
				for (const listener of this.flySpeedListeners) listener(speed);
			},
		});
		if (this.options.navCube ?? true) {
			this.navCube = new NavCube(this.container, {
				lookFrom: (direction) => this.view?.lookFrom(direction),
				dragOrbit: (dx, dy) => this.view?.dragOrbit(dx, dy),
				home: () => this.view?.frame(true),
			});
			this.syncNavCube();
			this.view.onModeChange(() => this.syncNavCube());
		}
		const focus = new THREE.Vector3();
		cm.frameHooks.add((dt: number) => {
			this.view?.update(dt);
			this.navCube?.update(camera());
			const target = controls()?.target;
			this.grid?.update(camera(), focus.copy(target ?? camera().position));
		});
	}

	private get shapes(): BlockShapes {
		return (this.blockShapes ??= new BlockShapes((state) =>
			(this.renderer as any).cubane.getBlockMesh(state, "plains", true, {})
		));
	}

	private syncNavCube(): void {
		this.navCube?.setVisible(this.view?.viewMode === "orbit" && !!this.schematic);
	}

	private get schematic(): any {
		return this.source ?? (this.renderer as any)?.schematicManager?.getAllSchematics?.()[0] ?? null;
	}

	private get displayedSchematic(): any {
		return this.slice ?? this.schematic;
	}

	private worldBounds(visibleOnly = false): THREE.Box3 | null {
		const schematic = visibleOnly ? this.displayedSchematic : this.schematic;
		const box = this.localBounds(schematic, visibleOnly);
		if (!box) return null;
		schematic.group.updateWorldMatrix(true, false);
		return box.applyMatrix4(schematic.group.matrixWorld);
	}

	private localBounds(schematic: any, visibleOnly: boolean): THREE.Box3 | null {
		const bounds = schematic?.getMeshTightBounds(true);
		if (!bounds) return null;
		const { min, max } = bounds;
		const low = new THREE.Vector3(...min);
		const high = new THREE.Vector3(...max);
		const clip = visibleOnly && schematic.getMeshRenderingBounds();
		if (clip?.enabled) {
			low.max(clip.min.clone().ceil());
			high.min(clip.max.clone().ceil().addScalar(-1));
		}
		if (low.x > high.x || low.y > high.y || low.z > high.z) return null;
		return new THREE.Box3(low.subScalar(0.5), high.addScalar(0.5));
	}

	private fitGrid(): void {
		const box = this.worldBounds();
		if (!this.grid || !box) return;
		this.grid.setGroundY(box.min.y);
		this.grid.setExtent(box.getSize(new THREE.Vector3()).length() / 2);
	}

	get viewMode(): ViewMode {
		return this.view?.viewMode ?? "orbit";
	}

	setViewMode(mode: ViewMode): void {
		this.view?.setViewMode(mode);
	}

	onViewModeChange(listener: (mode: ViewMode) => void): () => void {
		return this.view?.onModeChange(listener) ?? (() => {});
	}

	/** Camera position and look target in the schematic's block coordinates, to reproduce a view. */
	getCameraPose(): { position: number[]; target: number[] } | null {
		const r = this.renderer as any;
		const schematic = this.schematic;
		const camera: THREE.Camera | undefined = r?.cameraManager?.activeCamera?.camera;
		if (!schematic || !camera) return null;
		const controls = r.cameraManager.controls?.get?.(r.cameraManager.activeControlKey);
		const target: THREE.Vector3 = controls?.target
			? controls.target.clone()
			: camera.getWorldDirection(new THREE.Vector3()).multiplyScalar(10).add(camera.position);
		schematic.group.updateWorldMatrix(true, false);
		const toLocal = schematic.group.matrixWorld.clone().invert();
		const local = (v: THREE.Vector3) =>
			v
				.applyMatrix4(toLocal)
				.toArray()
				.map((n) => Math.round(n * 100) / 100);
		return { position: local(camera.position.clone()), target: local(target) };
	}

	resetView(): void {
		this.view?.frame();
	}

	setPointerLock(enabled: boolean): void {
		this.view?.setPointerLock(enabled);
	}

	/** Capture the mouse now (must run inside a click or key handler). */
	lockPointer(): void {
		this.view?.lockPointer();
	}

	get lookSensitivity(): number {
		return this.view?.lookSensitivity ?? DEFAULT_LOOK_SENSITIVITY;
	}

	setLookSensitivity(multiplier: number): void {
		if (this.view && Number.isFinite(multiplier))
			this.view.lookSensitivity = Math.max(0.05, multiplier);
	}

	get pointerLock(): boolean {
		return this.view?.pointerLock ?? false;
	}

	flyMove(forward: number, strafe: number): void {
		this.view?.flyMove(forward, strafe);
	}

	flyVertical(vertical: number): void {
		this.view?.flyVertical(vertical);
	}

	get flySpeed(): number {
		return this.view?.flySpeed ?? DEFAULT_FLY_SPEED;
	}

	setFlySpeed(blocksPerSecond: number): void {
		this.view?.setFlySpeed(blocksPerSecond);
	}

	/** Follow Explore speed changes from scrolling and from setFlySpeed(). */
	onFlySpeedChange(listener: (speed: number) => void): () => void {
		this.flySpeedListeners.add(listener);
		return () => this.flySpeedListeners.delete(listener);
	}

	setGridVisible(visible: boolean): void {
		this.grid?.setVisible(visible);
		(this.renderer as any)?.invalidate();
	}

	get gridVisible(): boolean {
		return this.grid?.visible ?? false;
	}

	setEntitiesVisible(visible: boolean): void {
		if (this.renderer) this.renderer.setEntitiesVisible(visible);
		else this.options = { ...this.options, entitiesVisible: visible };
	}

	get entitiesVisible(): boolean {
		return (
			this.renderer?.options.showEntities ??
			this.options.entitiesVisible ??
			this.options.rendererOptions?.showEntities !== false
		);
	}

	setEntityHitboxesVisible(visible: boolean): void {
		if (this.renderer) this.renderer.setEntityHitboxesVisible(visible);
		else this.options = { ...this.options, entityHitboxes: visible };
	}

	get entityHitboxesVisible(): boolean {
		return (
			this.renderer?.options.showEntityHitboxes ??
			this.options.entityHitboxes ??
			this.options.rendererOptions?.showEntityHitboxes === true
		);
	}

	/** Inclusive Y range of the complete schematic. */
	get layerRange(): { min: number; max: number } | null {
		return this.getLayerRange();
	}

	/** Inclusive occupied range of the complete schematic along the chosen axis. */
	getLayerRange(axis: LayerAxis = "y"): { min: number; max: number } | null {
		const bounds = this.schematic?.getTightBounds(true);
		const index = LAYER_AXIS_INDEX[axis];
		return bounds ? { min: bounds.min[index], max: bounds.max[index] } : null;
	}

	get layerView(): LayerView | null {
		return this.layers;
	}

	/**
	 * Show the build layer by layer (null shows everything). The visible layers are
	 * meshed with bounds so cut faces get real tops; rapid calls collapse to
	 * the latest one.
	 */
	setLayerView(view: LayerView | null): Promise<void> {
		this.layers = view && { ...view };
		return this.queueLayerPass(++this.layerGen);
	}

	private queueLayerPass(gen: number): Promise<void> {
		if (this.layerRun?.gen === gen) return this.layerRun.promise;
		const run = this.layerChain
			.catch(() => {})
			.then(async () => {
				try {
					const source = this.source;
					let applied: LayerSourceVersion | undefined;
					do {
						if (gen !== this.layerGen || !this.renderer || !source) return;
						applied = await this.applyLayers(gen);
					} while (
						source === this.source &&
						(!applied ||
							applied.wrapper !== source.schematicWrapper ||
							applied.revision !== source.schematicRevision)
					);
				} finally {
					if (this.layerRun?.gen === gen) this.layerRun = undefined;
				}
			});
		this.layerChain = run;
		this.layerRun = { gen, promise: run };
		return run;
	}

	private async applyLayers(gen: number): Promise<LayerSourceVersion | undefined> {
		const r = this.renderer as any;
		const source = this.source;
		if (!r || !source) return;
		const current = () => gen === this.layerGen && this.source === source;
		const previous = this.slice;
		if (previous) await previous.getMeshes();
		if (!current()) return;
		this.observeLayerSource(source);
		const wrapper = source.schematicWrapper;
		const revision = source.schematicRevision;
		const valid = () => current() && source.schematicWrapper === wrapper;
		const clip = getLayerClip(source.getTightBounds(true), this.layers);
		// After an edit to a build on screen with nothing sliced, rebuild the whole view
		// off-screen too and swap it in when ready, so the build never blinks out. The next
		// pass rebuilds the hidden source in place and swaps back, so at most two builds
		// exist at once. A source that was never built still builds in place.
		const fullView =
			!clip &&
			!previous &&
			source.visible &&
			source.hasBuiltMeshes &&
			source.group.visible &&
			source.hasOutdatedMeshes;
		let next: any = null;
		try {
			if (clip || fullView) {
				const build = (this.layerBuild ??= 0) + 1;
				this.layerBuild = build;
				const label = clip
					? `layers ${build}`
					: `view ${(this.viewBuild = (this.viewBuild ?? 0) + 1)}`;
				next = new source.constructor(r, `${source.name} [${label}]`, wrapper, {
					layerSourceBounds: clip ?? undefined,
					rotation: source.group.rotation,
					scale: source.group.scale,
					opacity: source.opacity,
					boundsSource: source,
				});
				next.suppressRendering(true);
				next.setPosition(source.group.position.clone());
				next.hiddenCells = new Set(source.hiddenCells);
				r.schematicManager.addSchematic(next, false);
				await next.whenMeshesReady();
			}
			if (previous && valid()) await previous.getMeshes();
			while (valid() && next?.hasOutdatedMeshes) {
				if (clip) {
					const updatedClip = getLayerClip(source.getTightBounds(true), this.layers);
					if (!updatedClip) return;
					next.setLayerSourceBounds(updatedClip);
				}
				await next.refreshOutdatedMeshes();
			}
			while (valid() && !next && source.visible && source.hasOutdatedMeshes)
				await source.refreshOutdatedMeshes();
			if (!valid() || (!next && this.layers && revision !== source.schematicRevision)) return;

			const applied = { wrapper, revision: source.schematicRevision };
			previous?.suppressRendering(true);
			this.slice = next;
			source.suppressRendering(!!next);
			next?.suppressRendering(false);
			this.highlightBlock(null);
			r.invalidate();
			if (previous) await r.schematicManager.removeSchematic(previous.id);
			return applied;
		} catch (error) {
			if (valid()) throw error;
		} finally {
			if (next && this.slice !== next) await r.schematicManager.removeSchematic(next.id);
		}
	}

	private observeLayerSource(source: any): void {
		if (source === this.observedSource) return;
		if (this.refreshLayerListener)
			this.observedSource?.off("schematicChanged", this.refreshLayerListener);
		this.observedSource = source;
		if (!source) return;
		this.refreshLayerListener ??= () => {
			if (this.layers)
				void this.queueLayerPass(this.layerGen).catch((error) => this.options?.onError?.(error));
		};
		source.on("schematicChanged", this.refreshLayerListener);
	}

	private readMaterialCounts() {
		const schematic = this.schematic;
		const wrapper = schematic?.schematicWrapper;
		if (!wrapper) return;
		const revision = schematic.schematicRevision;
		const cached = this.materialCache;
		if (
			cached &&
			cached.schematic === schematic &&
			cached.wrapper === wrapper &&
			cached.revision === revision
		)
			return cached.counts;
		const counts = countSchematicMaterials(
			new SchematicBlocks(wrapper),
			() => wrapper.get_entities?.() ?? []
		);
		this.materialCache = { schematic, wrapper, revision, counts };
		return counts;
	}

	/** Block counts of the loaded schematic, most common first (air excluded). */
	getMaterials(): MaterialCount[] {
		return this.readMaterialCounts()?.blocks ?? [];
	}

	/** Inventory items represented by placed blocks and entities, grouped by item ID. */
	getMaterialItems(): MaterialItemCount[] {
		return this.getMaterialList().items;
	}

	/** Inventory items and setup requirements for the loaded schematic. */
	getMaterialList(): MaterialList {
		const list = this.readMaterialCounts()?.getMaterialList();
		return {
			items: list?.items.map((item) => ({ ...item })) ?? [],
			notes: list?.notes.map((note) => ({ ...note })) ?? [],
		};
	}

	/**
	 * Replace blocks in the loaded build, like Schematic Preview's block swap. `from` is a
	 * block id or state ("oak_stairs", "minecraft:lever[face=wall]"); a state matches
	 * every block with that id and those property values. `to` is the new block or state.
	 * The view rebuilds off-screen and swaps in when ready; materials, picking and
	 * exports follow the replaced blocks. Undo with undoReplace(), or resetReplacements().
	 */
	replaceBlocks(
		from: string,
		to: string,
		options: BlockReplaceOptions = {}
	): Promise<BlockReplaceResult> {
		return this.queueEdit(() => this.replaceNow(from, to, options));
	}

	/** Replace one block (e.g. the picked one) with another block or state. */
	replaceBlockAt(
		position: { x: number; y: number; z: number },
		to: string,
		options: Omit<BlockReplaceOptions, "positions" | "bounds"> = {}
	): Promise<BlockReplaceResult> {
		return this.queueEdit(async () => {
			const wrapper = this.source?.schematicWrapper;
			if (!wrapper) throw new Error("no schematic loaded");
			const { x, y, z } = position;
			const state = new SchematicBlocks(wrapper).readState(x, y, z);
			if (!state || isAir(parseBlockState(state).id))
				return { from: "minecraft:air", to: formatBlockState(parseBlockState(to)), count: 0 };
			return this.replaceNow(state, to, { ...options, positions: [position] });
		});
	}

	private async replaceNow(
		from: string,
		to: string,
		options: BlockReplaceOptions
	): Promise<BlockReplaceResult> {
		const source = this.source;
		const wrapper = source?.schematicWrapper;
		if (!source || !wrapper) throw new Error("no schematic loaded");
		const pattern = parseBlockState(from);
		const target = parseBlockState(to);
		if (isAir(pattern.id)) throw new Error("air can't be replaced, only replaced with");
		if (!isAir(target.id) && !isKnownBlock(target.id) && !(await this.blockKeys(target.id)))
			throw new Error(`unknown block: ${to}`);
		const result: BlockReplaceResult = {
			from: formatBlockState(pattern),
			to: formatBlockState(target),
			count: 0,
		};

		const blocks = new SchematicBlocks(wrapper);
		const matched = new Map<string, BlockStateParts | null>();
		const match = (state: string | undefined): BlockStateParts | null => {
			if (!state) return null;
			let parts = matched.get(state);
			if (parts === undefined) {
				try {
					const parsed = parseBlockState(state);
					parts = matchesBlockState(pattern, parsed) ? parsed : null;
				} catch {
					parts = null; // a state this parser can't read can't match the pattern either
				}
				matched.set(state, parts);
			}
			return parts;
		};
		const { bounds } = options;
		const inBounds = (x: number, y: number, z: number) =>
			!bounds ||
			(x >= bounds.min[0] &&
				x <= bounds.max[0] &&
				y >= bounds.min[1] &&
				y <= bounds.max[1] &&
				z >= bounds.min[2] &&
				z <= bounds.max[2]);
		const cells: [number, number, number, string][] = [];
		if (options.positions) {
			const seen = new Set<string>();
			for (const { x, y, z } of options.positions) {
				const key = `${x},${y},${z}`;
				if (seen.has(key) || !inBounds(x, y, z)) continue;
				seen.add(key);
				const state = blocks.readState(x, y, z);
				if (match(state)) cells.push([x, y, z, state!]);
			}
		} else {
			const states = blocks.palette.map((entry) => {
				const state = paletteState(entry);
				return match(state) ? state : null;
			});
			blocks.forEachBlock((x, y, z, index) => {
				const state = states[index];
				if (state && inBounds(x, y, z)) cells.push([x, y, z, state]);
			});
		}

		const keep = options.keepProperties ?? true;
		const keys = (id: string) => this.blockKeys(id);
		const replacements = new Map<string, string>();
		for (const state of new Set(cells.map((cell) => cell[3])))
			replacements.set(state, await replacementState(match(state)!, target, keep, keys));
		const updates: [[number, number, number], string][] = [];
		for (const [x, y, z, state] of cells) {
			const next = replacements.get(state)!;
			if (next !== state) updates.push([[x, y, z], next]);
		}
		result.count = updates.length;
		if (!updates.length) return result;

		const before: Uint8Array = wrapper.toSnapshot();
		await source.writeBlockStates(updates);
		if (this.source !== source) return result;
		this.originalSnapshot ??= before;
		const undo = (this.replaceUndo ??= []);
		undo.push({ result, before });
		// Keep the reset point; older undo steps go first when the stack gets long.
		if (undo.length > MAX_REPLACE_UNDO) undo.shift();
		await this.refreshView();
		return result;
	}

	/** Replacements still applied, oldest first (undo steps beyond the limit drop off). */
	get replacements(): readonly BlockReplaceResult[] {
		return (this.replaceUndo ?? []).map(({ result }) => result);
	}

	/** True when the build differs from how it was loaded because of replaceBlocks(). */
	get hasReplacements(): boolean {
		return this.originalSnapshot != null;
	}

	/** Undo the latest replacement. Resolves false when there is nothing to undo. */
	undoReplace(): Promise<boolean> {
		return this.queueEdit(async () => {
			const step = this.replaceUndo?.pop();
			const source = this.source;
			if (!step || !source) return false;
			await source.restoreSnapshot(step.before);
			if (step.before === this.originalSnapshot) this.originalSnapshot = null;
			await this.refreshView();
			return true;
		});
	}

	/** Put every replaced block back the way the file was loaded. */
	resetReplacements(): Promise<boolean> {
		return this.queueEdit(async () => {
			const original = this.originalSnapshot;
			const source = this.source;
			if (!original || !source) return false;
			await source.restoreSnapshot(original);
			this.forgetReplacements();
			await this.refreshView();
			return true;
		});
	}

	private forgetReplacements(): void {
		this.replaceUndo = [];
		this.originalSnapshot = null;
		this.blockKeyCache?.clear();
	}

	/** Edits run one at a time, after the current load. */
	private queueEdit<T>(edit: () => Promise<T>): Promise<T> {
		const run = Promise.all([this.loadChain, this.editChain])
			.catch(() => {})
			.then(edit);
		this.editChain = run.catch(() => {});
		return run;
	}

	/** Rebuild what is shown (layers included) after the blocks changed. */
	private refreshView(): Promise<void> {
		return this.queueLayerPass(++this.layerGen);
	}

	private blockKeyCache?: Map<string, Promise<ReadonlySet<string> | null>>;

	/** Property names a block's blockstate uses in the active resource packs. */
	private blockKeys(id: string): Promise<ReadonlySet<string> | null> {
		const cache = (this.blockKeyCache ??= new Map());
		let keys = cache.get(id);
		if (!keys) {
			keys = (async () => {
				try {
					const loader = (this.renderer as any)?.cubane?.getAssetLoader?.();
					const definition = await loader?.getBlockState?.(id);
					if (!definition || (!definition.variants && !definition.multipart)) return null;
					return blockStatePropertyKeys(definition);
				} catch {
					return null;
				}
			})();
			cache.set(id, keys);
		}
		return keys;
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

	private viewRay(clientX: number, clientY: number) {
		const schematic = this.displayedSchematic;
		const cm = (this.renderer as any)?.cameraManager;
		if (!schematic || !cm || !this.canvas || this.slice?.hasOutdatedMeshes) return null;
		const rect = this.canvas.getBoundingClientRect();
		const ndc = new THREE.Vector2(
			((clientX - rect.left) / rect.width) * 2 - 1,
			-((clientY - rect.top) / rect.height) * 2 + 1
		);
		const raycaster = new THREE.Raycaster();
		raycaster.setFromCamera(ndc, cm.activeCamera.camera);
		schematic.group.updateWorldMatrix(true, false);
		return raycaster;
	}

	/** The nearest visible entity or block under a viewport point (client coordinates). */
	pick(clientX: number, clientY: number): PickedTarget | null {
		const raycaster = this.viewRay(clientX, clientY);
		if (!raycaster) return null;
		const hit = this.displayedSchematic.pickEntity(raycaster);
		const block = this.traceBlock(raycaster.ray, hit?.distance);
		return block ? { kind: "block", ...block } : (hit?.entity ?? null);
	}

	/** Block-only picking for block editing, even when an entity is in front. */
	pickBlock(clientX: number, clientY: number): PickedBlock | null {
		const raycaster = this.viewRay(clientX, clientY);
		return raycaster ? this.traceBlock(raycaster.ray) : null;
	}

	// Step through the grid because the GPU path's geometry cannot be raycast by Three.js.
	private traceBlock(worldRay: THREE.Ray, entityDistance?: number): PickedBlock | null {
		const schematic = this.displayedSchematic;
		const box = this.localBounds(schematic, true);
		if (!box) return null;
		const inverse = schematic.group.matrixWorld.clone().invert();
		const ray = worldRay.clone().applyMatrix4(inverse);
		const limit =
			entityDistance === undefined
				? Infinity
				: worldRay
						.at(entityDistance, new THREE.Vector3())
						.applyMatrix4(inverse)
						.distanceTo(ray.origin);
		const entry = box.containsPoint(ray.origin)
			? ray.origin.clone()
			: ray.intersectBox(box, new THREE.Vector3());
		if (!entry) return null;

		const p = entry.addScalar(0.5).addScaledVector(ray.direction, 1e-4);
		const cell = new THREE.Vector3(Math.floor(p.x), Math.floor(p.y), Math.floor(p.z));
		const dir = ray.direction;
		const step = new THREE.Vector3(Math.sign(dir.x), Math.sign(dir.y), Math.sign(dir.z));
		const delta = new THREE.Vector3(Math.abs(1 / dir.x), Math.abs(1 / dir.y), Math.abs(1 / dir.z));
		const next = (pos: number, c: number, d: number) => (d > 0 ? c + 1 - pos : pos - c);
		const tMax = new THREE.Vector3(
			step.x ? next(p.x, cell.x, dir.x) * delta.x : Infinity,
			step.y ? next(p.y, cell.y, dir.y) * delta.y : Infinity,
			step.z ? next(p.z, cell.z, dir.z) * delta.z : Infinity
		);
		const wrapper: SchematicWrapper = schematic.schematicWrapper;
		const blocks = regionResolver(wrapper);
		const revision = schematic.schematicRevision;
		let cache = this.pickedStates;
		if (!cache || cache.source !== wrapper || cache.revision !== revision) {
			cache = { source: wrapper, revision, values: new Map() };
			this.pickedStates = cache;
		}
		const { values } = cache;
		const memoize = (position: [number, number, number], read: () => string | undefined) => {
			const key = position.join(",");
			if (values.has(key)) return values.get(key);
			if (values.size === 256) values.clear();
			const state = read();
			values.set(key, state);
			return state;
		};
		const hiddenCells = schematic.hiddenCells;
		const size = box.getSize(new THREE.Vector3()).length() + 2;
		const local = new THREE.Ray();
		for (let i = 0; i < size * 3; i++) {
			if (!box.containsPoint(cell)) break;
			if (!hiddenCells?.has(`${cell.x},${cell.y},${cell.z}`)) {
				const state = blocks
					? blocks.readState(cell.x, cell.y, cell.z, memoize)
					: wrapper.get_block_string(cell.x, cell.y, cell.z);
				if (state && isPickable(state)) {
					local.origin.copy(ray.origin).sub(cell);
					local.direction.copy(ray.direction);
					const distance = this.shapes.distance(state, local);
					if (Number.isFinite(distance))
						return distance <= limit ? this.describeBlock(blocks, cell, state) : null;
				}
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

	private describeBlock(
		blocks: SchematicBlocks | undefined,
		cell: THREE.Vector3,
		state: string
	): PickedBlock {
		const [id, props = ""] = state.replace(/\]$/, "").split("[");
		const properties: Record<string, string> = {};
		for (const pair of props.split(",")) {
			const [key, value] = pair.split("=");
			if (key && value !== undefined) properties[key] = value;
		}
		let blockEntity: unknown;
		try {
			blockEntity = this.readPickedEntity(blocks, cell);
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

	private readPickedEntity(blocks: SchematicBlocks | undefined, { x, y, z }: THREE.Vector3) {
		const source = this.displayedSchematic;
		const wrapper: SchematicWrapper = source.schematicWrapper;
		if (!blocks) return wrapper.get_block_entity?.(x, y, z) ?? undefined;
		return blocks.readBlockEntity(x, y, z, undefined, (position) => {
			const revision = source.schematicRevision;
			let cache = this.pickedEntities;
			if (!cache || cache.source !== wrapper || cache.revision !== revision) {
				cache = {
					source: wrapper,
					revision,
					read: blocks.createBlockEntityReader(),
				};
				this.pickedEntities = cache;
			}
			return cache.read(position);
		});
	}

	/** Outline a result from pick(). Results from an earlier view clear the outline. */
	highlightEntity(entity: PickedEntity | null): void {
		const bounds =
			entity && this.entitiesVisible ? this.displayedSchematic?.entityBounds(entity) : null;
		this.highlightRequest++;
		this.highlightingEntity = !!bounds;
		this.highlightBox(bounds, ENTITY_HIGHLIGHT, 1 / HIGHLIGHT_SIZE);
	}

	highlightBlock(position: { x: number; y: number; z: number } | null): void {
		const request = ++this.highlightRequest;
		this.highlightingEntity = false;
		const schematic = this.displayedSchematic;
		if (!position || !schematic) return this.highlightBox(null);
		const { x, y, z } = position;
		const offset = new THREE.Vector3(x, y, z);
		if (this.slice && !this.localBounds(this.slice, true)?.containsPoint(offset))
			return this.highlightBox(null);
		const wrapper: SchematicWrapper = schematic.schematicWrapper;
		const blocks = regionResolver(wrapper);
		const state = blocks ? blocks.readState(x, y, z) : wrapper.get_block_string(x, y, z);
		const { shapes } = this;
		if (state && isPickable(state) && !shapes.has(state))
			void shapes.prefetch([state]).then(() => {
				if (request === this.highlightRequest && shapes.has(state))
					this.highlightBlock({ x, y, z });
			});
		this.highlightBox(
			this.shapes
				.box(state ?? "")
				.clone()
				.translate(offset)
		);
	}

	private highlightBox(shape: THREE.Box3 | null, color = 0xffffff, scale = 1): void {
		const renderer = this.renderer as any;
		const schematic = this.displayedSchematic;
		if (!renderer || (!shape && !this.highlight)) return;
		if (!this.highlight) {
			const edges = new THREE.EdgesGeometry(
				new THREE.BoxGeometry(HIGHLIGHT_SIZE, HIGHLIGHT_SIZE, HIGHLIGHT_SIZE)
			);
			this.highlight = new THREE.LineSegments(
				edges,
				new THREE.LineBasicMaterial({ color: 0xffffff, depthTest: false, transparent: true })
			);
			this.highlight.renderOrder = 999;
			this.highlight.raycast = () => {};
			this.highlight.matrixAutoUpdate = false;
			renderer.sceneManager.scene.add(this.highlight);
		}
		(this.highlight.material as THREE.LineBasicMaterial).color.setHex(color);
		this.highlight.visible = !!shape && !!schematic;
		if (shape && schematic) {
			schematic.group.updateWorldMatrix(true, false);
			this.highlight.parent?.updateWorldMatrix(true, false);
			const size = shape
				.getSize(new THREE.Vector3())
				.max(new THREE.Vector3(0.02, 0.02, 0.02))
				.multiplyScalar(scale);
			const center = shape.getCenter(new THREE.Vector3());
			this.highlight.matrix
				.compose(center, new THREE.Quaternion(), size)
				.premultiply(schematic.group.matrixWorld);
			if (this.highlight.parent)
				this.highlight.matrix.premultiply(this.highlight.parent.matrixWorld.clone().invert());
			this.highlight.matrixWorldNeedsUpdate = true;
		}
		renderer.invalidate();
	}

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
		this.materialCache = null;
		this.layerGen++;
		this.observeLayerSource(null);
		this.pickedEntities = undefined;
		this.pickedStates = undefined;
		this.forgetReplacements();
		this.ro?.disconnect();
		this.view?.dispose();
		this.flySpeedListeners.clear();
		this.navCube?.dispose();
		this.navCube = null;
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
