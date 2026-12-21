import * as THREE from "three";
import { AssetLoader } from "./AssetLoader";
import { Block, BlockModel, OptimizedFace } from "./types";
/** Everything a block face material is derived from; plain data so it can be persisted. */
export interface FaceMaterialRecipe {
    texturePath: string;
    tint?: [number, number, number];
    lightEmission?: number;
    shadeAsTop?: boolean;
    isLiquid?: boolean;
    isWater?: boolean;
    isLava?: boolean;
    isFlowing?: boolean;
    direction: string;
    biome?: string;
    useAtlas: boolean;
    side: THREE.Side;
}
/** Kept outside userData so material identity keys stay unchanged. */
export declare const faceMaterialRecipes: WeakMap<THREE.Material<THREE.MaterialEventMap>, FaceMaterialRecipe>;
export declare class BlockMeshBuilder {
    private assetLoader;
    private showUnknownBlocks;
    private useAtlas;
    constructor(assetLoader: AssetLoader, options?: {
        showUnknownBlocks?: boolean;
        useAtlas?: boolean;
    });
    createBlockMesh(model: BlockModel, transform?: {
        x?: number;
        y?: number;
        uvlock?: boolean;
        block?: Block;
    }, block?: Block, biome?: string): Promise<THREE.Object3D>;
    /** Full-cube liquid model: every face the still texture (tops and sides render
     * the same pattern; side motion comes from the record path's world-space scroll). */
    private fullCubeLiquidModel;
    createBlockMeshNoWater(model: BlockModel, transform?: {
        x?: number;
        y?: number;
        uvlock?: boolean;
        block?: Block;
    }, block?: Block, biome?: string): Promise<THREE.Object3D>;
    createWaterloggedBlockMesh(model: BlockModel, transform?: {
        x?: number;
        y?: number;
        uvlock?: boolean;
        block?: Block;
    }, block?: Block, biome?: string): Promise<THREE.Object3D>;
    private getFaceNormal;
    private createElementGeometries;
    private createIndexedElementGeometry;
    private createTempFaceGeometry;
    private createIndexedGeometryFromFaces;
    private shouldUseAtlas;
    private createFaceGeometry;
    /**
     * Apply atlas UV mapping to geometry
     * This transforms the existing face UVs to point to the correct region in the atlas
     */
    private applyAtlasUVMapping;
    /**
     * Enhanced UV coordinate mapping that preserves face-specific logic
     */
    private mapUVCoordinates;
    /** Minecraft projects omitted UVs from the element's bounds, at 16 pixels/block. */
    private withDefaultUV;
    /**
     * Create separated face data for optimization
     */
    createOptimizedFaceData(model: BlockModel, transform?: {
        x?: number;
        y?: number;
        uvlock?: boolean;
        block?: Block;
    }, block?: Block, biome?: string): Promise<{
        cullableFaces: Map<string, OptimizedFace[]>;
        nonCullableFaces: OptimizedFace[];
        hasTransparency: boolean;
    }>;
    /**
     * Extract individual faces from an element
     */
    private extractElementFaces;
    /**
     * Determine if a face can be batched efficiently
     */
    private canFaceBeBatched;
    /**
     * Check if UV coordinates are standard for the face
     */
    private isStandardUV;
    private applyElementTransforms;
    private getMaterialKey;
    /**
     * Build a face material from its serializable inputs. Persisted block models
     * replay recipes, so cached and freshly built materials stay identical.
     */
    materialFromRecipe(recipe: FaceMaterialRecipe): Promise<THREE.Material>;
    private createFaceMaterial;
    private mergeGeometries;
    private isLiquidBlock;
    private isWaterBlock;
    private static readonly ALWAYS_WATERLOGGED;
    private isWaterlogged;
    private isLavaBlock;
    private applyUVRotation;
    private createPlaceholderCube;
}
//# sourceMappingURL=BlockMeshBuilder.d.ts.map