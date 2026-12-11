import * as THREE from "three";
import { type FaceMaterialRecipe } from "../cubane/BlockMeshBuilder";
import type { ProcessedBlockGeometry } from "../types";
/**
 * Persisted block-state models. Building a model per palette entry dominated
 * load time; geometry plus material recipes replay in a fraction of that.
 * Bump the version whenever model building changes its output.
 */
export declare const PALETTE_CACHE_VERSION = 2;
interface CachedAttribute {
    array: Float32Array | Uint32Array | Uint16Array | Uint8Array | Int16Array | Int8Array;
    itemSize: number;
    normalized: boolean;
}
interface CachedPart {
    attributes: Record<string, CachedAttribute>;
    index: Uint16Array | Uint32Array | null;
    recipe: FaceMaterialRecipe;
    transparent: boolean;
    depthWrite: boolean;
    alphaTest: number;
    opacity: number;
    side: THREE.Side;
}
/** Parts are relative to the model root; matrix is the root's own transform. */
export interface CachedState {
    matrix: number[];
    parts: CachedPart[];
}
export declare function paletteCacheGeneration(packHash: string): string;
export declare function paletteCacheKey(state: string, biome: string, fluidSurface: boolean): string;
export declare function readCachedStates(generation: string, keys: readonly string[]): Promise<Map<string, CachedState>>;
export declare function writeCachedStates(generation: string, entries: ReadonlyArray<[string, CachedState]>): Promise<void>;
/** Serialize extracted model parts, or null when any part cannot be replayed. */
export declare function cacheableState(root: THREE.Object3D, parts: ProcessedBlockGeometry[]): CachedState | null;
/** Rebuild model parts from a cached state through the live material path. */
export declare function replayCachedState(state: CachedState, materialFromRecipe: (recipe: FaceMaterialRecipe) => Promise<THREE.Material>): Promise<ProcessedBlockGeometry[]>;
/** A cached state as a model object, posed like the Cubane model it was taken from. */
export declare function replayCachedModel(state: CachedState, materialFromRecipe: (recipe: FaceMaterialRecipe) => Promise<THREE.Material>): Promise<THREE.Group>;
export {};
//# sourceMappingURL=PaletteCache.d.ts.map