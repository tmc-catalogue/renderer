// FloorGrid.ts
// Infinite-looking ground grid under the build (shulkr-style): one large plane whose
// fragment shader draws anti-aliased minor/major lines with a level of detail picked
// from screen-space derivatives, so line density stays constant as you zoom, and a
// radial fade so the plane never shows an edge.
import * as THREE from "three";

const SIZE = 8000;
const GROUND_GAP = 0.05;

const vertexShader = /* glsl */ `
	varying vec3 vWorldPos;
	void main() {
		vec4 wp = modelMatrix * vec4(position, 1.0);
		vWorldPos = wp.xyz;
		gl_Position = projectionMatrix * viewMatrix * wp;
	}
`;

const fragmentShader = /* glsl */ `
	precision highp float;
	varying vec3 vWorldPos;
	uniform vec3 uColor;
	uniform float uMinorOpacity;
	uniform float uMajorOpacity;
	uniform vec2 uCenter;
	uniform float uFadeStart;
	uniform float uFadeEnd;

	const float N = 5.0;
	const float TARGET_PX = 32.0;

	float lineCoverage(vec2 coord, float cell, vec2 footprint) {
		vec2 c = coord / cell;
		vec2 d = footprint / cell;
		vec2 g = abs(fract(c - 0.5) - 0.5) / max(d, vec2(1e-5));
		return 1.0 - clamp(min(g.x, g.y), 0.0, 1.0);
	}

	void main() {
		vec2 coord = vWorldPos.xz;
		vec2 ddx = dFdx(coord);
		vec2 ddy = dFdy(coord);
		vec2 footprint = vec2(length(vec2(ddx.x, ddy.x)), length(vec2(ddx.y, ddy.y)));
		float unitsPerPixel = sqrt(abs(ddx.x * ddy.y - ddx.y * ddy.x));

		float lod = max(0.0, log(unitsPerPixel * TARGET_PX) / log(N));
		float f = fract(lod);
		float cell0 = pow(N, floor(lod));
		float cell1 = cell0 * N;
		float cell2 = cell1 * N;

		float minor = mix(lineCoverage(coord, cell0, footprint), lineCoverage(coord, cell1, footprint), f) * uMinorOpacity;
		float major = mix(lineCoverage(coord, cell1, footprint), lineCoverage(coord, cell2, footprint), f) * uMajorOpacity;
		float alpha = max(minor, major);

		alpha *= 1.0 - smoothstep(uFadeStart, uFadeEnd, length(coord - uCenter));

		if (alpha < 0.002) discard;
		gl_FragColor = vec4(uColor, alpha);
	}
`;

export interface FloorGridOptions {
	color?: THREE.ColorRepresentation;
	minorOpacity?: number;
	majorOpacity?: number;
}

export class FloorGrid {
	readonly mesh: THREE.Mesh<THREE.PlaneGeometry, THREE.ShaderMaterial>;
	private material: THREE.ShaderMaterial;

	constructor(options: FloorGridOptions = {}) {
		this.material = new THREE.ShaderMaterial({
			transparent: true,
			depthWrite: false,
			side: THREE.DoubleSide,
			uniforms: {
				uColor: { value: new THREE.Color(options.color ?? 0xe4e0d8) },
				uMinorOpacity: { value: options.minorOpacity ?? 0.16 },
				uMajorOpacity: { value: options.majorOpacity ?? 0.32 },
				uCenter: { value: new THREE.Vector2() },
				uFadeStart: { value: 140 },
				uFadeEnd: { value: 560 },
			},
			vertexShader,
			fragmentShader,
		});
		this.mesh = new THREE.Mesh(new THREE.PlaneGeometry(SIZE, SIZE), this.material);
		this.mesh.name = "FloorGrid";
		this.mesh.rotation.x = -Math.PI / 2;
		this.mesh.renderOrder = 0.5;
		this.mesh.frustumCulled = false;
		// keep the grid out of picking, bounds and exports
		this.mesh.raycast = () => {};
		this.mesh.userData.isHelper = true;
	}

	/** Sit just under the lowest block layer so it never z-fights the build. */
	setGroundY(y: number): void {
		this.mesh.position.y = y - GROUND_GAP;
	}

	/** Scale the fade to the build: big builds keep more grid around them. */
	setExtent(radius: number): void {
		this.material.uniforms.uFadeStart.value = Math.max(radius * 3, 40);
		this.material.uniforms.uFadeEnd.value = Math.max(radius * 8, 200);
	}

	setVisible(visible: boolean): void {
		this.mesh.visible = visible;
	}

	get visible(): boolean {
		return this.mesh.visible;
	}

	/** Follow the orbit target; draw over the build when viewed from below. */
	update(camera: THREE.Camera, focus: THREE.Vector3): void {
		this.mesh.position.x = focus.x;
		this.mesh.position.z = focus.z;
		this.mesh.renderOrder = camera.position.y >= this.mesh.position.y ? 0.5 : 2;
		this.material.uniforms.uCenter.value.set(focus.x, focus.z);
	}

	dispose(): void {
		this.mesh.removeFromParent();
		this.mesh.geometry.dispose();
		this.material.dispose();
	}
}
