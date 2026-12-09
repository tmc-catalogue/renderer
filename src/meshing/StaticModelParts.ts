import * as THREE from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";

/** Parts with equal keys render identically and can share one geometry. */
function mergeKey(part: THREE.Mesh): string {
	const material = part.material;
	// These callers generate standard materials. Keep custom/array materials separate.
	const key =
		material instanceof THREE.MeshStandardMaterial &&
		!Object.prototype.hasOwnProperty.call(material, "onBeforeCompile")
			? JSON.stringify(
					Object.fromEntries(
						Object.entries(material)
							.filter(([key]) => !["uuid", "name", "version", "_listeners"].includes(key))
							.map(([key, value]) => [key, value instanceof THREE.Texture ? value.uuid : value])
					)
				)
			: part.uuid;
	const layout = Object.keys(part.geometry.attributes)
		.sort()
		.map((name) => {
			const attribute = part.geometry.getAttribute(name);
			return [name, attribute.itemSize, attribute.normalized, attribute.array.constructor.name];
		});
	return `${key}:${part.renderOrder}:${part.visible}:${part.castShadow}:${part.receiveShadow}:${!!part.geometry.index}:${JSON.stringify(layout)}`;
}

/**
 * Place baked parts at block cells. Parts used by many cells stay instanced; the
 * rest merge across block states by material, so a build with a hundred redstone
 * wire states draws a few meshes instead of hundreds of one-instance batches.
 * Consumes the parts' geometries.
 */
export function placeStaticModelParts(
	placements: ReadonlyArray<{
		parts: THREE.Mesh[];
		cells: ReadonlyArray<{ x: number; y: number; z: number }>;
	}>,
	ownMaterial: (material: THREE.Material) => THREE.Material,
	instanceThreshold = 64
): THREE.Mesh[] {
	const meshes: THREE.Mesh[] = [];
	const buckets = new Map<string, { geometries: THREE.BufferGeometry[]; mesh: THREE.Mesh }>();
	const matrix = new THREE.Matrix4();
	for (const { parts, cells } of placements)
		for (const part of parts) {
			if (Array.isArray(part.material) || cells.length >= instanceThreshold) {
				const material = Array.isArray(part.material)
					? part.material.map(ownMaterial)
					: ownMaterial(part.material);
				const instances = new THREE.InstancedMesh(part.geometry, material, cells.length);
				cells.forEach((cell, i) =>
					instances.setMatrixAt(i, matrix.makeTranslation(cell.x, cell.y, cell.z))
				);
				instances.instanceMatrix.needsUpdate = true;
				instances.computeBoundingSphere();
				meshes.push(instances);
				continue;
			}
			const key = mergeKey(part);
			let bucket = buckets.get(key);
			if (!bucket) buckets.set(key, (bucket = { geometries: [], mesh: part }));
			for (const cell of cells)
				bucket.geometries.push(part.geometry.clone().translate(cell.x, cell.y, cell.z));
			part.geometry.dispose();
		}
	for (const { geometries, mesh: source } of buckets.values()) {
		const material = ownMaterial(source.material as THREE.Material);
		const geometry = geometries.length === 1 ? geometries[0] : mergeGeometries(geometries);
		if (!geometry) {
			geometries.forEach((part) => meshes.push(new THREE.Mesh(part, material)));
			continue;
		}
		if (geometries.length > 1) geometries.forEach((part) => part.dispose());
		const mesh = new THREE.Mesh(geometry, material);
		mesh.renderOrder = source.renderOrder;
		geometry.computeBoundingSphere();
		meshes.push(mesh);
	}
	return meshes;
}

/** Bake generated static models into one mesh per equivalent material, without changing cached prototypes. */
export function bakeStaticModelParts(root: THREE.Object3D): THREE.Mesh[] {
	root.updateWorldMatrix(true, true);
	const inverse = root.matrixWorld.clone().invert();
	const buckets = new Map<string, { geometries: THREE.BufferGeometry[]; mesh: THREE.Mesh }>();
	root.traverse((part) => {
		if (!(part instanceof THREE.Mesh)) return;
		const stateKey = mergeKey(part);
		const geometry = part.geometry
			.clone()
			.applyMatrix4(new THREE.Matrix4().multiplyMatrices(inverse, part.matrixWorld));
		const bucket = buckets.get(stateKey);
		if (bucket) bucket.geometries.push(geometry);
		else
			buckets.set(stateKey, {
				geometries: [geometry],
				mesh: part,
			});
	});
	const meshes: THREE.Mesh[] = [];
	for (const { geometries, mesh: source } of buckets.values()) {
		const geometry = geometries.length === 1 ? geometries[0] : mergeGeometries(geometries);
		if (!geometry) {
			// Incompatible vertex layouts must remain separate rather than lose attributes.
			geometries.forEach((geometry) => meshes.push(new THREE.Mesh(geometry, source.material)));
			continue;
		}
		if (geometries.length > 1) geometries.forEach((part) => part.dispose());
		const mesh = new THREE.Mesh(geometry, source.material);
		mesh.name = source.name;
		mesh.visible = source.visible;
		mesh.renderOrder = source.renderOrder;
		mesh.castShadow = source.castShadow;
		mesh.receiveShadow = source.receiveShadow;
		mesh.userData = { ...source.userData };
		meshes.push(mesh);
	}
	return meshes;
}

/** Replace newly built, exclusively owned geometry; materials remain owned by the model. */
export function mergeOwnedStaticModelParts(root: THREE.Group): void {
	const meshes = bakeStaticModelParts(root);
	const keptMaterials = new Set(
		meshes.flatMap((mesh) => (Array.isArray(mesh.material) ? mesh.material : [mesh.material]))
	);
	const geometries = new Set<THREE.BufferGeometry>();
	const materials = new Set<THREE.Material>();
	root.traverse((part) => {
		if (!(part instanceof THREE.Mesh)) return;
		geometries.add(part.geometry);
		for (const material of Array.isArray(part.material) ? part.material : [part.material])
			materials.add(material);
	});
	geometries.forEach((geometry) => geometry.dispose());
	materials.forEach((material) => {
		if (!keptMaterials.has(material)) material.dispose();
	});
	root.clear();
	root.add(...meshes);
}
