import * as THREE from "three";
export interface FloorGridOptions {
    color?: THREE.ColorRepresentation;
    minorOpacity?: number;
    majorOpacity?: number;
}
export declare class FloorGrid {
    readonly mesh: THREE.Mesh<THREE.PlaneGeometry, THREE.ShaderMaterial>;
    private material;
    constructor(options?: FloorGridOptions);
    /** Sit just under the lowest block layer so it never z-fights the build. */
    setGroundY(y: number): void;
    /** Scale the fade to the build: big builds keep more grid around them. */
    setExtent(radius: number): void;
    setVisible(visible: boolean): void;
    get visible(): boolean;
    /** Follow the orbit target; draw over the build when viewed from below. */
    update(camera: THREE.Camera, focus: THREE.Vector3): void;
    dispose(): void;
}
//# sourceMappingURL=FloorGrid.d.ts.map