import * as THREE from "three";
/**
 * Place baked parts at block cells. Parts used by many cells stay instanced; the
 * rest merge across block states by material, so a build with a hundred redstone
 * wire states draws a few meshes instead of hundreds of one-instance batches.
 * Consumes the parts' geometries.
 */
export declare function placeStaticModelParts(placements: ReadonlyArray<{
    parts: THREE.Mesh[];
    cells: ReadonlyArray<{
        x: number;
        y: number;
        z: number;
    }>;
}>, ownMaterial: (material: THREE.Material) => THREE.Material, instanceThreshold?: number): THREE.Mesh[];
/** Bake generated static models into one mesh per equivalent material, without changing cached prototypes. */
export declare function bakeStaticModelParts(root: THREE.Object3D): THREE.Mesh[];
/** Replace newly built, exclusively owned geometry; materials remain owned by the model. */
export declare function mergeOwnedStaticModelParts(root: THREE.Group): void;
//# sourceMappingURL=StaticModelParts.d.ts.map