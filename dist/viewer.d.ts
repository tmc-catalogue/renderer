import { SchematicRenderer } from "./SchematicRenderer";
import { type ViewMode } from "./viewer/ViewController";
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
    onStatus?: (status: {
        phase: string;
        message?: string;
    }) => void;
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
    /** Tight size of the placed blocks (width, height, length). */
    size: [number, number, number];
    blockCount: number;
    uniqueBlocks: number;
    regions: string[];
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
    private materialCache;
    private highlight;
    constructor(container: HTMLElement, options?: SchematicViewerOptions);
    private resolveMode;
    /** Create the canvas + renderer. Resolves when ready to load. */
    init(): Promise<SchematicViewer>;
    /** Resolves once packs are restored and the renderer can build. */
    ready(): Promise<void>;
    /**
     * Install a resource pack above every other pack, once. Packs persist in IndexedDB,
     * so later visits only re-enable / re-rank the stored copy (and prune duplicates
     * older builds stacked up). Lower priority wins; an unset one lands under vanilla.
     * Call before load() so the first build already uses it (a pack change after a
     * build re-meshes everything).
     */
    ensureTopPack(url: string, name: string): Promise<void>;
    /** Fetch (and gunzip if needed) a schematic URL and build it.
     * Loads are SERIALIZED and latest-wins: the page's default autoload can still be
     * mid-flight when the user drag-drops — unserialized, the slower default finished
     * last and silently replaced the dropped file. */
    load(url: string, name?: string): Promise<void>;
    private doLoad;
    /** Switch build mode (rebuilds the current schematic). */
    setMode(mode: ViewerMode): Promise<void>;
    private setupNavigation;
    /** The loaded schematic (single-schematic mode keeps exactly one). */
    private get schematic();
    /** World-space box around the placed blocks. */
    private worldBounds;
    private fitGrid;
    get viewMode(): ViewMode;
    /** Glide to orbit (3/4 view), plan (top-down) or explore (free flight). */
    setViewMode(mode: ViewMode): void;
    onViewModeChange(listener: (mode: ViewMode) => void): () => void;
    /** Re-frame the build from the default angle. */
    resetView(): void;
    /** Touch joystick input for explore mode, each axis in -1..1. */
    flyMove(forward: number, strafe: number): void;
    flyVertical(vertical: number): void;
    setFlySpeed(blocksPerSecond: number): void;
    setGridVisible(visible: boolean): void;
    get gridVisible(): boolean;
    /** Block counts of the loaded schematic, most common first (air excluded). */
    getMaterials(): MaterialCount[];
    getInfo(): SchematicInfo | null;
    /**
     * The block under a viewport point (client coordinates), found by stepping the
     * view ray through the block grid. Works for every build mode, including the
     * GPU path whose geometry three.js cannot raycast.
     */
    pickBlock(clientX: number, clientY: number): PickedBlock | null;
    private describeBlock;
    /** Outline one block (schematic coordinates), or clear the outline with null. */
    highlightBlock(position: {
        x: number;
        y: number;
        z: number;
    } | null): void;
    /** Re-encode the loaded schematic in another format. */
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