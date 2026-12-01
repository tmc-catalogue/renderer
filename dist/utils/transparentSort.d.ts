import * as THREE from "three";
interface RenderItem {
    id: number;
    object: THREE.Object3D;
    geometry: THREE.BufferGeometry | null;
    groupOrder: number;
    renderOrder: number;
    z: number;
}
/**
 * three sorts transparent objects by their origin, but chunk and batch meshes all sit
 * at the schematic origin, so translucent layers tied and drew in creation order
 * (stained glass inside a pool always painted over the water). Sort by real bounds
 * instead: something enclosed by another translucent mesh draws first, so the
 * enclosing surface (the water) blends over it; otherwise farthest first.
 */
export declare function createTransparentSort(scene: THREE.Scene, camera: () => THREE.Camera): (a: RenderItem, b: RenderItem) => number;
export {};
//# sourceMappingURL=transparentSort.d.ts.map