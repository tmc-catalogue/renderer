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

/**
 * Plain text of a text component as `Component.getString()` gives it: a plain string,
 * a JSON or NBT compound with `text`/`translate` and `extra`, or a list of either.
 * NBT lists must hold one tag type, so mixed lists wrap entries as `{"": value}`.
 */
export function componentText(value: unknown, depth = 0): string {
	if (depth > 32 || value == null) return "";
	if (Array.isArray(value)) return value.map((v) => componentText(v, depth + 1)).join("");
	if (typeof value === "object") {
		const c = value as Record<string, unknown>;
		const own = c.text ?? c[""] ?? c.translate;
		return (
			(typeof own === "object" ? componentText(own, depth + 1) : String(own ?? "")) +
			componentText(c.extra, depth + 1)
		);
	}
	return String(value);
}

/**
 * The entity's custom name as plain text with `§` formatting codes stripped, or "".
 * Handles every stored form: a plain string (before 1.13), a JSON text component
 * string (1.13 to 1.21.4) and an NBT text component (1.21.5 and later).
 */
export function customName(data: Record<string, any>): string {
	let name: unknown = data.CustomName;
	if (typeof name === "string" && /^\s*[{["]/.test(name)) {
		try {
			name = JSON.parse(name);
		} catch {
			/* A plain name that happens to start with a bracket or quote */
		}
	}
	return componentText(name).replace(/\u00a7[0-9a-fk-or]/gi, "");
}

// Hitbox heights (EntityType sizes) of living entities whose renderer flips them.
// null: flips, but use the model's own height. Squid, glow squid, armor stand and
// ender dragon override the rotation without the name check, so they never flip.
const flipHeights: Record<string, number | null> = {
	allay: 0.6,
	armadillo: 0.65,
	axolotl: 0.42,
	bat: 0.9,
	bee: 0.6,
	blaze: 1.8,
	bogged: 1.99,
	breeze: 1.77,
	camel: 2.375,
	camel_husk: 2.375,
	cat: 0.7,
	cave_spider: 0.5,
	chicken: 0.7,
	cod: 0.3,
	copper_golem: 0.98,
	cow: 1.4,
	creaking: 2.7,
	creeper: 1.7,
	dolphin: 0.6,
	donkey: 1.5,
	drowned: 1.95,
	elder_guardian: 1.9975,
	enderman: 2.9,
	endermite: 0.3,
	evoker: 1.95,
	fox: 0.7,
	frog: 0.5,
	frostbite: null,
	ghast: 4,
	giant: 12,
	goat: 1.3,
	guardian: 0.85,
	happy_ghast: 4,
	hoglin: 1.4,
	horse: 1.6,
	husk: 1.95,
	illusioner: 1.95,
	iron_golem: 2.7,
	llama: 1.87,
	magma_cube: 0.52,
	mooshroom: 1.4,
	mule: 1.6,
	nautilus: null,
	ocelot: 0.7,
	panda: 1.25,
	parched: 1.99,
	parrot: 0.9,
	phantom: 0.5,
	pig: 0.9,
	piglin: 1.95,
	piglin_brute: 1.95,
	pillager: 1.95,
	polar_bear: 1.4,
	pufferfish: 0.7,
	rabbit: 0.5,
	ravager: 2.2,
	salmon: 0.4,
	sheep: 1.3,
	shulker: 1,
	silverfish: 0.3,
	skeleton: 1.99,
	skeleton_horse: 1.6,
	slime: 0.52,
	sniffer: 1.75,
	snow_golem: 1.9,
	spider: 0.9,
	stray: 1.99,
	strider: 1.7,
	sulfur_cube: null,
	tadpole: 0.3,
	trader_llama: 1.87,
	tropical_fish: 0.4,
	turtle: 0.4,
	vex: 0.8,
	villager: 1.95,
	vindicator: 1.95,
	wandering_trader: 1.95,
	warden: 2.9,
	witch: 1.95,
	wither: 3.5,
	wither_skeleton: 2.4,
	wolf: 0.85,
	zoglin: 1.4,
	zombie: 1.95,
	zombie_horse: 1.6,
	zombie_nautilus: null,
	zombie_villager: 1.95,
	zombified_piglin: 1.95,
};

/** Whether vanilla draws this entity upside down: a living mob named Dinnerbone or Grumm. */
export function isUpsideDown(id: string, data: Record<string, any>) {
	if (!Object.prototype.hasOwnProperty.call(flipHeights, id)) return false;
	const name = customName(data);
	return name === "Dinnerbone" || name === "Grumm";
}

/**
 * Hitbox height in blocks, scaled for babies, slime size, phantom size, puffer state and
 * salmon size as the game does, or null when unknown (the caller measures the model).
 */
export function hitboxHeight(id: string, data: Record<string, any>): number | null {
	const base = flipHeights[id];
	if (base == null) return null;
	let scale = 1;
	if (id === "slime" || id === "magma_cube") scale = 1 + Math.max(0, Number(data.Size) || 0);
	else if (id === "phantom") scale = 1 + Math.max(0, Number(data.Size) || 0) * 0.15;
	else if (id === "pufferfish") scale = [0.5, 0.7, 1][data.PuffState ?? 0] ?? 0.5;
	else if (id === "salmon")
		scale =
			({ small: 0.5, large: 1.5 } as Record<string, number>)[
				vanillaId(data.type ?? data.variant ?? data.Type)
			] ?? 1;
	else if (data.IsBaby || data.Age < 0 || data.is_baby)
		scale = id === "turtle" ? 0.3 : id === "happy_ghast" ? 0.25 : 0.5;
	return base * scale;
}
