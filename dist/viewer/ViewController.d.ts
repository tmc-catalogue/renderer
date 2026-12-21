import * as THREE from "three";
import type { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
export type ViewMode = "orbit" | "plan" | "explore";
export declare const DEFAULT_FLY_SPEED = 22;
export declare const DEFAULT_LOOK_SENSITIVITY = 1;
export interface ViewControllerHost {
    canvas: HTMLCanvasElement;
    camera: () => THREE.PerspectiveCamera;
    controls: () => OrbitControls | null;
    bounds: (visibleOnly: boolean) => THREE.Box3 | null;
    invalidate: () => void;
    setContinuous: (reason: string, active: boolean) => void;
    onFlySpeedChange: (speed: number) => void;
}
export declare class ViewController {
    private host;
    private mode;
    private saved;
    private tween;
    private clipBounds;
    private maxNear;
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
    private lockLook;
    private touchpadUntil;
    private flySpeedValue;
    private flyWheelSteps;
    private lastFlyWheelAt;
    lookSensitivity: number;
    constructor(host: ViewControllerHost);
    get viewMode(): ViewMode;
    get flySpeed(): number;
    setFlySpeed(value: number): void;
    get pointerLock(): boolean;
    get pointerLocked(): boolean;
    onModeChange(listener: (mode: ViewMode) => void): () => void;
    frame(animate?: boolean): void;
    private nearPlane;
    setViewMode(mode: ViewMode): void;
    /** Glide the orbit camera to look at its target from `direction` (world space). */
    lookFrom(direction: THREE.Vector3): void;
    /** Orbit the camera from the current orientation while the navigation cube is dragged. */
    dragOrbit(dx: number, dy: number): void;
    /** In explore, a click captures the mouse like the game does; Esc releases it. */
    /** Capture the mouse now (must run inside a click or key handler). */
    lockPointer(): void;
    setPointerLock(enabled: boolean): void;
    flyMove(forward: number, strafe: number): void;
    flyVertical(vertical: number): void;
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
    private finishTween;
    private onWheel;
    private adjustFlySpeedFromWheel;
    private rotateOrbit;
    private touchpadPan;
    private onPointerDown;
    private onPointerMove;
    private onLockedMove;
    private onPointerUp;
    private onContextMenu;
    private isoFrame;
    private planFrame;
}
//# sourceMappingURL=ViewController.d.ts.map