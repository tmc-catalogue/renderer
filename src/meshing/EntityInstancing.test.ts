import { describe, expect, it } from "vitest";
import * as THREE from "three";
import { instanceEntityMeshes } from "./EntityInstancing";

function boatTemplate() {
	const wood = new THREE.MeshLambertMaterial({ color: 0x8b5a2b });
	const hull = new THREE.Mesh(new THREE.BoxGeometry(1, 0.3, 2), wood);
	const paddle = new THREE.Mesh(new THREE.BoxGeometry(0.1, 0.1, 1), wood);
	paddle.position.set(0.6, 0.4, 0);
	const chest = new THREE.Mesh(new THREE.BoxGeometry(0.8, 0.8, 0.8), wood);
	chest.position.y = 0.5;
	const model = new THREE.Group();
	model.rotation.y = Math.PI;
	model.add(hull, paddle, chest);
	return model;
}

function entity(template: THREE.Object3D, id: string, x: number, yaw = 0) {
	const root = new THREE.Group();
	root.userData.entityId = id;
	root.rotation.y = yaw;
	root.position.set(x, 1, 2);
	root.add(template.clone());
	return root;
}

function drawnPositions(objects: THREE.Object3D[]) {
	const out: string[] = [];
	const scene = new THREE.Group();
	scene.add(...objects);
	scene.updateMatrixWorld(true);
	const m = new THREE.Matrix4();
	const v = new THREE.Vector3();
	scene.traverseVisible((o) => {
		if (o instanceof THREE.InstancedMesh)
			for (let i = 0; i < o.count; i++) {
				o.getMatrixAt(i, m);
				m.premultiply(o.matrixWorld);
				out.push(
					v
						.setFromMatrixPosition(m)
						.toArray()
						.map((n) => n.toFixed(4))
						.join(",")
				);
			}
		else if (o instanceof THREE.Mesh)
			out.push(
				v
					.setFromMatrixPosition(o.matrixWorld)
					.toArray()
					.map((n) => n.toFixed(4))
					.join(",")
			);
	});
	return out.sort();
}

describe("instanceEntityMeshes", () => {
	it("draws each repeated part once for all forty boats", () => {
		const template = boatTemplate();
		const roots = Array.from({ length: 40 }, (_, i) =>
			entity(template, "minecraft:chest_boat", i * 3, i * 0.3)
		);
		const before = drawnPositions(roots.map((r) => r.clone()));
		const { objects, stats } = instanceEntityMeshes(roots);
		expect(stats).toEqual({ meshesBefore: 120, meshesAfter: 3, batches: 3, instancedParts: 120 });
		expect(objects).toHaveLength(3);
		expect(objects.every((o) => o instanceof THREE.InstancedMesh)).toBe(true);
		expect(drawnPositions(objects)).toEqual(before);
		const batch = objects[0] as THREE.InstancedMesh;
		expect(batch.count).toBe(40);
		expect(batch.userData.entityIds).toEqual(Array(40).fill("minecraft:chest_boat"));
		expect(batch.boundingSphere).not.toBeNull();
	});

	it("keeps full instance transforms, including rotation and scale", () => {
		const template = boatTemplate();
		const roots = [entity(template, "a", 0, 1.2), entity(template, "b", 5, -0.4)];
		roots[1].scale.setScalar(1.5);
		roots[0].updateMatrixWorld(true);
		const hull = roots[0].children[0].children[0] as THREE.Mesh;
		const expected = hull.matrixWorld.clone();
		const { objects } = instanceEntityMeshes(roots);
		const batch = objects.find(
			(o) => (o as THREE.InstancedMesh).geometry === hull.geometry
		) as THREE.InstancedMesh;
		const actual = new THREE.Matrix4();
		batch.getMatrixAt(0, actual);
		expect(actual.elements.map((n) => +n.toFixed(6))).toEqual(
			expected.elements.map((n) => +n.toFixed(6))
		);
	});

	it("leaves singletons, transparent, mirrored and hidden parts on their entity", () => {
		const shared = new THREE.BoxGeometry();
		const solid = new THREE.MeshLambertMaterial();
		const glass = new THREE.MeshBasicMaterial({ transparent: true, opacity: 0.5 });
		const make = (id: string, x: number) => {
			const root = new THREE.Group();
			root.userData.entityId = id;
			root.position.x = x;
			const body = new THREE.Mesh(shared, solid);
			const label = new THREE.Mesh(shared, glass);
			const mirrored = new THREE.Mesh(shared, solid);
			mirrored.scale.x = -1;
			const hidden = new THREE.Mesh(shared, solid);
			hidden.visible = false;
			root.add(body, label, mirrored, hidden);
			return root;
		};
		const lone = new THREE.Group();
		lone.userData.entityId = "lone";
		lone.add(new THREE.Mesh(new THREE.SphereGeometry(), solid));
		const roots = [make("x", 0), make("y", 4), lone];
		const { objects, stats } = instanceEntityMeshes(roots);
		const batches = objects.filter((o) => o instanceof THREE.InstancedMesh);
		expect(batches).toHaveLength(1);
		expect((batches[0] as THREE.InstancedMesh).count).toBe(2);
		// Both entities keep their label and mirrored part; the lone sphere stays as is.
		expect(objects.filter((o) => !(o instanceof THREE.InstancedMesh))).toEqual(roots);
		expect(roots[0].children).toHaveLength(3);
		expect(stats).toEqual({ meshesBefore: 7, meshesAfter: 6, batches: 1, instancedParts: 2 });
	});

	it("does not mix parts that share geometry but not material", () => {
		const geometry = new THREE.BoxGeometry();
		const roots = [0xff0000, 0x00ff00, 0xff0000].map((color, i) => {
			const root = new THREE.Group();
			root.position.x = i;
			root.add(new THREE.Mesh(geometry, new THREE.MeshLambertMaterial({ color })));
			return root;
		});
		const { stats } = instanceEntityMeshes(roots);
		expect(stats.batches).toBe(0);
		expect(stats.meshesAfter).toBe(3);
	});

	it("returns the entities untouched when nothing repeats", () => {
		const roots = [entity(boatTemplate(), "a", 0)];
		const { objects, stats } = instanceEntityMeshes(roots);
		expect(objects).toEqual(roots);
		expect(stats.batches).toBe(0);
	});
});
