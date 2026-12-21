// Camera modes over the renderer's damped OrbitControls:
//   orbit   — left drag rotates, right drag pans, wheel zooms to the cursor
//   plan    — top-down; every drag pans, WASD pans
//   explore — free flight: drag (or pointer lock) to look, WASD + Space/Shift to move
// Switching modes glides the camera there; each mode remembers where you left it.
import * as THREE from "three";
import { MOUSE, TOUCH } from "three";
import type { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";

export type ViewMode = "orbit" | "plan" | "explore";

export const DEFAULT_FLY_SPEED = 22;
export const DEFAULT_LOOK_SENSITIVITY = 1;

const WHEEL_FLY_SPEED_MIN = 4;
const WHEEL_FLY_SPEED_MAX = 80;
const WHEEL_FLY_SPEED_PIXELS_PER_STEP = 40;
const WHEEL_FLY_SPEED_GESTURE_MS = 180;

interface CamState {
	position: THREE.Vector3;
	target: THREE.Vector3;
	far: number;
	minDistance: number;
	maxDistance: number;
}

interface Tween {
	fromTarget: THREE.Vector3;
	fromOffset: THREE.Spherical;
	toOffset: THREE.Spherical;
	to: CamState;
	start: number;
}

export interface ViewControllerHost {
	canvas: HTMLCanvasElement;
	camera: () => THREE.PerspectiveCamera;
	controls: () => OrbitControls | null;
	bounds: (visibleOnly: boolean) => THREE.Box3 | null;
	invalidate: () => void;
	setContinuous: (reason: string, active: boolean) => void;
	onFlySpeedChange: (speed: number) => void;
}

const TWEEN_SECONDS = 0.5;
const ISO_DIR = new THREE.Vector3(0.7, 0.55, 0.7).normalize();
const PLAN_PAN_SPEED = 1.2;
const LOOK_SENSITIVITY = 0.0022;
// Chrome occasionally reports a whole-screen jump as one locked movement event
const MAX_LOCKED_STEP = 300;
const PITCH_LIMIT = Math.PI / 2 - 0.02;
const CLOSE_NEAR = 0.01;
const UP = new THREE.Vector3(0, 1, 0);
const MOVE_KEYS = new Set(["KeyW", "KeyA", "KeyS", "KeyD", "Space", "ShiftLeft", "ShiftRight"]);
let rawInputSupported = true;

const PLAN_KEYS = new Set(["KeyW", "KeyA", "KeyS", "KeyD"]);
const TOUCHPAD_ROTATE = 0.006; // radians per scrolled pixel
const NAV_CUBE_ROTATE = 0.016; // radians per dragged pixel
const TOUCHPAD_GESTURE_MS = 400;

// Two-finger touchpad scrolls arrive as pixel wheel events: Chrome reports their legacy
// wheelDelta as exactly -3x the delta, mouse wheels in notches of 120.
const isTouchpadWheel = (e: WheelEvent) => {
	if (e.deltaMode !== WheelEvent.DOM_DELTA_PIXEL) return false;
	const legacy = (e as WheelEvent & { wheelDeltaY?: number }).wheelDeltaY;
	if (legacy) return legacy === -3 * e.deltaY;
	return e.deltaX !== 0 || !Number.isInteger(e.deltaY);
};

const ease = (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);

const isTextInput = (target: EventTarget | null) => {
	const el = target as HTMLElement | null;
	if (!el) return false;
	return (
		el.tagName === "TEXTAREA" ||
		el.tagName === "SELECT" ||
		el.isContentEditable ||
		(el.tagName === "INPUT" &&
			!["checkbox", "radio", "button", "range", "submit"].includes((el as HTMLInputElement).type))
	);
};

export class ViewController {
	private mode: ViewMode = "orbit";
	private saved = new Map<ViewMode, CamState>();
	private tween: Tween | null = null;
	private clipBounds: THREE.Box3 | null = null;
	private maxNear = 0.05;
	private listeners = new Set<(mode: ViewMode) => void>();

	private pressed = new Set<string>();
	private yaw = 0;
	private pitch = 0;
	private flyPos = new THREE.Vector3();
	private velocity = new THREE.Vector3();
	private touchForward = 0;
	private touchStrafe = 0;
	private touchVertical = 0;
	private looking: { pointer: number; x: number; y: number } | null = null;
	private lookDirty = false;
	private lockLook = false;
	private touchpadUntil = 0;

	private flySpeedValue = DEFAULT_FLY_SPEED;
	private flyWheelSteps = 0;
	private lastFlyWheelAt = -Infinity;

	public lookSensitivity = DEFAULT_LOOK_SENSITIVITY;

	constructor(private host: ViewControllerHost) {
		window.addEventListener("keydown", this.onKeyDown);
		window.addEventListener("keyup", this.onKeyUp);
		window.addEventListener("blur", this.onBlur);
		host.canvas.addEventListener("pointerdown", this.finishTween, true);
		host.canvas.addEventListener("wheel", this.finishTween, true);
		host.canvas.addEventListener("wheel", this.onWheel, { capture: true, passive: false });
		host.canvas.addEventListener("pointerdown", this.onPointerDown);
		window.addEventListener("pointermove", this.onPointerMove);
		document.addEventListener("mousemove", this.onLockedMove);
		window.addEventListener("pointerup", this.onPointerUp);
		window.addEventListener("pointercancel", this.onPointerUp);
		host.canvas.addEventListener("contextmenu", this.onContextMenu);
		this.applyBindings();
	}

	get viewMode(): ViewMode {
		return this.mode;
	}

	get flySpeed(): number {
		return this.flySpeedValue;
	}

	setFlySpeed(value: number): void {
		if (!Number.isFinite(value)) return;
		const speed = Math.max(1, value);
		if (speed === this.flySpeedValue) return;
		this.flySpeedValue = speed;
		this.host.onFlySpeedChange(speed);
	}

	get pointerLock(): boolean {
		return this.lockLook;
	}

	get pointerLocked(): boolean {
		return document.pointerLockElement === this.host.canvas;
	}

	onModeChange(listener: (mode: ViewMode) => void): () => void {
		this.listeners.add(listener);
		return () => this.listeners.delete(listener);
	}

	frame(animate = false): void {
		this.saved.clear();
		this.tween = null;
		if (this.mode !== "orbit") this.switchTo("orbit");
		// Cache the full extent so switching layers needs no new block scan and
		// the near plane is still safe after revealing previously hidden layers.
		const box = this.host.bounds(false);
		this.clipBounds = box && !box.isEmpty() ? box : null;
		if (this.clipBounds) {
			const diameter = this.clipBounds.min.distanceTo(this.clipBounds.max);
			this.maxNear = Math.max(0.05, diameter * 0.01);
		}
		const iso = this.isoFrame();
		if (iso && animate) this.startTween(iso);
		else if (iso) this.apply(iso);
		this.applyBindings();
	}

	// A near plane sized for the whole build cuts diagonally through nearby
	// faces. Bring it in when approaching the mesh, then recover depth precision
	// on the way out. Leave room for models extending beyond their block.
	private nearPlane(camera: THREE.PerspectiveCamera): number {
		if (!this.clipBounds) return Math.min(camera.near, CLOSE_NEAR);
		const gap = this.clipBounds.distanceToPoint(camera.position) - 1;
		return THREE.MathUtils.clamp(gap * 0.1, CLOSE_NEAR, Math.min(this.maxNear, camera.far * 0.01));
	}

	setViewMode(mode: ViewMode): void {
		if (mode === this.mode) return;
		// mid-glide the camera is somewhere in between; remember where it was headed
		this.saved.set(this.mode, this.tween ? this.tween.to : this.capture());
		this.tween = null;
		const destination =
			mode === "explore"
				? null
				: (this.saved.get(mode) ?? (mode === "plan" ? this.planFrame() : this.isoFrame()));
		this.switchTo(mode);
		if (destination) this.startTween(destination);
	}

	/** Glide the orbit camera to look at its target from `direction` (world space). */
	lookFrom(direction: THREE.Vector3): void {
		if (this.mode !== "orbit") return;
		const from = this.tween ? this.tween.to : this.capture();
		const distance = from.position.distanceTo(from.target);
		const dir = direction.clone().normalize();
		// straight up or down: lean a hair south so north stays at the top of the screen
		if (Math.abs(dir.y) > 0.999) dir.z = 1e-3;
		this.tween = null;
		this.startTween({
			...from,
			position: from.target.clone().addScaledVector(dir.normalize(), distance),
			target: from.target.clone(),
		});
	}

	/** Orbit the camera from the current orientation while the navigation cube is dragged. */
	dragOrbit(dx: number, dy: number): void {
		if (this.mode !== "orbit") return;
		if (this.tween) {
			this.tween = null;
			this.applyBindings();
			this.syncContinuous();
		}
		this.rotateOrbit(dx * NAV_CUBE_ROTATE, dy * NAV_CUBE_ROTATE);
	}

	/** In explore, a click captures the mouse like the game does; Esc releases it. */
	/** Capture the mouse now (must run inside a click or key handler). */
	lockPointer(): void {
		const canvas = this.host.canvas as HTMLCanvasElement & {
			requestPointerLock(options?: { unadjustedMovement?: boolean }): Promise<void> | void;
		};
		const plain = () => Promise.resolve(canvas.requestPointerLock()).catch(() => {});
		if (!rawInputSupported) return void plain();
		// raw input like the game; Linux and some other platforms reject it
		Promise.resolve(canvas.requestPointerLock({ unadjustedMovement: true })).catch(() => {
			rawInputSupported = false;
			plain();
		});
	}

	setPointerLock(enabled: boolean): void {
		this.lockLook = enabled;
		if (!enabled && this.pointerLocked) document.exitPointerLock();
	}

	flyMove(forward: number, strafe: number): void {
		this.touchForward = forward;
		this.touchStrafe = strafe;
		this.syncContinuous();
	}

	flyVertical(vertical: number): void {
		this.touchVertical = vertical;
		this.syncContinuous();
	}

	update(dt: number): void {
		const step = Math.min(Math.max(dt, 0), 0.1);
		if (this.tween) this.advanceTween();
		else if (this.mode === "explore") this.updateFly(step);
		else if (this.mode === "plan") this.updatePlanKeys(step);
		if (this.clipBounds) {
			const camera = this.host.camera();
			const near = this.nearPlane(camera);
			if (camera.near !== near) {
				camera.near = near;
				camera.updateProjectionMatrix();
			}
		}
		this.syncContinuous();
	}

	dispose(): void {
		if (this.pointerLocked) document.exitPointerLock();
		window.removeEventListener("keydown", this.onKeyDown);
		window.removeEventListener("keyup", this.onKeyUp);
		window.removeEventListener("blur", this.onBlur);
		this.host.canvas.removeEventListener("pointerdown", this.finishTween, true);
		this.host.canvas.removeEventListener("wheel", this.finishTween, true);
		this.host.canvas.removeEventListener("wheel", this.onWheel, true);
		this.host.canvas.removeEventListener("pointerdown", this.onPointerDown);
		window.removeEventListener("pointermove", this.onPointerMove);
		document.removeEventListener("mousemove", this.onLockedMove);
		window.removeEventListener("pointerup", this.onPointerUp);
		window.removeEventListener("pointercancel", this.onPointerUp);
		this.host.canvas.removeEventListener("contextmenu", this.onContextMenu);
		this.host.setContinuous("view-controller", false);
		this.listeners.clear();
	}

	private switchTo(mode: ViewMode): void {
		if (this.mode === "explore" && this.pointerLocked) document.exitPointerLock();
		this.mode = mode;
		this.flyWheelSteps = 0;
		this.pressed.clear();
		this.looking = null;
		this.touchForward = this.touchStrafe = this.touchVertical = 0;
		this.velocity.set(0, 0, 0);
		if (mode === "explore") this.enterExplore();
		this.applyBindings();
		this.host.invalidate();
		for (const listener of this.listeners) listener(mode);
	}

	private applyBindings(): void {
		const controls = this.host.controls();
		if (!controls) return;
		controls.enabled = this.mode !== "explore" && !this.tween;
		controls.enableRotate = this.mode === "orbit";
		controls.enablePan = true;
		controls.zoomToCursor = true;
		controls.screenSpacePanning = true;
		if (this.mode === "plan") {
			controls.mouseButtons = { LEFT: MOUSE.PAN, MIDDLE: MOUSE.DOLLY, RIGHT: MOUSE.PAN };
			controls.touches = { ONE: TOUCH.PAN, TWO: TOUCH.DOLLY_PAN };
		} else {
			controls.mouseButtons = { LEFT: MOUSE.ROTATE, MIDDLE: MOUSE.DOLLY, RIGHT: MOUSE.PAN };
			controls.touches = { ONE: TOUCH.ROTATE, TWO: TOUCH.DOLLY_PAN };
		}
	}

	private enterExplore(): void {
		const camera = this.host.camera();
		const controls = this.host.controls();
		const forward = new THREE.Vector3();
		camera.getWorldDirection(forward);
		// straight down (from plan) leaves no horizon to steer by
		this.pitch = THREE.MathUtils.clamp(
			Math.asin(THREE.MathUtils.clamp(forward.y, -1, 1)),
			-PITCH_LIMIT,
			PITCH_LIMIT
		);
		this.yaw = Math.atan2(forward.x, forward.z);
		this.flyPos.copy(camera.position);
		camera.near = this.nearPlane(camera);
		camera.updateProjectionMatrix();
		// the orbit rig still updates each frame with its target one block ahead
		if (controls) {
			controls.minDistance = 0;
			controls.maxDistance = Infinity;
		}
		this.lookDirty = true;
	}

	private capture(): CamState {
		const camera = this.host.camera();
		const controls = this.host.controls();
		return {
			position: camera.position.clone(),
			target: controls?.target.clone() ?? new THREE.Vector3(),
			far: camera.far,
			minDistance: controls?.minDistance ?? 0,
			maxDistance: controls?.maxDistance ?? Infinity,
		};
	}

	private apply(state: CamState): void {
		const camera = this.host.camera();
		const controls = this.host.controls();
		camera.position.copy(state.position);
		camera.far = state.far;
		camera.near = this.nearPlane(camera);
		camera.updateProjectionMatrix();
		if (controls) {
			controls.target.copy(state.target);
			controls.minDistance = state.minDistance;
			controls.maxDistance = state.maxDistance;
			controls.update();
		}
		camera.lookAt(state.target);
		this.host.invalidate();
	}

	private startTween(to: CamState): void {
		const camera = this.host.camera();
		const controls = this.host.controls();
		camera.far = Math.max(camera.far, to.far);
		camera.updateProjectionMatrix();
		const fromTarget = controls?.target.clone() ?? to.target.clone();
		const fromOffset = new THREE.Spherical().setFromVector3(
			camera.position.clone().sub(fromTarget)
		);
		const toOffset = new THREE.Spherical().setFromVector3(to.position.clone().sub(to.target));
		// Follow the shorter azimuth around the target to avoid crossing through the build.
		toOffset.theta =
			fromOffset.theta +
			THREE.MathUtils.euclideanModulo(toOffset.theta - fromOffset.theta + Math.PI, 2 * Math.PI) -
			Math.PI;
		this.tween = { fromTarget, fromOffset, toOffset, to, start: performance.now() };
		if (controls) controls.enabled = false;
		this.syncContinuous();
	}

	// wall-clock, so slow frames (big builds, weak GPUs) can't stretch the glide
	private advanceTween(): void {
		const tween = this.tween!;
		const t = Math.min((performance.now() - tween.start) / (TWEEN_SECONDS * 1000), 1);
		const k = ease(t);
		const camera = this.host.camera();
		const controls = this.host.controls();
		const { fromOffset, toOffset } = tween;
		const target = new THREE.Vector3().lerpVectors(tween.fromTarget, tween.to.target, k);
		const lerp = THREE.MathUtils.lerp;
		camera.position
			.setFromSphericalCoords(
				lerp(fromOffset.radius, toOffset.radius, k),
				lerp(fromOffset.phi, toOffset.phi, k),
				lerp(fromOffset.theta, toOffset.theta, k)
			)
			.add(target);
		if (controls) controls.target.copy(target);
		camera.lookAt(target);
		this.host.invalidate();
		if (t < 1) return;
		this.tween = null;
		this.apply(tween.to);
		this.applyBindings();
	}

	private updateFly(dt: number): void {
		const forward = this.forward();
		// like creative flight: pitch doesn't tilt WASD, only Space/Shift change height
		const ahead = new THREE.Vector3(Math.sin(this.yaw), 0, Math.cos(this.yaw));
		const right = new THREE.Vector3().crossVectors(ahead, UP).normalize();
		const dir = new THREE.Vector3();
		if (this.pressed.has("KeyW")) dir.add(ahead);
		if (this.pressed.has("KeyS")) dir.sub(ahead);
		if (this.pressed.has("KeyD")) dir.add(right);
		if (this.pressed.has("KeyA")) dir.sub(right);
		if (this.pressed.has("Space")) dir.y += 1;
		if (this.pressed.has("ShiftLeft") || this.pressed.has("ShiftRight")) dir.y -= 1;
		dir.addScaledVector(ahead, this.touchForward);
		dir.addScaledVector(right, this.touchStrafe);
		dir.y += this.touchVertical;
		if (dir.lengthSq() > 1) dir.normalize();

		const k = 1 - Math.pow(0.0001, dt);
		this.velocity.lerp(dir.multiplyScalar(this.flySpeed), k);
		const moving = this.velocity.lengthSq() > 1e-4;
		if (!moving) this.velocity.set(0, 0, 0);
		else this.flyPos.addScaledVector(this.velocity, dt);
		if (!moving && !this.lookDirty) return;

		const camera = this.host.camera();
		camera.position.copy(this.flyPos);
		const target = this.flyPos.clone().add(forward);
		camera.lookAt(target);
		this.host.controls()?.target.copy(target);
		this.lookDirty = false;
		this.host.invalidate();
	}

	private updatePlanKeys(dt: number): void {
		const x = (this.pressed.has("KeyD") ? 1 : 0) - (this.pressed.has("KeyA") ? 1 : 0);
		const z = (this.pressed.has("KeyS") ? 1 : 0) - (this.pressed.has("KeyW") ? 1 : 0);
		if (!x && !z) return;
		const camera = this.host.camera();
		const controls = this.host.controls();
		const height = controls ? camera.position.distanceTo(controls.target) : 20;
		const move = new THREE.Vector3(x, 0, z)
			.normalize()
			.multiplyScalar(height * PLAN_PAN_SPEED * dt);
		camera.position.add(move);
		controls?.target.add(move);
		this.host.invalidate();
	}

	private forward(): THREE.Vector3 {
		return new THREE.Vector3(
			Math.cos(this.pitch) * Math.sin(this.yaw),
			Math.sin(this.pitch),
			Math.cos(this.pitch) * Math.cos(this.yaw)
		).normalize();
	}

	private look(dx: number, dy: number): void {
		const k = LOOK_SENSITIVITY * this.lookSensitivity;
		this.yaw -= dx * k;
		this.pitch = THREE.MathUtils.clamp(this.pitch - dy * k, -PITCH_LIMIT, PITCH_LIMIT);
		this.lookDirty = true;
		this.host.invalidate();
		this.syncContinuous();
	}

	private get active(): boolean {
		return (
			!!this.tween ||
			!!this.looking ||
			(this.mode === "explore" && this.pointerLocked) ||
			(this.mode === "explore" &&
				(this.pressed.size > 0 ||
					this.velocity.lengthSq() > 0 ||
					!!this.touchForward ||
					!!this.touchStrafe ||
					!!this.touchVertical)) ||
			(this.mode === "plan" && this.pressed.size > 0)
		);
	}

	private syncContinuous(): void {
		this.host.setContinuous("view-controller", this.active);
	}

	private isOurKey(e: KeyboardEvent): boolean {
		if (this.mode === "orbit" || isTextInput(e.target) || e.ctrlKey || e.metaKey || e.altKey)
			return false;
		if (!this.host.canvas.isConnected || !this.host.canvas.offsetParent) return false;
		return (this.mode === "explore" ? MOVE_KEYS : PLAN_KEYS).has(e.code);
	}

	private onKeyDown = (e: KeyboardEvent) => {
		if (!this.isOurKey(e)) return;
		e.preventDefault();
		this.pressed.add(e.code);
		this.syncContinuous();
	};

	private onKeyUp = (e: KeyboardEvent) => {
		this.pressed.delete(e.code);
	};

	private onBlur = () => {
		this.pressed.clear();
		this.looking = null;
	};

	// The orbit rig is paused while gliding; grabbing the view lands the glide first
	// (capture phase, ahead of OrbitControls) so the same drag or scroll still counts.
	private finishTween = () => {
		const tween = this.tween;
		if (!tween) return;
		this.tween = null;
		this.apply(tween.to);
		this.applyBindings();
	};

	// Scroll adjusts fly speed in explore. Outside explore, two-finger touchpad
	// scroll orbits or pans, while pinch still zooms through OrbitControls.
	private onWheel = (e: WheelEvent) => {
		if (e.ctrlKey) return;
		if (this.mode === "explore") {
			this.adjustFlySpeedFromWheel(e);
			return;
		}
		const now = performance.now();
		// a gesture's inertia tail can look like a mouse; keep classifying it as one
		if (now > this.touchpadUntil && !isTouchpadWheel(e)) return;
		this.touchpadUntil = now + TOUCHPAD_GESTURE_MS;
		e.preventDefault();
		e.stopImmediatePropagation();
		if (this.tween) return;
		if (this.mode === "plan" || e.shiftKey) this.touchpadPan(e.deltaX, e.deltaY);
		else this.rotateOrbit(e.deltaX * TOUCHPAD_ROTATE, e.deltaY * TOUCHPAD_ROTATE);
	};

	private adjustFlySpeedFromWheel(event: WheelEvent): void {
		const mode = event.deltaMode;
		const { deltaX, deltaY } = event;
		if (!deltaY || Math.abs(deltaY) < Math.abs(deltaX)) return;
		event.preventDefault();
		event.stopImmediatePropagation();
		const now = performance.now();
		const wheelSteps =
			mode === WheelEvent.DOM_DELTA_PIXEL
				? deltaY / WHEEL_FLY_SPEED_PIXELS_PER_STEP
				: Math.sign(deltaY);
		if (
			now - this.lastFlyWheelAt > WHEEL_FLY_SPEED_GESTURE_MS ||
			this.flyWheelSteps * wheelSteps < 0
		) {
			this.flyWheelSteps = 0;
		}
		this.lastFlyWheelAt = now;
		this.flyWheelSteps += wheelSteps;
		const steps = Math.trunc(this.flyWheelSteps);
		if (!steps) return;
		this.flyWheelSteps -= steps;
		this.setFlySpeed(
			THREE.MathUtils.clamp(
				this.flySpeed - steps,
				Math.min(WHEEL_FLY_SPEED_MIN, this.flySpeed),
				Math.max(WHEEL_FLY_SPEED_MAX, this.flySpeed)
			)
		);
	}

	private rotateOrbit(azimuth: number, polar: number): void {
		const controls = this.host.controls();
		if (!controls) return;
		const camera = this.host.camera();
		const offset = camera.position.clone().sub(controls.target);
		const spherical = new THREE.Spherical().setFromVector3(offset);
		spherical.theta -= azimuth;
		spherical.phi = THREE.MathUtils.clamp(
			spherical.phi - polar,
			Math.max(controls.minPolarAngle, 1e-3),
			Math.min(controls.maxPolarAngle, Math.PI - 1e-3)
		);
		camera.position.copy(controls.target).add(offset.setFromSpherical(spherical));
		camera.lookAt(controls.target);
		controls.update();
		this.host.invalidate();
	}

	private touchpadPan(dx: number, dy: number): void {
		const controls = this.host.controls();
		if (!controls) return;
		const camera = this.host.camera();
		const distance = camera.position.distanceTo(controls.target);
		const perPixel =
			(2 * distance * Math.tan(THREE.MathUtils.degToRad(camera.fov) / 2)) /
			Math.max(this.host.canvas.clientHeight, 1);
		const right = new THREE.Vector3().setFromMatrixColumn(camera.matrix, 0);
		const up = new THREE.Vector3().setFromMatrixColumn(camera.matrix, 1);
		const move = right.multiplyScalar(dx * perPixel).addScaledVector(up, -dy * perPixel);
		camera.position.add(move);
		controls.target.add(move);
		controls.update();
		this.host.invalidate();
	}

	private onPointerDown = (e: PointerEvent) => {
		if (this.mode !== "explore" || this.tween || this.looking) return;
		if (this.pointerLocked) return;
		// dragging still looks around if the browser refuses the lock
		if (this.lockLook && e.pointerType === "mouse") this.lockPointer();
		this.looking = { pointer: e.pointerId, x: e.clientX, y: e.clientY };
		this.syncContinuous();
	};

	private onPointerMove = (e: PointerEvent) => {
		if (this.pointerLocked) return;
		if (!this.looking || e.pointerId !== this.looking.pointer) return;
		const scale = e.pointerType === "touch" ? 1.6 : 1;
		this.look((e.clientX - this.looking.x) * scale, (e.clientY - this.looking.y) * scale);
		this.looking.x = e.clientX;
		this.looking.y = e.clientY;
	};

	// mousemove is what three's PointerLockControls reads locked deltas from
	private onLockedMove = (e: MouseEvent) => {
		if (this.mode !== "explore" || !this.pointerLocked) return;
		if (Math.abs(e.movementX) < MAX_LOCKED_STEP && Math.abs(e.movementY) < MAX_LOCKED_STEP)
			this.look(e.movementX, e.movementY);
	};

	private onPointerUp = (e: PointerEvent) => {
		if (this.looking?.pointer === e.pointerId) this.looking = null;
	};

	private onContextMenu = (e: MouseEvent) => {
		e.preventDefault();
	};

	private isoFrame(): CamState | null {
		const box = this.host.bounds(true);
		if (!box || box.isEmpty()) return null;
		const camera = this.host.camera();
		const center = box.getCenter(new THREE.Vector3());
		const radius = Math.max(box.getSize(new THREE.Vector3()).length() / 2, 1);
		const halfFov = THREE.MathUtils.degToRad(camera.fov) / 2;
		const fitV = radius / Math.sin(halfFov);
		const fitH = radius / Math.sin(Math.atan(Math.tan(halfFov) * camera.aspect));
		const distance = Math.max(fitV, fitH) * 1.15;
		return {
			position: center.clone().addScaledVector(ISO_DIR, distance),
			target: center,
			far: distance * 3 + radius * 24,
			minDistance: radius * 0.2,
			maxDistance: distance * 3,
		};
	}

	private planFrame(): CamState | null {
		const box = this.host.bounds(true);
		if (!box || box.isEmpty()) return null;
		const camera = this.host.camera();
		const size = box.getSize(new THREE.Vector3());
		const center = box.getCenter(new THREE.Vector3());
		const vFov = THREE.MathUtils.degToRad(camera.fov);
		const hFov = 2 * Math.atan(Math.tan(vFov / 2) * camera.aspect);
		const height =
			Math.max(size.z / 2 / Math.tan(vFov / 2), size.x / 2 / Math.tan(hFov / 2), 1) * 1.12 +
			size.y / 2;
		const target = new THREE.Vector3(center.x, box.max.y, center.z);
		return {
			// the small z offset keeps north up instead of spinning at the pole
			position: target.clone().add(new THREE.Vector3(0, height, 1e-3)),
			target,
			far: height * 5 + size.y + 10,
			minDistance: 1,
			maxDistance: height * 4,
		};
	}
}
