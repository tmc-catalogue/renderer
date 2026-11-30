import * as THREE from "three";
import type { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
export type ViewMode = "orbit" | "plan" | "explore";
export interface ViewControllerHost {
    canvas: HTMLCanvasElement;
    camera: () => THREE.PerspectiveCamera;
    controls: () => OrbitControls | null;
    /** World-space box around the build, or null before anything loads. */
    bounds: () => THREE.Box3 | null;
    invalidate: () => void;
    setContinuous: (reason: string, active: boolean) => void;
    /** The renderer's built-in WASD glide; only orbit mode leaves the keys to it. */
    setGlideEnabled: (enabled: boolean) => void;
}
export declare class ViewController {
    private host;
    private mode;
    private saved;
    private tween;
    private listeners;
    private pressed;
    private yaw;
    private pitch;
    private flyPos;
    private velocity;
    private touchForward;
    private touchStrafe;
    private touchVertical;
    private looking;
    private lookDirty;
    flySpeed: number;
    constructor(host: ViewControllerHost);
    get viewMode(): ViewMode;
    onModeChange(listener: (mode: ViewMode) => void): () => void;
    /** Snap to the default three-quarter view of the build (used after loading). */
    frame(): void;
    setViewMode(mode: ViewMode): void;
    /** Touch joystick input for explore mode, each axis in -1..1. */
    flyMove(forward: number, strafe: number): void;
    flyVertical(vertical: number): void;
    /** Called every frame after the orbit controls have updated. */
    update(dt: number): void;
    dispose(): void;
    private switchTo;
    private applyBindings;
    private enterExplore;
    private capture;
    private apply;
    private startTween;
    private advanceTween;
    private updateFly;
    private updatePlanKeys;
    private forward;
    private look;
    private get active();
    private syncContinuous;
    private isOurKey;
    private onKeyDown;
    private onKeyUp;
    private onBlur;
    private onPointerDown;
    private onPointerMove;
    private onPointerUp;
    private onContextMenu;
    private isoFrame;
    private planFrame;
}
//# sourceMappingURL=ViewController.d.ts.map