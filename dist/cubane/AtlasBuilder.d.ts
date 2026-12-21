import { PackedTexture } from "./types";
export interface AtlasCacheData {
    cacheKey: string;
    imageData: Uint8ClampedArray;
    width: number;
    height: number;
    uvMap: Record<string, {
        u: number;
        v: number;
        width: number;
        height: number;
    }>;
    packingEfficiency: number;
    timestamp: number;
    textureCount: number;
}
export interface AtlasCache {
    atlasImageData: string;
    uvMap: Record<string, {
        u: number;
        v: number;
        width: number;
        height: number;
    }>;
    packingEfficiency: number;
    timestamp: number;
    resourcePackHash: string;
    textureCount: number;
}
export declare class AtlasBuilder {
    private atlasSize;
    private padding;
    private align;
    private maxAtlasSize;
    /**
     * @param padding space left between tiles. With padding > 1 the space is filled
     *   with each tile's own edge texels (half the gap per tile), so filtering at a
     *   tile's edge never reads its neighbour.
     * @param align tiles start on multiples of this (and take slots rounded up to it),
     *   so a tile stays whole and aligned in the first log2(align) mip levels.
     * @param maxAtlasSize the atlas doubles up to this size when the textures don't fit.
     */
    constructor(atlasSize?: number, padding?: number, align?: number, maxAtlasSize?: number);
    /** Gutter on the top and left of the atlas, so edge tiles get one on every side. */
    private get origin();
    private roundUp;
    /**
     * Build texture atlas with caching support
     */
    buildAtlas(textures: {
        path: string;
        image: HTMLImageElement | ImageBitmap;
    }[], cacheKey?: string): Promise<{
        atlas: HTMLCanvasElement;
        uvMap: Map<string, {
            u: number;
            v: number;
            width: number;
            height: number;
        }>;
        packingEfficiency: number;
        fromCache: boolean;
    }>;
    /**
     * Try to load atlas from IndexedDB cache (fast path)
     */
    private loadFromCache;
    /**
     * Legacy localStorage loader (for migration)
     */
    private loadFromLocalStorage;
    /**
     * Migrate legacy localStorage cache to IndexedDB
     */
    private migrateToIndexedDB;
    /**
     * Save atlas to IndexedDB cache (fast)
     */
    private saveToCache;
    /**
     * Delete from IndexedDB cache
     */
    private deleteFromCache;
    /**
     * Build a new atlas (original logic)
     * Supports both HTMLImageElement and ImageBitmap for flexibility
     */
    private buildNewAtlas;
    /**
     * Clear all atlas caches (both IndexedDB and localStorage)
     */
    static clearAllCaches(): Promise<void>;
    /**
     * Get cache info for debugging
     */
    static getCacheInfo(): Promise<{
        key: string;
        size: string;
        age: string;
        textureCount: number;
        storage: string;
    }[]>;
    private sortTexturesForPacking;
    private packWithStrategy;
    private packTextures;
    private findNode;
    private splitNode;
    private calculatePackingEfficiency;
    private createAtlasCanvas;
    visualizePacking(packedTextures: PackedTexture[]): HTMLCanvasElement;
}
/**
 * Fill up to `extent` texels around each tile with copies of the tile's own edge
 * (corners from its corner texel), without touching any tile body. Bilinear and
 * anisotropic taps that reach past a tile's edge then read the tile's own colour
 * instead of a neighbour's or transparent black.
 *
 * Gutters never overlap when the gap between tiles is at least 2 * extent; where it
 * is narrower (an odd gap at a deep mip level) the tile filled first keeps a texel.
 */
export declare function extrudeTileGutters(data: Uint8ClampedArray, size: number, rects: {
    x: number;
    y: number;
    width: number;
    height: number;
}[], extent: number): void;
//# sourceMappingURL=AtlasBuilder.d.ts.map