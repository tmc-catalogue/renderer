import * as THREE from "three";
import type { EntityPicking } from "./EntityPicking";

export interface EntityInstancingStats {
	/** Mesh draws the entities would have taken without instancing. */
	meshesBefore: number;
	/** Mesh draws left after instancing (instanced batches plus unbatched meshes). */
	meshesAfter: number;
	/** Number of InstancedMesh batches created. */
	batches: number;
	/** Number of entity mesh parts folded into those batches. */
	instancedParts: number;
}

export interface EntityInstancingResult {
	/** Objects to add to the schematic group: instanced batches, then entities with parts left. */
	objects: THREE.Object3D[];
	stats: EntityInstancingStats;
}

interface Part {
	mesh: THREE.Mesh;
	matrix: THREE.Matrix4;
	entityId: string;
	root: THREE.Object3D;
}

const materialsOf = (mesh: THREE.Mesh) =>
	Array.isArray(mesh.material) ? mesh.material : [mesh.material];

/** A part can share a draw with others when nothing about it is per-object. */
function instanceable(mesh: THREE.Mesh, matrix: THREE.Matrix4) {
	if (
		(mesh as THREE.InstancedMesh).isInstancedMesh ||
		(mesh as THREE.SkinnedMesh).isSkinnedMesh ||
		mesh.children.length > 0 ||
		Object.keys(mesh.geometry.morphAttributes).length > 0 ||
		mesh.onBeforeRender !== THREE.Object3D.prototype.onBeforeRender
	)
		return false;
	// Instances share one draw, so their transparent faces can't be depth sorted
	// against each other. Mirrored instances would also need flipped winding.
	if (materialsOf(mesh).some((m) => !m || m.transparent)) return false;
	return matrix.determinant() > 0;
}

function hasRenderable(root: THREE.Object3D) {
	let found = false;
	root.traverseVisible((o) => {
		if ((o as THREE.Mesh).isMesh || (o as THREE.Sprite).isSprite || (o as THREE.Line).isLine)
			found = true;
	});
	return found;
}

/**
 * Fold repeated entity parts into InstancedMesh batches. Entity templates are cloned,
 * so the same part of every boat, minecart or item frame shares one geometry and one
 * material; each such pair becomes a single draw however many entities use it.
 *
 * Roots must not be in the scene yet: matrices are taken relative to each root's parent
 * (normally none), which is the schematic group the results are added to.
 */
export function instanceEntityMeshes(
	roots: THREE.Object3D[],
	minInstances = 2,
	picking?: EntityPicking
): EntityInstancingResult {
	const buckets = new Map<string, Part[]>();
	let meshesBefore = 0;
	for (const root of roots) {
		root.updateMatrixWorld(true);
		const parentInverse = root.parent ? root.parent.matrixWorld.clone().invert() : null;
		const entityId = String(root.userData.entityId ?? root.name);
		root.traverseVisible((object) => {
			const mesh = object as THREE.Mesh;
			if (!mesh.isMesh) return;
			meshesBefore++;
			const matrix = parentInverse
				? parentInverse.clone().multiply(mesh.matrixWorld)
				: mesh.matrixWorld.clone();
			if (!instanceable(mesh, matrix)) return;
			const key = [
				mesh.geometry.uuid,
				...materialsOf(mesh).map((m) => m.uuid),
				mesh.renderOrder,
				mesh.layers.mask,
				mesh.castShadow,
				mesh.receiveShadow,
			].join("|");
			let bucket = buckets.get(key);
			if (!bucket) buckets.set(key, (bucket = []));
			bucket.push({ mesh, matrix, entityId, root });
		});
	}

	const batches: THREE.InstancedMesh[] = [];
	let instancedParts = 0;
	for (const parts of buckets.values()) {
		if (parts.length < minInstances) continue;
		const { mesh: first } = parts[0];
		const batch = new THREE.InstancedMesh(first.geometry, first.material, parts.length);
		batch.name = "entity_instances:" + (first.name || first.geometry.name || "part");
		batch.instanceMatrix.setUsage(THREE.StaticDrawUsage);
		batch.castShadow = first.castShadow;
		batch.receiveShadow = first.receiveShadow;
		batch.renderOrder = first.renderOrder;
		batch.layers.mask = first.layers.mask;
		parts.forEach((part, i) => {
			batch.setMatrixAt(i, part.matrix);
			part.mesh.removeFromParent();
		});
		batch.instanceMatrix.needsUpdate = true;
		batch.computeBoundingBox();
		batch.computeBoundingSphere();
		batch.userData.instancedEntities = true;
		// Which entity each instance belongs to, for picking and inspection.
		batch.userData.entityIds = parts.map((part) => part.entityId);
		picking?.batch(batch, parts);
		batches.push(batch);
		instancedParts += parts.length;
	}

	const remaining = roots.filter(hasRenderable);
	return {
		objects: [...batches, ...remaining],
		stats: {
			meshesBefore,
			meshesAfter: meshesBefore - instancedParts + batches.length,
			batches: batches.length,
			instancedParts,
		},
	};
}
