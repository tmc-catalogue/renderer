import * as THREE from "three";

interface RenderItem {
	id: number;
	object: THREE.Object3D;
	geometry: THREE.BufferGeometry | null;
	groupOrder: number;
	renderOrder: number;
	z: number;
}

interface Bounds {
	frame: number;
	box: THREE.Box3;
	distance: number;
}

const EPSILON = 0.01;

/**
 * three sorts transparent objects by their origin, but chunk and batch meshes all sit
 * at the schematic origin, so translucent layers tied and drew in creation order
 * (stained glass inside a pool always painted over the water). Sort by real bounds
 * instead: something enclosed by another translucent mesh draws first, so the
 * enclosing surface (the water) blends over it; otherwise farthest first.
 */
export function createTransparentSort(scene: THREE.Scene, camera: () => THREE.Camera) {
	let frame = 0;
	const cache = new WeakMap<THREE.Object3D, Bounds>();
	const sphere = new THREE.Sphere();
	const eye = new THREE.Vector3();

	const previous = scene.onBeforeRender;
	scene.onBeforeRender = function (...args) {
		frame++;
		camera().getWorldPosition(eye);
		return previous.apply(this, args);
	};

	const bounds = (item: RenderItem): Bounds | null => {
		const geometry = item.geometry;
		if (!geometry) return null;
		const cached = cache.get(item.object);
		if (cached?.frame === frame) return cached;
		if (!geometry.boundingSphere) geometry.computeBoundingSphere();
		if (!geometry.boundingSphere) return null;
		sphere.copy(geometry.boundingSphere).applyMatrix4(item.object.matrixWorld);
		const box = cached?.box ?? new THREE.Box3();
		if (geometry.boundingBox) box.copy(geometry.boundingBox).applyMatrix4(item.object.matrixWorld);
		else sphere.getBoundingBox(box);
		const result = { frame, box, distance: sphere.center.distanceToSquared(eye) };
		cache.set(item.object, result);
		return result;
	};

	const encloses = (outer: THREE.Box3, inner: THREE.Box3) =>
		outer.min.x <= inner.min.x + EPSILON &&
		outer.min.y <= inner.min.y + EPSILON &&
		outer.min.z <= inner.min.z + EPSILON &&
		outer.max.x >= inner.max.x - EPSILON &&
		outer.max.y >= inner.max.y - EPSILON &&
		outer.max.z >= inner.max.z - EPSILON;

	/**
	 * Surface meshes are 16³ sections. A section can only hide one that lies
	 * beyond it on every axis, so ordering by per-axis section distance from the
	 * eye (farthest first) is an exact, consistent back-to-front order. Center
	 * distance let water one section below glass paint over it from above.
	 */
	const eyes = new WeakMap<THREE.Object3D, { frame: number; cell: THREE.Vector3 }>();
	const sections = new WeakMap<THREE.Object3D, number[]>();
	const inverse = new THREE.Matrix4();
	const sectionDistance = (object: THREE.Object3D): number | null => {
		const key = object.userData.surfaceSection;
		const parent = object.parent;
		if (typeof key !== "string" || !parent) return null;
		let section = sections.get(object);
		if (!section) sections.set(object, (section = key.split(",").map(Number)));
		let local = eyes.get(parent);
		if (local?.frame !== frame) {
			const cell = eye.clone().applyMatrix4(inverse.copy(parent.matrixWorld).invert());
			// Blocks are centered on integers, so section k spans [16k - 0.5, 16k + 15.5).
			cell.set(
				Math.floor((cell.x + 0.5) / 16),
				Math.floor((cell.y + 0.5) / 16),
				Math.floor((cell.z + 0.5) / 16)
			);
			eyes.set(parent, (local = { frame, cell }));
		}
		const { cell } = local;
		return (
			Math.abs(section[0] - cell.x) + Math.abs(section[1] - cell.y) + Math.abs(section[2] - cell.z)
		);
	};

	return (a: RenderItem, b: RenderItem): number => {
		if (a.groupOrder !== b.groupOrder) return a.groupOrder - b.groupOrder;
		if (a.renderOrder !== b.renderOrder) return a.renderOrder - b.renderOrder;
		if (a.object.parent === b.object.parent) {
			const sa = sectionDistance(a.object);
			const sb = sectionDistance(b.object);
			if (sa !== null && sb !== null && sa !== sb) return sb - sa;
		}
		const ba = bounds(a);
		const bb = bounds(b);
		if (ba && bb) {
			const aInB = encloses(bb.box, ba.box);
			const bInA = encloses(ba.box, bb.box);
			if (aInB !== bInA) return aInB ? -1 : 1;
			if (ba.distance !== bb.distance) return bb.distance - ba.distance;
		} else if (a.z !== b.z) {
			return b.z - a.z;
		}
		return a.id - b.id;
	};
}
