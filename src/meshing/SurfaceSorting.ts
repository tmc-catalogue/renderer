import * as THREE from "three";

// Sorting is synchronous, so sections can share the four byte histograms.
const buckets = new Uint32Array(4 * 256);

function sortFaces(order: Uint32Array, scratch: Uint32Array, keys: Uint32Array) {
	const count = order.length;
	// Small camera steps usually move faces only a few places. Bound insertion
	// work to keep large jumps linear. The repaired prefix is stable, so the
	// radix fallback can continue from it without restoring the original order.
	let moves = 0;
	for (let i = 1; i < count; i++) {
		const face = order[i];
		const key = keys[face];
		if (keys[order[i - 1]] <= key) continue;
		let j = i;
		do {
			order[j] = order[j - 1];
			j--;
		} while (j > 0 && keys[order[j - 1]] > key);
		order[j] = face;
		moves += i - j;
		if (moves > count * 2) break;
	}
	if (moves <= count * 2) return order;

	// Frequencies don't depend on the permutation. Read the keys sequentially
	// just once and leave the order untouched for any constant bytes.
	buckets.fill(0);
	for (let i = 0; i < count; i++) {
		const key = keys[i];
		buckets[key & 255]++;
		buckets[256 + ((key >>> 8) & 255)]++;
		buckets[512 + ((key >>> 16) & 255)]++;
		buckets[768 + (key >>> 24)]++;
	}
	for (let shift = 0, start = 0; shift < 32; shift += 8, start += 256) {
		if (buckets[start + ((keys[0] >>> shift) & 255)] === count) continue;
		let offset = 0;
		for (let b = start; b < start + 256; b++) {
			const n = buckets[b];
			buckets[b] = offset;
			offset += n;
		}
		for (let i = 0; i < count; i++) {
			const face = order[i];
			scratch[buckets[start + ((keys[face] >>> shift) & 255)]++] = face;
		}
		[order, scratch] = [scratch, order];
	}
	return order;
}

/**
 * Stable linear-time depth sorting. Unchanged order never dirties the GPU buffer.
 *
 * With `cells` (each face's block), faces sort by their cell's per-axis block
 * distance from the eye first: a block can only hide one lying beyond it on every
 * axis, so this is exact where face-center depth is not (a glass top over a water
 * side face could measure farther and let the water paint over it).
 */
export function installSurfaceSorting(
	mesh: THREE.Mesh,
	centers: Float32Array,
	onlyWhenTransparent = false,
	cells?: Int32Array
): void {
	const index = mesh.geometry.index!;
	index.setUsage(THREE.DynamicDrawUsage);
	const previous = mesh.onBeforeRender;
	// Cutout sections may never fade. Keep their original face order in the
	// geometry until blending starts, then retain the sorter across later fades.
	let sort = onlyWhenTransparent ? undefined : createSurfaceSorter(index, centers, cells);
	mesh.onBeforeRender = (renderer, scene, camera, geometry, material, group) => {
		previous.call(mesh, renderer, scene, camera, geometry, material, group);
		if (onlyWhenTransparent && !material.transparent) return;
		sort ??= createSurfaceSorter(index, centers, cells);
		sort(camera, mesh.matrixWorld);
	};
}

function createSurfaceSorter(
	index: THREE.BufferAttribute,
	centers: Float32Array,
	cells?: Int32Array
) {
	const base = index.array.slice();
	const count = centers.length / 3;
	let order = new Uint32Array(count);
	for (let i = 0; i < count; i++) order[i] = i;
	let scratch = new Uint32Array(count);
	const depths = new Float32Array(count);
	const keys = new Uint32Array(depths.buffer);
	const view = new THREE.Matrix4();
	const eye = new THREE.Vector3();
	const inverse = new THREE.Matrix4();
	let lastX = NaN,
		lastY = NaN,
		lastZ = NaN,
		lastEyeX = NaN,
		lastEyeY = NaN,
		lastEyeZ = NaN;
	return (camera: THREE.Camera, matrixWorld: THREE.Matrix4) => {
		view.multiplyMatrices(camera.matrixWorldInverse, matrixWorld);
		const e = view.elements,
			x = e[2],
			y = e[6],
			z = e[10];
		if (cells) {
			eye
				.setFromMatrixPosition(camera.matrixWorld)
				.applyMatrix4(inverse.copy(matrixWorld).invert())
				.round();
		}
		if (
			x === lastX &&
			y === lastY &&
			z === lastZ &&
			eye.x === lastEyeX &&
			eye.y === lastEyeY &&
			eye.z === lastEyeZ
		)
			return;
		lastX = x;
		lastY = y;
		lastZ = z;
		lastEyeX = eye.x;
		lastEyeY = eye.y;
		lastEyeZ = eye.z;
		// Depth spans under 64 blocks within a section, so cell distance dominates.
		if (cells) {
			for (let i = 0, p = 0; i < count; i++, p += 3)
				depths[i] =
					Math.fround(centers[p] * x + centers[p + 1] * y + centers[p + 2] * z) -
					64 *
						(Math.abs(cells[p] - eye.x) +
							Math.abs(cells[p + 1] - eye.y) +
							Math.abs(cells[p + 2] - eye.z));
		} else {
			for (let i = 0, p = 0; i < count; i++, p += 3)
				depths[i] = centers[p] * x + centers[p + 1] * y + centers[p + 2] * z;
		}
		let sorted = true;
		for (let i = 1; i < count; i++)
			if (depths[order[i - 1]] > depths[order[i]]) {
				sorted = false;
				break;
			}
		if (sorted) return;
		// Reuse the depth buffer only after the numeric check (-0 equals +0
		// there, but sorts before +0 when a reorder is required).
		for (let i = 0; i < count; i++) {
			const bits = keys[i];
			keys[i] = bits & 0x80000000 ? ~bits : bits ^ 0x80000000;
		}
		if (sortFaces(order, scratch, keys) === scratch) [order, scratch] = [scratch, order];
		let first = index.count,
			last = -1;
		for (let i = 0; i < count; i++) {
			const src = order[i] * 6,
				dst = i * 6;
			if (index.array[dst] === base[src]) continue;
			first = Math.min(first, dst);
			last = dst + 6;
			for (let k = 0; k < 6; k++) index.array[dst + k] = base[src + k];
		}
		if (last > first) {
			index.addUpdateRange(first, last - first);
			index.needsUpdate = true;
		}
	};
}
