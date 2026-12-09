import * as THREE from "three";
/**
 * Stable linear-time depth sorting. Unchanged order never dirties the GPU buffer.
 *
 * With `cells` (each face's block), faces sort by their cell's per-axis block
 * distance from the eye first: a block can only hide one lying beyond it on every
 * axis, so this is exact where face-center depth is not (a glass top over a water
 * side face could measure farther and let the water paint over it).
 */
export declare function installSurfaceSorting(mesh: THREE.Mesh, centers: Float32Array, onlyWhenTransparent?: boolean, cells?: Int32Array): void;
//# sourceMappingURL=SurfaceSorting.d.ts.map