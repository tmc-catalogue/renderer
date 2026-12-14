// Orientation cube for orbit mode. Dragging orbits the build, clicking a face or corner
// glides the camera to look from that side, and Home returns to the framing view.
// Faces are labeled with Minecraft directions (north = -Z, east = +X).
import * as THREE from "three";

const SIZE = 54;
const HALF = SIZE / 2;
const DRAG_THRESHOLD = 4;

const FACES: Array<{ label: string; dir: [number, number, number]; transform: string }> = [
	{ label: "TOP", dir: [0, 1, 0], transform: `rotateX(90deg) translateZ(${HALF}px)` },
	{ label: "BOTTOM", dir: [0, -1, 0], transform: `rotateX(-90deg) translateZ(${HALF}px)` },
	{ label: "SOUTH", dir: [0, 0, 1], transform: `translateZ(${HALF}px)` },
	{ label: "NORTH", dir: [0, 0, -1], transform: `rotateY(180deg) translateZ(${HALF}px)` },
	{ label: "EAST", dir: [1, 0, 0], transform: `rotateY(90deg) translateZ(${HALF}px)` },
	{ label: "WEST", dir: [-1, 0, 0], transform: `rotateY(-90deg) translateZ(${HALF}px)` },
];

const STYLE = `
.schem-nav-cube{position:absolute;top:var(--nav-cube-top,12px);left:var(--nav-cube-left,12px);width:96px;height:112px;z-index:5;user-select:none;-webkit-user-select:none;font:600 9px/1 system-ui,sans-serif;letter-spacing:.06em}
.schem-nav-cube[hidden]{display:none}
.schem-nav-cube .stage{position:absolute;top:0;left:0;width:96px;height:96px;touch-action:none;cursor:grab}
.schem-nav-cube .stage.dragging,.schem-nav-cube .stage.dragging :is(.face,.corner){cursor:grabbing}
.schem-nav-cube .cube{position:absolute;top:50%;left:50%;width:0;height:0;transform-style:preserve-3d}
.schem-nav-cube .face{position:absolute;left:${-HALF}px;top:${-HALF}px;width:${SIZE}px;height:${SIZE}px;box-sizing:border-box;display:flex;align-items:center;justify-content:center;background:rgba(40,44,54,.82);border:1px solid rgba(255,255,255,.28);color:rgba(255,255,255,.82);cursor:pointer;backface-visibility:hidden;transition:background .12s}
.schem-nav-cube .face:hover{background:#fff;color:#20242c}
.schem-nav-cube .corner{position:absolute;left:-6px;top:-6px;width:12px;height:12px;border-radius:50%;background:rgba(255,255,255,.35);cursor:pointer;transition:background .12s}
.schem-nav-cube .corner:hover{background:rgba(120,150,230,1)}
.schem-nav-cube .home{position:absolute;left:0;bottom:0;width:22px;height:22px;display:flex;align-items:center;justify-content:center;border:1px solid rgba(255,255,255,.15);border-radius:6px;background:rgba(0,0,0,.5);color:rgba(255,255,255,.8);cursor:pointer;padding:0}
.schem-nav-cube .home:hover{border-color:rgba(255,255,255,.5);color:#fff}
`;

const HOME_ICON =
	'<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 10.5 12 3l9 7.5"/><path d="M5 9.5V21h14V9.5"/></svg>';

export interface NavCubeHost {
	lookFrom: (direction: THREE.Vector3) => void;
	dragOrbit: (dx: number, dy: number) => void;
	home: () => void;
}

export class NavCube {
	readonly element: HTMLDivElement;
	private cube: HTMLDivElement;
	private corners: Array<{ el: HTMLDivElement; position: THREE.Vector3 }> = [];
	private last = "";
	private matrix = new THREE.Matrix4();
	private flip = new THREE.Matrix4().makeScale(1, -1, 1);

	constructor(container: HTMLElement, host: NavCubeHost) {
		if (!document.getElementById("schem-nav-cube-style")) {
			const style = document.createElement("style");
			style.id = "schem-nav-cube-style";
			style.textContent = STYLE;
			document.head.append(style);
		}
		this.element = document.createElement("div");
		this.element.className = "schem-nav-cube";
		this.element.setAttribute("role", "group");
		this.element.setAttribute("aria-label", "View orientation");
		const stage = document.createElement("div");
		stage.className = "stage";
		this.cube = document.createElement("div");
		this.cube.className = "cube";
		for (const face of FACES) {
			const el = document.createElement("div");
			el.className = "face";
			el.textContent = face.label;
			el.title = `View from ${face.label.toLowerCase()}`;
			el.style.transform = face.transform;
			el.addEventListener("click", () => host.lookFrom(new THREE.Vector3(...face.dir)));
			this.cube.append(el);
		}
		for (const x of [-1, 1])
			for (const y of [-1, 1])
				for (const z of [-1, 1]) {
					const el = document.createElement("div");
					el.className = "corner";
					el.addEventListener("click", () => host.lookFrom(new THREE.Vector3(x, y, z)));
					this.cube.append(el);
					this.corners.push({ el, position: new THREE.Vector3(x, y, z) });
				}
		stage.append(this.cube);
		this.bindDrag(stage, host.dragOrbit);
		const home = document.createElement("button");
		home.type = "button";
		home.className = "home";
		home.title = "Reset view";
		home.setAttribute("aria-label", "Reset view");
		home.innerHTML = HOME_ICON;
		home.addEventListener("click", () => host.home());
		this.element.append(stage, home);
		// clicks here must not reach the canvas (block picking, pointer lock)
		for (const type of ["pointerdown", "pointerup", "click", "wheel"])
			this.element.addEventListener(type, (e) => e.stopPropagation());
		container.append(this.element);
	}

	private bindDrag(stage: HTMLElement, orbit: NavCubeHost["dragOrbit"]): void {
		let pointer: { id: number; x: number; y: number; dragging: boolean } | undefined;
		let suppressClick = false;
		stage.addEventListener("pointerdown", (event) => {
			if (event.button !== 0 || pointer) return;
			pointer = { id: event.pointerId, x: event.clientX, y: event.clientY, dragging: false };
			suppressClick = false;
			// Keep the capture on the original face or corner so a stationary press still clicks it.
			(event.target as HTMLElement).setPointerCapture?.(event.pointerId);
		});
		stage.addEventListener("pointermove", (event) => {
			if (pointer?.id !== event.pointerId) return;
			const dx = event.clientX - pointer.x;
			const dy = event.clientY - pointer.y;
			if (!pointer.dragging && Math.hypot(dx, dy) < DRAG_THRESHOLD) return;
			pointer.dragging = true;
			pointer.x = event.clientX;
			pointer.y = event.clientY;
			suppressClick = true;
			stage.classList.add("dragging");
			orbit(dx, dy);
		});
		const release = (event: PointerEvent) => {
			if (pointer?.id !== event.pointerId) return;
			pointer = undefined;
			stage.classList.remove("dragging");
		};
		for (const type of ["pointerup", "pointercancel", "lostpointercapture"] as const)
			stage.addEventListener(type, release);
		stage.addEventListener(
			"click",
			(event) => {
				if (!suppressClick || event.detail === 0) return;
				suppressClick = false;
				event.stopPropagation();
			},
			{ capture: true }
		);
	}

	setVisible(visible: boolean): void {
		this.element.hidden = !visible;
	}

	/** World axes as the camera sees them (rotation only, CSS's y points down). */
	update(camera: THREE.Camera): void {
		if (this.element.hidden) return;
		camera.updateWorldMatrix(true, false);
		this.matrix.extractRotation(camera.matrixWorldInverse);
		this.matrix.premultiply(this.flip).multiply(this.flip);
		const css = `matrix3d(${this.matrix.elements.map((v) => v.toFixed(5)).join(",")})`;
		if (css === this.last) return;
		this.last = css;
		this.cube.style.transform = css;
		// corner dots are billboards: place them, never rotate them
		const facing = inverseRotation(this.matrix);
		for (const { el, position } of this.corners)
			el.style.transform = `translate3d(${position.x * HALF}px,${-position.y * HALF}px,${position.z * HALF}px) ${facing}`;
	}

	dispose(): void {
		this.element.remove();
	}
}

const inverse = new THREE.Matrix4();
function inverseRotation(m: THREE.Matrix4): string {
	inverse.copy(m).transpose();
	return `matrix3d(${inverse.elements.map((v) => v.toFixed(5)).join(",")})`;
}
