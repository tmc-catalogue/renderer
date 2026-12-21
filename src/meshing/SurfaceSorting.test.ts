import { describe, expect, it, vi } from "vitest";
import * as THREE from "three";
import { installSurfaceSorting } from "./SurfaceSorting";

// A stable comparison sort over the previous frame's order models the original
// radix passes. Keep the two Float32 stores and the numeric early-out separate.
function checkFrames(centers: Float32Array, cells?: Int32Array) {
	const count = centers.length / 3;
	const geometry = new THREE.BufferGeometry();
	const base = Array.from({ length: count }, (_, i) =>
		[0, 2, 1, 0, 3, 2].map((k) => 65536 + i * 4 + k)
	).flat();
	const index = new THREE.Uint32BufferAttribute(base, 1);
	geometry.setIndex(index);
	const mesh = new THREE.Mesh(geometry, new THREE.MeshBasicMaterial({ transparent: true }));
	const camera = new THREE.PerspectiveCamera();
	const order = Array.from({ length: count }, (_, i) => i);
	installSurfaceSorting(mesh, centers, true, cells);
	const draw = () => {
		camera.updateMatrixWorld();
		mesh.updateMatrixWorld();
		const view = new THREE.Matrix4().multiplyMatrices(camera.matrixWorldInverse, mesh.matrixWorld);
		const eye = camera.position.clone().applyMatrix4(mesh.matrixWorld.clone().invert()).round();
		const depths = new Float32Array(count);
		for (let i = 0; i < count; i++) {
			const p = 3 * i;
			const e = view.elements;
			depths[i] = centers[p] * e[2] + centers[p + 1] * e[6] + centers[p + 2] * e[10];
			if (cells)
				depths[i] -=
					64 *
					(Math.abs(cells[p] - eye.x) +
						Math.abs(cells[p + 1] - eye.y) +
						Math.abs(cells[p + 2] - eye.z));
		}
		const old = order.slice();
		if (mesh.material.transparent && order.some((f, i) => i && depths[order[i - 1]] > depths[f]))
			order.sort((a, b) => {
				if (depths[a] === 0 && depths[b] === 0)
					return Number(Object.is(depths[b], -0)) - Number(Object.is(depths[a], -0));
				return depths[a] - depths[b];
			});
		const first = order.findIndex((f, i) => f !== old[i]);
		let last = count - 1;
		while (last >= 0 && order[last] === old[last]) last--;
		index.clearUpdateRanges();
		const version = index.version;
		mesh.onBeforeRender(null as any, null as any, camera, geometry, mesh.material, null as any);
		expect(index.version).toBe(version + Number(first !== -1));
		expect(index.updateRanges).toEqual(
			first === -1 ? [] : [{ start: first * 6, count: (last - first + 1) * 6 }]
		);
		expect(Array.from(index.array)).toEqual(order.flatMap((f) => base.slice(f * 6, f * 6 + 6)));
	};
	return { draw, mesh, camera };
}

describe("transparent surface sorting", () => {
	it("defers the index copy until a cutout fades and reuses it across fades", () => {
		const geometry = new THREE.BufferGeometry();
		const a = [0, 1, 2, 0, 2, 3];
		const b = [4, 5, 6, 4, 6, 7];
		const c = [8, 9, 10, 8, 10, 11];
		const index = new THREE.Uint16BufferAttribute([...a, ...b, ...c], 1);
		geometry.setIndex(index);
		const original = index.array;
		const copy = vi.spyOn(original, "slice");
		const mesh = new THREE.Mesh(geometry, new THREE.MeshBasicMaterial());
		const camera = new THREE.PerspectiveCamera();
		const previous = vi.fn();
		mesh.onBeforeRender = previous;
		installSurfaceSorting(mesh, new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, -1]), true);
		const hook = mesh.onBeforeRender;
		expect(index.usage).toBe(THREE.DynamicDrawUsage);
		const draw = (transparent: boolean, expected: number[], version: number) => {
			mesh.material.transparent = transparent;
			mesh.updateMatrixWorld();
			mesh.onBeforeRender(null as any, null as any, camera, geometry, mesh.material, null as any);
			expect(mesh.onBeforeRender).toBe(hook);
			expect(geometry.index?.array).toBe(original);
			expect(Array.from(original)).toEqual(expected);
			expect(index.version).toBe(version);
		};
		draw(false, [...a, ...b, ...c], 0);
		expect(copy).not.toHaveBeenCalled();
		draw(true, [...c, ...a, ...b], 1);
		mesh.scale.z = -1;
		draw(false, [...c, ...a, ...b], 1);
		draw(true, [...a, ...b, ...c], 2);
		expect(copy).toHaveBeenCalledTimes(1);
		expect(previous).toHaveBeenCalledTimes(4);
	});

	it.each([false, true])("matches prior-order ties and transforms with cells=%s", (weighted) => {
		const centers = new Float32Array(769 * 3);
		const cells = new Int32Array(centers.length);
		for (let i = 0; i < centers.length; i++) {
			const j = i % (3 * 701);
			cells[i] = ((j * 311 + Math.floor(j / 17)) % 16) - 8;
			centers[i] = cells[i] + (j % 3 === 1 ? Math.sin(j) * 0.5 : 0);
		}
		const { draw, mesh, camera } = checkFrames(centers, weighted ? cells : undefined);
		for (const angle of [2, 2.01, 2.03, 2.04, -1, 0, 0]) {
			camera.position.set(130 * Math.sin(angle), 80, 130 * Math.cos(angle));
			camera.lookAt(0, 0, 0);
			draw();
		}
		camera.rotation.set(0, 0, 0);
		camera.position.set(-0.51, 1, 0);
		draw();
		camera.position.x = -0.5;
		draw();
		mesh.position.set(3, 2, 1);
		draw();
		mesh.material.transparent = false;
		mesh.rotation.set(0.3, -1, 0);
		mesh.scale.set(2, 0.25, -1);
		draw();
		mesh.material.transparent = true;
		draw();
	});
	it("preserves signed zero in the early-out and on reordering", () => {
		checkFrames(new Float32Array([0, 0, 0, -0, -0, -0])).draw();
		checkFrames(new Float32Array([0, 0, 0, -0, -0, -0, 0, 0, -1])).draw();
	});
	it("keeps the resulting permutation when just the low byte varies", () => {
		const centers = new Float32Array(64 * 3);
		for (let i = 0; i < 64; i++) centers[3 * i + 2] = 1 + (63 - i) * 2 ** -23;
		const { draw, mesh } = checkFrames(centers);
		draw();
		mesh.scale.z = -1;
		draw();
		mesh.scale.z = 1;
		draw();
	});
	it("rounds depth before applying the cell weight and updates just the interior", () => {
		const { draw, mesh } = checkFrames(
			new Float32Array([0, 0, 0, 1, 0, 96, 0, 0, 96, 0, 0, 70, 0, 0, 120]),
			new Int32Array([0, 0, 0, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1])
		);
		mesh.matrixAutoUpdate = false;
		mesh.matrix.elements[2] = 0.000003;
		mesh.matrixWorldNeedsUpdate = true;
		draw();
	});
	it("sorts exact depths, skips unchanged orders and updates after reversal", () => {
		const centers = new Float32Array(
			Array.from({ length: 500 }, (_, i) => [
				Math.sin(i * 19) * 10,
				Math.cos(i * 7) * 10,
				Math.sin(i * 3) * 10,
			]).flat()
		);
		const geometry = new THREE.BufferGeometry();
		geometry.setIndex(Array.from({ length: 500 * 6 }, (_, i) => i));
		const mesh = new THREE.Mesh(geometry, new THREE.MeshBasicMaterial());
		installSurfaceSorting(mesh, centers);
		const camera = new THREE.PerspectiveCamera();
		const run = () =>
			mesh.onBeforeRender(null as any, null as any, camera, geometry, mesh.material, null as any);
		for (let turn = 0; turn < 20; turn++) {
			camera.position.set(Math.sin(turn) * 30, 20, Math.cos(turn) * 30);
			camera.lookAt(0, 0, 0);
			camera.updateMatrixWorld();
			run();
			const e = camera.matrixWorldInverse.elements;
			const depths = Array.from({ length: 500 }, (_, i) => {
				const f = geometry.index!.getX(i * 6) / 6;
				return Math.fround(
					centers[f * 3] * e[2] + centers[f * 3 + 1] * e[6] + centers[f * 3 + 2] * e[10]
				);
			});
			expect(depths).toEqual([...depths].sort((a, b) => a - b));
			const version = geometry.index!.version;
			run();
			expect(geometry.index!.version).toBe(version);
			// Translation with the same orientation never changes relative depth order.
			camera.position.x += 3;
			camera.updateMatrixWorld();
			run();
			expect(geometry.index!.version).toBe(version);
		}
	});
	it("does not upload when the direction changes but the face order does not", () => {
		const geometry = new THREE.BufferGeometry();
		geometry.setIndex([0, 1, 2, 0, 2, 3, 4, 5, 6, 4, 6, 7]);
		const mesh = new THREE.Mesh(geometry, new THREE.MeshBasicMaterial());
		installSurfaceSorting(mesh, new Float32Array([0, 0, -2, 0, 0, 2]));
		const camera = new THREE.PerspectiveCamera();
		camera.position.z = 10;
		camera.updateMatrixWorld();
		const run = () =>
			mesh.onBeforeRender(null as any, null as any, camera, geometry, mesh.material, null as any);
		run();
		const version = geometry.index!.version;
		camera.lookAt(1, 0, 0);
		camera.updateMatrixWorld();
		run();
		expect(geometry.index!.version).toBe(version);
	});
});
