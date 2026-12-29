import * as THREE from "three";
/**
 * The model hierarchy disappears during instancing. Keep six floats per hitbox
 * from the already decoded NBT, then build one indexed line draw only on demand.
 */
export declare class EntityHitboxes {
    private bounds;
    private count;
    constructor(capacity: number);
    add(root: THREE.Object3D, id: string, data: Record<string, unknown>, onBox?: (root: THREE.Object3D, box: THREE.Box3) => void): void;
    build(): THREE.LineSegments<THREE.BufferGeometry<THREE.NormalBufferAttributes, THREE.BufferGeometryEventMap>, THREE.LineBasicMaterial, THREE.Object3DEventMap> | undefined;
}
//# sourceMappingURL=EntityHitboxes.d.ts.map