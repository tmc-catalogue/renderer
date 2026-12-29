import * as THREE from "three";

// Item sprites use alpha-tested planes. Raycasting only tests their two triangles,
// so sample the same UV on the sprite before accepting a hit.
const spritePixels = new WeakMap<THREE.Texture, ImageData | null>();

function readSpritePixels(map: THREE.Texture): ImageData | null {
	const image = map.image as HTMLImageElement;
	if (!image?.width || !image.height) return null;
	try {
		const canvas = document.createElement("canvas");
		canvas.width = image.width;
		canvas.height = image.height;
		const context = canvas.getContext("2d");
		if (!context) return null;
		context.drawImage(image, 0, 0);
		return context.getImageData(0, 0, image.width, image.height);
	} catch {
		// A texture with unreadable pixels can still be picked geometrically.
		return null;
	}
}

function missesSprite({ object, uv }: THREE.Intersection) {
	if (!uv || !(object instanceof THREE.Mesh) || !(object.geometry instanceof THREE.PlaneGeometry))
		return false;
	const { map, alphaTest, opacity } = object.material;
	if (!map || !alphaTest) return false;
	let pixels = spritePixels.get(map);
	if (pixels === undefined) {
		pixels = readSpritePixels(map);
		spritePixels.set(map, pixels);
	}
	if (!pixels) return false;
	if (map.matrixAutoUpdate) map.updateMatrix();
	const { x, y } = map.transformUv(uv.clone());
	const col = Math.min(pixels.width - 1, Math.floor(x * pixels.width));
	const row = Math.min(pixels.height - 1, Math.floor(y * pixels.height));
	return pixels.data[(row * pixels.width + col) * 4 + 3] * opacity < alphaTest * 255;
}

export interface PickedEntity {
	kind: "entity";
	id: string;
	/** Fractional schematic coordinates, including the rendered placement of riders. */
	position: { x: number; y: number; z: number };
	nbt: Readonly<Record<string, unknown>>;
}

/** Keep the link from drawn parts to their saved entity after batching removes their roots. */
export class EntityPicking {
	private owners = new WeakMap<THREE.Object3D, PickedEntity>();
	private batches = new WeakMap<THREE.InstancedMesh, (PickedEntity | undefined)[]>();
	private bounds = new WeakMap<PickedEntity, THREE.Box3>();
	private hitboxes = new WeakMap<PickedEntity, THREE.Box3>();

	register(root: THREE.Group, nbt: PickedEntity["nbt"]) {
		this.owners.set(root, {
			kind: "entity",
			id: root.userData.entityId,
			position: { x: 0, y: 0, z: 0 },
			nbt,
		});
	}

	setHitbox(root: THREE.Object3D, box: THREE.Box3) {
		const entity = this.owners.get(root);
		if (entity) this.hitboxes.set(entity, box);
	}

	/** Record the transformed model bounds in schematic space before instancing. */
	place(root: THREE.Group) {
		root.updateMatrixWorld(true);
		const part = new THREE.Box3();
		const visit = (node: THREE.Object3D, parent?: PickedEntity) => {
			if (!node.visible) return;
			const entity = this.owners.get(node) ?? parent;
			if (!entity) return;
			if (entity !== parent) {
				const { x, y, z } = new THREE.Vector3()
					.setFromMatrixPosition(node.matrixWorld)
					.addScalar(0.5);
				entity.position = { x, y, z };
				this.bounds.set(entity, new THREE.Box3());
			}
			if (node instanceof THREE.Mesh) {
				this.owners.set(node, entity);
				if (!node.geometry.boundingBox) node.geometry.computeBoundingBox();
				part.copy(node.geometry.boundingBox).applyMatrix4(node.matrixWorld);
				this.bounds.get(entity)?.union(part);
			}
			for (const child of node.children) visit(child, entity);
		};
		visit(root);
	}

	batch(mesh: THREE.InstancedMesh, parts: { mesh: THREE.Mesh }[]) {
		this.batches.set(
			mesh,
			parts.map((part) => this.owners.get(part.mesh))
		);
	}

	pick(objects: THREE.Object3D[], raycaster: THREE.Raycaster) {
		const hits: THREE.Intersection[] = [];
		for (const root of objects) {
			root.updateWorldMatrix(true, true);
			root.traverseVisible((part) => {
				if (part instanceof THREE.Mesh && part.layers.test(raycaster.layers))
					part.raycast(raycaster, hits);
			});
		}
		let nearest: { entity: PickedEntity; distance: number } | undefined;
		for (const hit of hits) {
			const { object, instanceId, distance } = hit;
			if (nearest && distance >= nearest.distance) continue;
			if (missesSprite(hit)) continue;
			const entity =
				object instanceof THREE.InstancedMesh && instanceId !== undefined
					? this.batches.get(object)?.[instanceId]
					: this.owners.get(object);
			if (entity) nearest = { entity, distance };
		}
		return nearest;
	}

	box(entity: PickedEntity) {
		return this.hitboxes.get(entity) ?? this.bounds.get(entity);
	}
}
