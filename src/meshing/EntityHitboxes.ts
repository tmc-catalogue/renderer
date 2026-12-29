import * as THREE from "three";
import { hitboxScale, mobSize, vanillaId } from "./EntityData";

// [width, height] for the other Java EntityTypes. Displays and markers have no
// physical extent. Unknown types don't get a made-up box around the model.
const sizes: Record<string, [number, number]> = {
	armor_stand: [0.5, 1.975],
	arrow: [0.5, 0.5],
	boat: [1.375, 0.5625],
	breeze_wind_charge: [0.3125, 0.3125],
	dragon_fireball: [1, 1],
	egg: [0.25, 0.25],
	end_crystal: [2, 2],
	ender_dragon: [16, 8],
	ender_pearl: [0.25, 0.25],
	evoker_fangs: [0.5, 0.8],
	experience_bottle: [0.25, 0.25],
	experience_orb: [0.5, 0.5],
	eye_of_ender: [0.25, 0.25],
	falling_block: [0.98, 0.98],
	fireball: [1, 1],
	firework: [0.25, 0.25],
	firework_rocket: [0.25, 0.25],
	fishing_bobber: [0.25, 0.25],
	frostbite: [0.6, 1.95],
	glow_squid: [0.8, 0.8],
	item: [0.25, 0.25],
	leash_knot: [0.375, 0.5],
	lingering_potion: [0.25, 0.25],
	llama_spit: [0.25, 0.25],
	mannequin: [0.6, 1.8],
	minecart: [0.98, 0.7],
	nautilus: [0.875, 0.95],
	player: [0.6, 1.8],
	potion: [0.25, 0.25],
	shulker_bullet: [0.3125, 0.3125],
	small_fireball: [0.3125, 0.3125],
	snowball: [0.25, 0.25],
	spectral_arrow: [0.5, 0.5],
	splash_potion: [0.25, 0.25],
	squid: [0.8, 0.8],
	sulfur_cube: [0.49, 0.49],
	tnt: [0.98, 0.98],
	trident: [0.5, 0.5],
	wind_charge: [0.3125, 0.3125],
	wither_skull: [0.3125, 0.3125],
	zombie_nautilus: [0.875, 0.95],
};

const edges = [0, 1, 2, 3, 4, 5, 6, 7, 0, 2, 1, 3, 4, 6, 5, 7, 0, 4, 1, 5, 2, 6, 3, 7];

/**
 * The model hierarchy disappears during instancing. Keep six floats per hitbox
 * from the already decoded NBT, then build one indexed line draw only on demand.
 */
export class EntityHitboxes {
	private bounds: Float32Array;
	private count = 0;

	constructor(capacity: number) {
		this.bounds = new Float32Array(capacity * 6);
	}

	add(
		root: THREE.Object3D,
		id: string,
		data: Record<string, unknown>,
		onBox?: (root: THREE.Object3D, box: THREE.Box3) => void
	) {
		const position = root.parent ? root.getWorldPosition(new THREE.Vector3()) : root.position;
		if (Array.isArray(data.Passengers)) {
			let i = 0;
			for (const child of root.children) {
				if (!child.userData.entityId) continue;
				const rider = data.Passengers[i++];
				this.add(child, vanillaId(rider.id), rider, onBox);
			}
		}

		const { x, z } = position;
		let y = position.y;
		let w: number, h: number, d: number;
		if (id === "item_frame" || id === "glow_item_frame" || id === "painting") {
			const plane = (root.children[0] as THREE.Mesh<THREE.PlaneGeometry> | undefined)?.geometry
				?.parameters;
			w = id === "painting" ? (plane?.width ?? 1) : 0.75;
			h = id === "painting" ? (plane?.height ?? 1) : 0.75;
			d = 1 / 16;
			const facing = data.Facing ?? data.facing;
			if (facing === 0 || facing === 1) [h, d] = [d, h];
			if (facing === 4 || facing === 5) [w, d] = [d, w];
			y -= h / 2;
		} else if (id === "interaction") {
			w = d = Number(data.width ?? 1);
			h = Number(data.height ?? 1);
		} else {
			if (id === "armor_stand" && data.Marker) return;
			const mob = mobSize(id);
			const size =
				mob ??
				sizes[id] ??
				(id.endsWith("_minecart") ? sizes.minecart : /_(boat|raft)$/.test(id) ? sizes.boat : null);
			if (!size) return;
			let scale = 1;
			if (id === "armor_stand" && data.Small) scale = 0.5;
			else if (
				mob ||
				id === "sulfur_cube" ||
				id === "squid" ||
				id === "glow_squid" ||
				id.endsWith("nautilus") ||
				id === "frostbite"
			)
				scale = hitboxScale(id, data);
			w = d = size[0] * scale;
			h = size[1] * scale;
		}
		if (!(w > 0 && h > 0 && d > 0 && Number.isFinite(w + h + d))) return;
		if (this.count * 6 === this.bounds.length) {
			// Passengers can increase the count beyond the number of saved records.
			const grown = new Float32Array(Math.max(6, this.bounds.length * 2));
			grown.set(this.bounds);
			this.bounds = grown;
		}
		let i = this.count++ * 6;
		this.bounds[i++] = x - w / 2;
		this.bounds[i++] = y;
		this.bounds[i++] = z - d / 2;
		this.bounds[i++] = x + w / 2;
		this.bounds[i++] = y + h;
		this.bounds[i] = z + d / 2;
		onBox?.(
			root,
			new THREE.Box3(
				new THREE.Vector3(x - w / 2, y, z - d / 2),
				new THREE.Vector3(x + w / 2, y + h, z + d / 2)
			)
		);
	}

	build() {
		if (!this.count) return;
		const positions = new Float32Array(this.count * 8 * 3);
		const Index = this.count * 8 >= 65536 ? Uint32Array : Uint16Array;
		const indices = new Index(this.count * edges.length);
		let vertex = 0,
			index = 0;
		for (let i = 0; i < this.count; i++) {
			const start = i * 6;
			for (let corner = 0; corner < 8; corner++) {
				positions[vertex++] = this.bounds[start + (corner & 1 ? 3 : 0)];
				positions[vertex++] = this.bounds[start + (corner & 2 ? 4 : 1)];
				positions[vertex++] = this.bounds[start + (corner & 4 ? 5 : 2)];
			}
			for (const edge of edges) indices[index++] = i * 8 + edge;
		}
		const geometry = new THREE.BufferGeometry();
		geometry.setAttribute("position", new THREE.BufferAttribute(positions, 3));
		geometry.setIndex(new THREE.BufferAttribute(indices, 1));
		const lines = new THREE.LineSegments(
			geometry,
			new THREE.LineBasicMaterial({ color: 0xffffff, depthWrite: false })
		);
		lines.name = "EntityHitboxes";
		lines.userData.isHelper = true;
		lines.raycast = () => {};
		return lines;
	}
}
