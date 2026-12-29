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

// Standing [width, height] in blocks for mobs that can flip upside down.
// Java EntityType dimensions, cross-checked against PrismarineJS minecraft-data
// (data/pc/1.21.11/entities.json). Unknown heights still use the model for flipping.
const mobSizes: Record<string, [number, number] | null> = {
	allay: [0.35, 0.6],
	armadillo: [0.7, 0.65],
	axolotl: [0.75, 0.42],
	bat: [0.5, 0.9],
	bee: [0.7, 0.6],
	blaze: [0.6, 1.8],
	bogged: [0.6, 1.99],
	breeze: [0.6, 1.77],
	camel: [1.7, 2.375],
	camel_husk: [1.7, 2.375],
	cat: [0.6, 0.7],
	cave_spider: [0.7, 0.5],
	chicken: [0.4, 0.7],
	cod: [0.5, 0.3],
	copper_golem: [0.49, 0.98],
	cow: [0.9, 1.4],
	creaking: [0.9, 2.7],
	creeper: [0.6, 1.7],
	dolphin: [0.9, 0.6],
	donkey: [1.3964844, 1.5],
	drowned: [0.6, 1.95],
	elder_guardian: [1.9975, 1.9975],
	enderman: [0.6, 2.9],
	endermite: [0.4, 0.3],
	evoker: [0.6, 1.95],
	fox: [0.6, 0.7],
	frog: [0.5, 0.5],
	frostbite: null,
	ghast: [4, 4],
	giant: [3.6, 12],
	goat: [0.9, 1.3],
	guardian: [0.85, 0.85],
	happy_ghast: [4, 4],
	hoglin: [1.3964844, 1.4],
	horse: [1.3964844, 1.6],
	husk: [0.6, 1.95],
	illusioner: [0.6, 1.95],
	iron_golem: [1.4, 2.7],
	llama: [0.9, 1.87],
	magma_cube: [0.52, 0.52],
	mooshroom: [0.9, 1.4],
	mule: [1.3964844, 1.6],
	nautilus: null,
	ocelot: [0.6, 0.7],
	panda: [1.3, 1.25],
	parched: [0.6, 1.99],
	parrot: [0.5, 0.9],
	phantom: [0.9, 0.5],
	pig: [0.9, 0.9],
	piglin: [0.6, 1.95],
	piglin_brute: [0.6, 1.95],
	pillager: [0.6, 1.95],
	polar_bear: [1.4, 1.4],
	pufferfish: [0.7, 0.7],
	rabbit: [0.4, 0.5],
	ravager: [1.95, 2.2],
	salmon: [0.7, 0.4],
	sheep: [0.9, 1.3],
	shulker: [1, 1],
	silverfish: [0.4, 0.3],
	skeleton: [0.6, 1.99],
	skeleton_horse: [1.3964844, 1.6],
	slime: [0.52, 0.52],
	sniffer: [1.9, 1.75],
	snow_golem: [0.7, 1.9],
	spider: [1.4, 0.9],
	stray: [0.6, 1.99],
	strider: [0.9, 1.7],
	sulfur_cube: null,
	tadpole: [0.4, 0.3],
	trader_llama: [0.9, 1.87],
	tropical_fish: [0.5, 0.4],
	turtle: [1.2, 0.4],
	vex: [0.4, 0.8],
	villager: [0.6, 1.95],
	vindicator: [0.6, 1.95],
	wandering_trader: [0.6, 1.95],
	warden: [0.9, 2.9],
	witch: [0.6, 1.95],
	wither: [0.9, 3.5],
	wither_skeleton: [0.7, 2.4],
	wolf: [0.6, 0.85],
	zoglin: [1.3964844, 1.4],
	zombie: [0.6, 1.95],
	zombie_horse: [1.3964844, 1.6],
	zombie_nautilus: null,
	zombie_villager: [0.6, 1.95],
	zombified_piglin: [0.6, 1.95],
};

/** Whether vanilla draws this entity upside down: a living mob named Dinnerbone or Grumm. */
export function isUpsideDown(id: string, data: Record<string, any>) {
	if (!Object.prototype.hasOwnProperty.call(mobSizes, id)) return false;
	const name = customName(data);
	return name === "Dinnerbone" || name === "Grumm";
}

/**
 * Hitbox height in blocks, scaled for babies, slime size, phantom size, puffer state and
 * salmon size as the game does, or null when unknown (the caller measures the model).
 */
export function hitboxHeight(id: string, data: Record<string, any>): number | null {
	const size = mobSizes[id];
	return size ? size[1] * hitboxScale(id, data) : null;
}

export function hitboxScale(id: string, data: Record<string, any>): number {
	let scale = 1;
	if (id === "slime" || id === "magma_cube" || id === "sulfur_cube")
		scale = 1 + Math.max(0, Number(data.Size) || 0);
	else if (id === "phantom") scale = 1 + Math.max(0, Number(data.Size) || 0) * 0.15;
	else if (id === "pufferfish") scale = [0.5, 0.7, 1][data.PuffState ?? 0] ?? 0.5;
	else if (id === "salmon")
		scale =
			({ small: 0.5, large: 1.5 } as Record<string, number>)[
				vanillaId(data.type ?? data.variant ?? data.Type)
			] ?? 1;
	else if (data.IsBaby || data.Age < 0 || data.is_baby)
		scale = id === "turtle" ? 0.3 : id === "happy_ghast" ? 0.25 : 0.5;
	return scale;
}

export function mobSize(id: string) {
	return mobSizes[id];
}

const passengerHeights: Record<string, number> = {
	cat: 0.5125,
	chicken: 0.7,
	cow: 1.36875,
	donkey: 1.1125,
	drowned: 2.0125,
	elder_guardian: 2.350625,
	enderman: 2.80625,
	endermite: 0.2375,
	evoker: 2,
	ghast: 4.0625,
	fox: 0.6375,
	frog: 0.375,
	goat: 1.1125,
	guardian: 0.975,
	hoglin: 1.49375,
	horse: 1.44375,
	husk: 2.075,
	illusioner: 2,
	llama: 1.37,
	mooshroom: 1.36875,
	mule: 1.2125,
	ocelot: 0.6375,
	parrot: 0.4625,
	phantom: 0.3375,
	pig: 0.86875,
	piglin: 2.0125,
	piglin_brute: 2.0125,
	pillager: 2,
	ravager: 2.2625,
	sheep: 1.2375,
	silverfish: 0.2375,
	skeleton_horse: 1.31875,
	sniffer: 2.09375,
	spider: 0.765,
	trader_llama: 1.37,
	turtle: 0.55625,
	vex: 0.7375,
	vindicator: 2,
	warden: 3.15,
	witch: 2.2625,
	wolf: 0.81875,
	zoglin: 1.49375,
	zombie: 2.0125,
	zombie_horse: 1.31875,
	zombie_villager: 2.125,
	zombified_piglin: 2,
};

const passengerShifts: Record<string, number> = {
	chicken: -0.1,
	fox: -0.25,
	frog: -0.25,
	llama: -0.3,
	ravager: -0.0625,
	trader_llama: -0.3,
	turtle: -0.25,
	wolf: -0.0625,
};

const seatDepths: Record<string, number> = {
	bogged: 0.7,
	drowned: 0.7,
	evoker: 0.6,
	frostbite: 0.7,
	husk: 0.7,
	illusioner: 0.6,
	mannequin: 0.6,
	parched: 0.7,
	piglin: 0.7,
	piglin_brute: 0.7,
	pillager: 0.6,
	player: 0.6,
	skeleton: 0.7,
	stray: 0.7,
	vindicator: 0.6,
	wither_skeleton: 0.875,
	zombie: 0.7,
	zombie_villager: 0.7,
	zombified_piglin: 0.7,
};

const isBoat = (id: string) => /(^|_)(boat|raft)$/.test(id);

export function sitsWhenRiding(id: string) {
	return Object.prototype.hasOwnProperty.call(seatDepths, id);
}

export function passengerOffset(
	vehicle: string,
	vehicleData: Record<string, any>,
	rider: string,
	riderData: Record<string, any>,
	index: number,
	count: number
): { y: number; z: number } | null {
	const depth = (seatDepths[rider] ?? 0) * hitboxScale(rider, riderData);
	if (isBoat(vehicle)) {
		const z = count > 1 ? (index === 0 ? 0.2 : -0.6) : vehicle.includes("chest_") ? 0.15 : 0;
		return { y: (vehicle.endsWith("raft") ? 0.5 : 0.1875) - depth, z };
	}
	if (/(^|_)minecart$/.test(vehicle)) return { y: 0.1875 - depth, z: 0 };
	const height = passengerHeights[vehicle] ?? mobSizes[vehicle]?.[1];
	if (height === undefined) return null;
	const scale = hitboxScale(vehicle, vehicleData);
	return { y: height * scale - depth, z: (passengerShifts[vehicle] ?? 0) * scale };
}
