import * as THREE from "three";
import { hasEntityModel } from "../cubane/EntityRenderer";

export interface EntityRecord {
	id: string;
	position: number[];
	nbt?: string | Record<string, unknown>;
}

// Nucleation serializes each NBT value as a single-key tagged union.
export function decodeEntityNbt(raw: EntityRecord["nbt"]) {
	function decode(value: unknown, depth: number): unknown {
		if (depth > 64) throw new Error("Entity NBT too deeply nested");
		if (Array.isArray(value)) return value.map((v) => decode(v, depth + 1));
		if (!value || typeof value !== "object") return value;
		const entries = Object.entries(value);
		if (
			entries.length === 1 &&
			/^(Byte|Short|Int|Long|Float|Double|String|List|Compound|ByteArray|IntArray|LongArray)$/.test(
				entries[0][0]
			)
		)
			return decode(entries[0][1], depth + 1);
		return Object.fromEntries(entries.map(([k, v]) => [k, decode(v, depth + 1)]));
	}
	return decode(typeof raw === "string" ? JSON.parse(raw) : (raw ?? {}), 0) as Record<string, any>;
}

export function vanillaId(id: unknown) {
	return typeof id === "string" && /^(minecraft:)?[a-z0-9_]+$/.test(id)
		? id.replace(/^minecraft:/, "")
		: "";
}

const aliases: Record<string, string> = {
	ender_dragon: "dragon",
	leash_knot: "lead_knot",
	bamboo_raft: "raft",
	bamboo_chest_raft: "chest_raft",
	tropical_fish: "tropical_fish_a",
	happy_ghast: "ghast",
	parched: "skeleton",
	camel_husk: "camel",
	frostbite: "zombie",
	sulfur_cube: "slime",
};
export function modelName(id: string, data: Record<string, any>) {
	let name = Object.prototype.hasOwnProperty.call(aliases, id) ? aliases[id] : id;
	if (id === "pufferfish")
		name =
			["puffer_fish_small", "puffer_fish_medium", "puffer_fish_big"][data.PuffState ?? 0] ??
			"puffer_fish_small";
	if (id === "tropical_fish" && (data.Variant & 255) === 1) name = "tropical_fish_b";
	if (id === "armor_stand" && data.Small) name = "armor_stand_small";
	const variant = vanillaId(data.variant ?? data.Type);
	if (variant && hasEntityModel(variant + "_" + name)) name = variant + "_" + name;
	if (id === "salmon" && ["small", "large"].includes(variant)) name += "_" + variant;
	if ((data.IsBaby || data.Age < 0 || data.is_baby) && hasEntityModel(name + "_baby"))
		name += "_baby";
	return name;
}

export function vector(value: unknown, length: number): value is number[] {
	return Array.isArray(value) && value.length === length && value.every(Number.isFinite);
}

export function applyDisplayTransform(root: THREE.Object3D, t: any) {
	if (vector(t, 16)) {
		// NBT stores the full matrix in row-major order. Keep shear and both rotations.
		root.matrix.fromArray(t).transpose();
		root.matrixAutoUpdate = false;
	} else if (t) {
		if (vector(t.translation, 3)) root.position.fromArray(t.translation);
		if (vector(t.scale, 3)) root.scale.fromArray(t.scale);
		const rotation = (value: any) => {
			const q = new THREE.Quaternion();
			if (vector(value, 4)) q.fromArray(value).normalize();
			else if (vector(value?.axis, 3) && Number.isFinite(value.angle))
				q.setFromAxisAngle(new THREE.Vector3().fromArray(value.axis).normalize(), value.angle);
			return q;
		};
		root.quaternion.copy(rotation(t.left_rotation));
		root.updateMatrix();
		root.matrix.multiply(
			new THREE.Matrix4().makeRotationFromQuaternion(rotation(t.right_rotation))
		);
		root.matrixAutoUpdate = false;
	}
}
