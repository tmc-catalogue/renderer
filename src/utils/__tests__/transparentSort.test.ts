import { describe, expect, it } from "vitest";
import * as THREE from "three";
import { createTransparentSort } from "../transparentSort";

function section(key: string, center: THREE.Vector3Tuple, size: THREE.Vector3Tuple) {
	const mesh = new THREE.Mesh(new THREE.BoxGeometry(...size));
	mesh.position.set(...center);
	mesh.userData.surfaceSection = key;
	return mesh;
}

describe("transparent sort", () => {
	it("draws a lower section first from above even when its center is nearer", () => {
		const scene = new THREE.Scene();
		const group = new THREE.Group();
		scene.add(group);
		// Water fills section y=1 (blocks 16..31); a thin glass layer sits on top in y=2.
		const water = section("0,1,0", [7.5, 23.5, 7.5], [16, 16, 16]);
		const glass = section("0,2,0", [-0.5, 32, 7.5], [1, 1, 16]);
		group.add(water, glass);
		const camera = new THREE.PerspectiveCamera();
		// Far off to the side of the glass strip and above both: the water's center is closer.
		camera.position.set(30, 34, 7.5);
		scene.updateMatrixWorld(true);
		const sort = createTransparentSort(scene, () => camera);
		scene.onBeforeRender(null as any, scene, camera, null as any, null as any, null as any);
		const item = (object: THREE.Mesh, id: number) => ({
			id,
			object,
			geometry: object.geometry,
			groupOrder: 0,
			renderOrder: 0,
			z: 0,
		});
		const a = item(water, 1),
			b = item(glass, 2);
		expect(water.position.distanceTo(camera.position)).toBeLessThan(
			glass.position.distanceTo(camera.position)
		);
		expect(sort(a, b)).toBeLessThan(0);
		expect(sort(b, a)).toBeGreaterThan(0);

		// From below the order flips.
		camera.position.set(30, -20, 7.5);
		scene.updateMatrixWorld(true);
		scene.onBeforeRender(null as any, scene, camera, null as any, null as any, null as any);
		expect(sort(a, b)).toBeGreaterThan(0);
	});
});
