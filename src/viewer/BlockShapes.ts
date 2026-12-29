// Visible-shape hit testing for block picking: a click goes through the empty parts
// of a cell (beside a torch, above a slab, between fence arms) to whatever is behind.
import * as THREE from "three";

// Never targeted, like the game's outline: fluids, fire and invisible technical blocks.
const UNPICKABLE =
	/^(?:minecraft:)?(air|cave_air|void_air|water|lava|fire|soul_fire|bubble_column|light|structure_void|barrier|moving_piston)$/;

export const isPickable = (state: string): boolean => !UNPICKABLE.test(state.split("[", 1)[0]);

/** Triangles in cell-local space (cell centered on the origin); null = full cube. */
type Shape = { triangles: Float32Array; box: THREE.Box3 } | null;

const FULL_BOX = new THREE.Box3(
	new THREE.Vector3(-0.5, -0.5, -0.5),
	new THREE.Vector3(0.5, 0.5, 0.5)
);

export function extractShape(root: THREE.Object3D): Shape {
	root.updateMatrixWorld(true);
	const inverse = root.matrixWorld.clone().invert();
	const out: number[] = [];
	const v = new THREE.Vector3();
	const relative = new THREE.Matrix4();
	root.traverseVisible((child) => {
		const mesh = child as THREE.Mesh;
		const position = mesh.isMesh ? mesh.geometry?.getAttribute("position") : undefined;
		if (!position) return;
		relative.multiplyMatrices(inverse, mesh.matrixWorld);
		const index = mesh.geometry.index;
		const count = index ? index.count : position.count;
		for (let i = 0; i < count; i++) {
			v.fromBufferAttribute(position, index ? index.getX(i) : i).applyMatrix4(relative);
			out.push(v.x, v.y, v.z);
		}
	});
	if (out.length < 9) return null;
	const triangles = new Float32Array(out);
	const box = new THREE.Box3();
	for (let i = 0; i < triangles.length; i += 3)
		box.expandByPoint(v.set(triangles[i], triangles[i + 1], triangles[i + 2]));
	return { triangles, box };
}

export class BlockShapes {
	private shapes = new Map<string, Shape>();
	private pending = new Map<string, Promise<void>>();
	private generation = 0;

	constructor(private loadMesh: (state: string) => Promise<THREE.Object3D>) {}

	/** Model geometry is async; shapes not yet loaded pick as full cubes. */
	prefetch(states: Iterable<string>): Promise<void> {
		const loads: Promise<void>[] = [];
		for (const state of states) {
			if (!state || !isPickable(state) || this.shapes.has(state)) continue;
			let load = this.pending.get(state);
			if (!load) {
				const generation = this.generation;
				load = Promise.resolve()
					.then(() => this.loadMesh(state))
					.then((root) => {
						if (generation === this.generation) this.shapes.set(state, extractShape(root));
					})
					.catch(() => {
						if (generation === this.generation) this.shapes.set(state, null);
					})
					.finally(() => this.pending.delete(state));
				this.pending.set(state, load);
			}
			loads.push(load);
		}
		return Promise.all(loads).then(() => undefined);
	}

	/** Resource packs change models. */
	clear(): void {
		this.generation++;
		this.shapes.clear();
		this.pending.clear();
	}

	has(state: string): boolean {
		return this.shapes.has(state);
	}

	box(state: string): THREE.Box3 {
		return this.shapes.get(state)?.box ?? FULL_BOX;
	}

	/** `ray` is in the cell's local space. */
	hit(state: string, ray: THREE.Ray): boolean {
		return Number.isFinite(this.distance(state, ray));
	}

	/** Nearest triangle, so entities can be compared to the actual block surface. */
	distance(state: string, ray: THREE.Ray): number {
		if (!this.shapes.has(state)) {
			void this.prefetch([state]);
		}
		const shape = this.shapes.get(state);
		if (!shape) {
			if (FULL_BOX.containsPoint(ray.origin)) return 0;
			return ray.intersectBox(FULL_BOX, point) ? ray.origin.distanceTo(point) : Infinity;
		}
		if (!ray.intersectsBox(shape.box)) return Infinity;
		const t = shape.triangles;
		let distance = Infinity;
		for (let i = 0; i < t.length; i += 9) {
			a.set(t[i], t[i + 1], t[i + 2]);
			b.set(t[i + 3], t[i + 4], t[i + 5]);
			c.set(t[i + 6], t[i + 7], t[i + 8]);
			if (ray.intersectTriangle(a, b, c, false, point))
				distance = Math.min(distance, ray.origin.distanceTo(point));
		}
		return distance;
	}
}

const a = new THREE.Vector3(),
	b = new THREE.Vector3(),
	c = new THREE.Vector3(),
	point = new THREE.Vector3();
