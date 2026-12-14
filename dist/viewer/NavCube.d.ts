import * as THREE from "three";
export interface NavCubeHost {
    lookFrom: (direction: THREE.Vector3) => void;
    dragOrbit: (dx: number, dy: number) => void;
    home: () => void;
}
export declare class NavCube {
    readonly element: HTMLDivElement;
    private cube;
    private corners;
    private last;
    private matrix;
    private flip;
    constructor(container: HTMLElement, host: NavCubeHost);
    private bindDrag;
    setVisible(visible: boolean): void;
    /** World axes as the camera sees them (rotation only, CSS's y points down). */
    update(camera: THREE.Camera): void;
    dispose(): void;
}
//# sourceMappingURL=NavCube.d.ts.map