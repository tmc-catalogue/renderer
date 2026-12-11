import * as THREE from "three";
/**
 * Every sign carries its own text canvas, so each was a separate draw. Pack the
 * canvases of compatible signs into shared atlases and merge their geometry.
 * Signs that do not fit the pattern are returned unchanged.
 */
export declare function atlasSigns(signs: THREE.Object3D[]): THREE.Object3D[];
//# sourceMappingURL=SignAtlas.d.ts.map