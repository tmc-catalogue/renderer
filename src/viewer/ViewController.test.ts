import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Box3, PerspectiveCamera, Vector3 } from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { DEFAULT_FLY_SPEED, ViewController } from "./ViewController";

describe("Explore wheel speed", () => {
	const canvas = document.createElement("canvas");
	const camera = new PerspectiveCamera();
	const changed = vi.fn();
	let controller: ViewController;

	function setup(): ViewController {
		controller = new ViewController({
			canvas,
			camera: () => camera,
			controls: () => null,
			bounds: () => null,
			invalidate: () => {},
			setContinuous: () => {},
			onFlySpeedChange: changed,
		});
		return controller;
	}

	function wheel(init: WheelEventInit): WheelEvent {
		const event = new WheelEvent("wheel", { cancelable: true, ...init });
		// Happy DOM's WheelEvent omits the inherited MouseEvent modifiers.
		Object.defineProperty(event, "ctrlKey", { value: init.ctrlKey ?? false });
		canvas.dispatchEvent(event);
		return event;
	}

	afterEach(() => {
		controller.dispose();
		changed.mockClear();
	});

	it("changes speed only in Explore and preserves pinch", () => {
		const view = setup();
		expect(wheel({ deltaY: -120 }).defaultPrevented).toBe(false);
		view.setViewMode("explore");
		expect(wheel({ deltaY: -120, ctrlKey: true }).defaultPrevented).toBe(false);
		expect(wheel({ deltaX: 60, deltaY: 4 }).defaultPrevented).toBe(false);
		expect(view.flySpeed).toBe(DEFAULT_FLY_SPEED);
		expect(wheel({ deltaY: -120 }).defaultPrevented).toBe(true);
		expect(view.flySpeed).toBe(25);
		expect(changed).toHaveBeenCalledExactlyOnceWith(25);
	});

	it("accumulates short scrolls and stops at the speed limits", () => {
		const view = setup();
		view.setViewMode("explore");
		for (let i = 0; i < 4; i++) wheel({ deltaY: 10 });
		expect(view.flySpeed).toBe(21);
		wheel({ deltaY: 10_000 });
		expect(view.flySpeed).toBe(4);
		wheel({ deltaY: -10_000 });
		expect(view.flySpeed).toBe(80);
		wheel({ deltaMode: WheelEvent.DOM_DELTA_LINE, deltaY: 3 });
		expect(view.flySpeed).toBe(79);
	});
});

describe("Orbit navigation", () => {
	const canvas = document.createElement("canvas");
	const controlsTarget = new Vector3();
	let camera: PerspectiveCamera;
	let controls: OrbitControls;
	let controller: ViewController;
	let now: number;

	beforeEach(() => {
		now = 0;
		vi.spyOn(performance, "now").mockImplementation(() => now);
		document.body.append(canvas);
		// Happy DOM does not calculate layout, which the keyboard guard checks.
		Object.defineProperty(canvas, "offsetParent", { configurable: true, value: document.body });
		camera = new PerspectiveCamera();
		controls = new OrbitControls(camera, canvas);
		controls.target.copy(controlsTarget);
		controller = new ViewController({
			canvas,
			camera: () => camera,
			controls: () => controls,
			bounds: () => new Box3(new Vector3(-2, -2, -2), new Vector3(2, 2, 2)),
			invalidate: () => {},
			setContinuous: () => {},
			onFlySpeedChange: () => {},
		});
		controller.frame();
	});

	afterEach(() => {
		controller.dispose();
		controls.dispose();
		canvas.remove();
		vi.restoreAllMocks();
	});

	it("glides Home around the build from the opposite view, keeping its stand-off distance", () => {
		const home = camera.position.clone();
		camera.position.negate();
		camera.lookAt(controls.target);
		controller.frame(true);

		expect(camera.position.distanceTo(home.clone().negate())).toBeLessThan(1e-6);
		now = 250;
		controller.update(0.016);
		expect(camera.position.distanceTo(home)).toBeGreaterThan(1);
		expect(camera.position.distanceTo(home.clone().negate())).toBeGreaterThan(1);
		expect(camera.position.length()).toBeCloseTo(home.length());

		now = 500;
		controller.update(0.016);
		expect(camera.position.distanceTo(home)).toBeLessThan(1e-6);
	});

	it("orbits the target when the cube is dragged", () => {
		const initialPosition = camera.position.clone();
		const initialTarget = controls.target.clone();
		controller.dragOrbit(30, -12);
		expect(camera.position.distanceTo(initialPosition)).toBeGreaterThan(1);
		expect(controls.target.distanceTo(initialTarget)).toBeLessThan(1e-6);
		expect(camera.position.distanceTo(initialTarget)).toBeCloseTo(
			initialPosition.distanceTo(initialTarget)
		);
	});

	it("ignores movement keys in Orbit while keeping Plan and Explore movement", () => {
		const keydown = () =>
			window.dispatchEvent(new KeyboardEvent("keydown", { code: "KeyW", cancelable: true }));
		const initialOrbit = camera.position.clone();
		expect(keydown()).toBe(true);
		controller.update(0.016);
		expect(camera.position.equals(initialOrbit)).toBe(true);

		controller.setViewMode("plan");
		now = 500;
		controller.update(0.016);
		const initialPlan = camera.position.clone();
		expect(keydown()).toBe(false);
		controller.update(0.016);
		expect(camera.position.z).toBeLessThan(initialPlan.z);

		controller.setViewMode("explore");
		const initialExplore = camera.position.clone();
		expect(keydown()).toBe(false);
		controller.update(0.016);
		expect(camera.position.distanceTo(initialExplore)).toBeGreaterThan(0);
	});
});
