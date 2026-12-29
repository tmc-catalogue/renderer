import { SchematicRenderer } from "./SchematicRenderer";
import type { PickedEntity } from "./meshing/EntityPicking";
import { type ViewMode } from "./viewer/ViewController";
import { type MaterialItemCount, type MaterialList } from "./viewer/MaterialItems";
export type { ViewMode };
export type { PickedEntity };
export type PickedTarget = (PickedBlock & {
    kind: "block";
}) | PickedEntity;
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
    packs?: Array<{
        name: string;
        url: string;
    }>;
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
    position: {
        x: number;
        y: number;
        z: number;
    };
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
    positions?: ReadonlyArray<{
        x: number;
        y: number;
        z: number;
    }>;
    /** Only matches inside this box (inclusive, schematic coordinates). */
    bounds?: {
        min: [number, number, number];
        max: [number, number, number];
    };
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
export type SchematicFormat = "litematic" | "schem" | "mcstructure";
export declare class SchematicViewer {
    private container;
    private options;
    private renderer;
    private canvas;
    private ro;
    private mode;
    private currentUrl;
    private loadGen;
    private loadChain;
    private grid;
    private view;
    private navCube;
    private materialCache;
    private flySpeedListeners;
    private highlight;
    private highlightingEntity;
    private highlightRequest;
    private blockShapes?;
    private source;
    private observedSource;
    private refreshLayerListener?;
    private pickedEntities?;
    private pickedStates?;
    private slice;
    private layers;
    private layerGen;
    private layerBuild;
    private layerChain;
    private layerRun?;
    private editChain;
    private replaceUndo;
    private originalSnapshot;
    private viewBuild;
    constructor(container: HTMLElement, options?: SchematicViewerOptions);
    private resolveMode;
    /** Create the canvas + renderer. Resolves when ready to load. */
    init(): Promise<SchematicViewer>;
    ready(): Promise<void>;
    /**
     * Install a resource pack above every other pack, once. Packs persist in IndexedDB,
     * so later visits only re-enable or re-rank the stored copy. Call before load(): a
     * pack change after a build re-meshes everything.
     */
    ensureTopPack(url: string, name: string): Promise<void>;
    /** Fetch (and gunzip if needed) a schematic URL and build it.
     * Loads are SERIALIZED and latest-wins: the page's default autoload can still be
     * mid-flight when the user drag-drops — unserialized, the slower default finished
     * last and silently replaced the dropped file. */
    load(url: string, name?: string): Promise<void>;
    /** Remove the displayed schematic, leaving an empty scene ready for the next load. */
    unload(): Promise<void>;
    private download;
    private doLoad;
    private frameLoaded;
    /** Switch build mode (rebuilds the current schematic). */
    setMode(mode: ViewerMode): Promise<void>;
    private setupNavigation;
    private get shapes();
    private syncNavCube;
    private get schematic();
    private get displayedSchematic();
    private worldBounds;
    private localBounds;
    private fitGrid;
    get viewMode(): ViewMode;
    setViewMode(mode: ViewMode): void;
    onViewModeChange(listener: (mode: ViewMode) => void): () => void;
    /** Camera position and look target in the schematic's block coordinates, to reproduce a view. */
    getCameraPose(): {
        position: number[];
        target: number[];
    } | null;
    resetView(): void;
    setPointerLock(enabled: boolean): void;
    /** Capture the mouse now (must run inside a click or key handler). */
    lockPointer(): void;
    get lookSensitivity(): number;
    setLookSensitivity(multiplier: number): void;
    get pointerLock(): boolean;
    flyMove(forward: number, strafe: number): void;
    flyVertical(vertical: number): void;
    get flySpeed(): number;
    setFlySpeed(blocksPerSecond: number): void;
    /** Follow Explore speed changes from scrolling and from setFlySpeed(). */
    onFlySpeedChange(listener: (speed: number) => void): () => void;
    setGridVisible(visible: boolean): void;
    get gridVisible(): boolean;
    setEntitiesVisible(visible: boolean): void;
    get entitiesVisible(): boolean;
    setEntityHitboxesVisible(visible: boolean): void;
    get entityHitboxesVisible(): boolean;
    /** Inclusive Y range of the complete schematic. */
    get layerRange(): {
        min: number;
        max: number;
    } | null;
    /** Inclusive occupied range of the complete schematic along the chosen axis. */
    getLayerRange(axis?: LayerAxis): {
        min: number;
        max: number;
    } | null;
    get layerView(): LayerView | null;
    /**
     * Show the build layer by layer (null shows everything). The visible layers are
     * meshed with bounds so cut faces get real tops; rapid calls collapse to
     * the latest one.
     */
    setLayerView(view: LayerView | null): Promise<void>;
    private queueLayerPass;
    private applyLayers;
    private observeLayerSource;
    private readMaterialCounts;
    /** Block counts of the loaded schematic, most common first (air excluded). */
    getMaterials(): MaterialCount[];
    /** Inventory items represented by placed blocks and entities, grouped by item ID. */
    getMaterialItems(): MaterialItemCount[];
    /** Inventory items and setup requirements for the loaded schematic. */
    getMaterialList(): MaterialList;
    /**
     * Replace blocks in the loaded build, like Schematic Preview's block swap. `from` is a
     * block id or state ("oak_stairs", "minecraft:lever[face=wall]"); a state matches
     * every block with that id and those property values. `to` is the new block or state.
     * The view rebuilds off-screen and swaps in when ready; materials, picking and
     * exports follow the replaced blocks. Undo with undoReplace(), or resetReplacements().
     */
    replaceBlocks(from: string, to: string, options?: BlockReplaceOptions): Promise<BlockReplaceResult>;
    /** Replace one block (e.g. the picked one) with another block or state. */
    replaceBlockAt(position: {
        x: number;
        y: number;
        z: number;
    }, to: string, options?: Omit<BlockReplaceOptions, "positions" | "bounds">): Promise<BlockReplaceResult>;
    private replaceNow;
    /** Replacements still applied, oldest first (undo steps beyond the limit drop off). */
    get replacements(): readonly BlockReplaceResult[];
    /** True when the build differs from how it was loaded because of replaceBlocks(). */
    get hasReplacements(): boolean;
    /** Undo the latest replacement. Resolves false when there is nothing to undo. */
    undoReplace(): Promise<boolean>;
    /** Put every replaced block back the way the file was loaded. */
    resetReplacements(): Promise<boolean>;
    private forgetReplacements;
    /** Edits run one at a time, after the current load. */
    private queueEdit;
    /** Rebuild what is shown (layers included) after the blocks changed. */
    private refreshView;
    private blockKeyCache?;
    /** Property names a block's blockstate uses in the active resource packs. */
    private blockKeys;
    getInfo(): SchematicInfo | null;
    private viewRay;
    /** The nearest visible entity or block under a viewport point (client coordinates). */
    pick(clientX: number, clientY: number): PickedTarget | null;
    /** Block-only picking for block editing, even when an entity is in front. */
    pickBlock(clientX: number, clientY: number): PickedBlock | null;
    private traceBlock;
    private describeBlock;
    private readPickedEntity;
    /** Outline a result from pick(). Results from an earlier view clear the outline. */
    highlightEntity(entity: PickedEntity | null): void;
    highlightBlock(position: {
        x: number;
        y: number;
        z: number;
    } | null): void;
    private highlightBox;
    exportAs(format: SchematicFormat): {
        blob: Blob;
        filename: string;
    };
    /** PNG of the current view at the canvas resolution (or a given size). */
    screenshot(options?: {
        width?: number;
        height?: number;
        transparent?: boolean;
    }): Promise<Blob>;
    get activeMode(): string;
    get raw(): SchematicRenderer | null;
    dispose(): void;
}
export declare function createSchematicViewer(container: HTMLElement, options?: SchematicViewerOptions): SchematicViewer;
//# sourceMappingURL=viewer.d.ts.map