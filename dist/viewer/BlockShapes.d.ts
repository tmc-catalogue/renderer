import * as THREE from "three";
export declare const isPickable: (state: string) => boolean;
/** Triangles in cell-local space (cell centered on the origin); null = full cube. */
type Shape = {
    triangles: Float32Array;
    box: THREE.Box3;
} | null;
export declare function extractShape(root: THREE.Object3D): Shape;
export declare class BlockShapes {
    private loadMesh;
    private shapes;
    private pending;
    private generation;
    constructor(loadMesh: (state: string) => Promise<THREE.Object3D>);
    /** Model geometry is async; shapes not yet loaded pick as full cubes. */
    prefetch(states: Iterable<string>): Promise<void>;
    /** Resource packs change models. */
    clear(): void;
    has(state: string): boolean;
    box(state: string): THREE.Box3;
    /** `ray` is in the cell's local space. */
    hit(state: string, ray: THREE.Ray): boolean;
    /** Nearest triangle, so entities can be compared to the actual block surface. */
    distance(state: string, ray: THREE.Ray): number;
}
export {};
//# sourceMappingURL=BlockShapes.d.ts.map