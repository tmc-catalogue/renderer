import type { BlockPosition } from "../meshing/BlockStates";

type Properties = Readonly<Record<string, string>>;
type AddItem = (id: string, quantity?: number) => void;
type AddNote = (message: string) => void;

const generated = new Set([
	"air",
	"cave_air",
	"void_air",
	"piston_head",
	"moving_piston",
	"fire",
	"soul_fire",
	"nether_portal",
	"end_portal",
	"end_gateway",
]);

const unavailable = new Set([
	"barrier",
	"bedrock",
	"budding_amethyst",
	"chain_command_block",
	"command_block",
	"end_portal_frame",
	"jigsaw",
	"light",
	"petrified_oak_slab",
	"player_head",
	"reinforced_deepslate",
	"repeating_command_block",
	"spawner",
	"structure_block",
	"structure_void",
	"suspicious_gravel",
	"suspicious_sand",
	"test_block",
	"test_instance_block",
	"trial_spawner",
	"vault",
]);

const substitutes = new Map([
	["bamboo_sapling", "bamboo"],
	["beetroots", "beetroot_seeds"],
	["carrots", "carrot"],
	["cocoa", "cocoa_beans"],
	["potatoes", "potato"],
	["melon_stem", "melon_seeds"],
	["attached_melon_stem", "melon_seeds"],
	["pumpkin_stem", "pumpkin_seeds"],
	["attached_pumpkin_stem", "pumpkin_seeds"],
	["sweet_berry_bush", "sweet_berries"],
	["torchflower_crop", "torchflower_seeds"],
	["wheat", "wheat_seeds"],
	["cave_vines", "glow_berries"],
	["cave_vines_plant", "glow_berries"],
	["kelp_plant", "kelp"],
	["twisting_vines_plant", "twisting_vines"],
	["weeping_vines_plant", "weeping_vines"],
	["copper_wall_torch", "copper_torch"],
	["powder_snow", "powder_snow_bucket"],
]);

const tallPlants = new Set([
	"large_fern",
	"lilac",
	"peony",
	"pitcher_crop",
	"pitcher_plant",
	"rose_bush",
	"small_dripleaf",
	"sunflower",
	"tall_grass",
	"tall_seagrass",
]);

const quantityProperties = new Map<string, readonly [string, number]>([
	["snow", ["layers", 8]],
	["sea_pickle", ["pickles", 4]],
	["turtle_egg", ["eggs", 4]],
	["pink_petals", ["flower_amount", 4]],
	["wildflowers", ["flower_amount", 4]],
	["leaf_litter", ["segment_amount", 4]],
]);

const multiface = new Set(["vine", "glow_lichen", "sculk_vein", "resin_clump"]);
const faces = ["north", "east", "south", "west", "up", "down"];
const bedDirections = new Map<string, BlockPosition>([
	["north", [0, 0, -1]],
	["east", [1, 0, 0]],
	["south", [0, 0, 1]],
	["west", [-1, 0, 0]],
]);

function quantity(value: string | undefined, maximum: number, fallback = 1): number {
	const amount = Number(value);
	return Number.isInteger(amount) && amount >= fallback && amount <= maximum ? amount : fallback;
}

/** Expected counterpart for a door, bed or two-block plant with an explicit part. */
export function materialCompanion(
	key: string,
	props: Properties
): { offset: BlockPosition; properties: Record<string, string> } | undefined {
	if (key.endsWith("_bed")) {
		if (props.part !== "head" && props.part !== "foot") return;
		const direction = bedDirections.get(props.facing ?? "north");
		if (!direction) return;
		const isHead = props.part === "head";
		const offset: BlockPosition = isHead ? [-direction[0], 0, -direction[2]] : direction;
		return {
			offset,
			properties: { part: isHead ? "foot" : "head", facing: props.facing ?? "north" },
		};
	}
	if (
		(key.endsWith("_door") || tallPlants.has(key)) &&
		(props.half === "upper" || props.half === "lower")
	) {
		const isUpper = props.half === "upper";
		if (!isUpper && key === "pitcher_crop" && Number(props.age ?? 0) < 3) return;
		const offset: BlockPosition = [0, isUpper ? -1 : 1, 0];
		const properties: Record<string, string> = { half: isUpper ? "lower" : "upper" };
		if (key.endsWith("_door")) {
			if (props.facing !== undefined) properties.facing = props.facing;
			if (props.hinge !== undefined) properties.hinge = props.hinge;
		}
		return { offset, properties };
	}
}

/** Returns true for a vanilla block with an explicit rule. Item IDs here are unnamespaced. */
export function collectVanillaMaterial(
	key: string,
	props: Properties,
	add: AddItem,
	note: AddNote
): boolean {
	if (generated.has(key)) return true;
	if (key === "frosted_ice") {
		note("Create with Frost Walker or another frosted-ice source");
		return true;
	}
	if (unavailable.has(key) || (key === "sculk_shrieker" && props.can_summon === "true")) {
		note("Requires world generation or Creative/commands to reproduce");
		return true;
	}
	if (key.startsWith("infested_")) {
		note("Create by letting a silverfish infest the matching block");
		return true;
	}
	if (props.waterlogged === "true") note("Waterlog after placement");

	if (key === "bubble_column") {
		add("water");
		return true;
	}
	if (key === "water" || key === "lava" || key === "flowing_water" || key === "flowing_lava") {
		if (props.level === "0" || (props.level === undefined && !key.startsWith("flowing_"))) {
			add(key.endsWith("water") ? "water" : "lava_bucket");
		}
		return true;
	}

	const fluid = /^(water|lava|powder_snow)_cauldron$/.exec(key)?.[1];
	if (fluid) {
		add("cauldron");
		const level = fluid === "lava" ? "" : ` (level ${quantity(props.level, 3)})`;
		note(`Fill with ${fluid.replace(/_/g, " ")}${level}`);
		return true;
	}
	if (key.startsWith("potted_")) {
		const plant = key.slice(7);
		add("flower_pot");
		add(plant === "azalea_bush" || plant === "flowering_azalea_bush" ? plant.slice(0, -5) : plant);
		return true;
	}
	if (key.endsWith("candle_cake")) {
		add("cake");
		add(key.slice(0, -5));
		return true;
	}
	if (key.endsWith("_coral_wall_fan")) {
		add(key.replace("_wall_fan", "_fan"));
		return true;
	}

	const substitute = substitutes.get(key);
	if (substitute) {
		add(substitute);
		if (props.berries === "true" && key.startsWith("cave_vines"))
			note("Grow berries on this segment");
		return true;
	}
	if (key === "farmland" || key === "dirt_path") {
		add("dirt");
		note(key === "farmland" ? "Till with a hoe" : "Flatten with a shovel");
		return true;
	}
	if (key === "chorus_plant" || key === "frogspawn") {
		note(
			key === "chorus_plant" ? "Grow from a chorus flower on end stone" : "Breed frogs near water"
		);
		return true;
	}
	if (key === "mangrove_propagule" && props.hanging === "true") {
		add("bone_meal", 1 + quantity(props.age, 4, 0));
		note("Grow a hanging propagule on mangrove leaves");
		return true;
	}
	if (key === "big_dripleaf_stem") {
		add("bone_meal");
		return true;
	}
	if (key.endsWith("_bed")) {
		if (props.part !== "head") add(key);
		return true;
	}
	if (key.endsWith("_door") || tallPlants.has(key)) {
		if (props.half === "upper") return true;
		if (key === "tall_seagrass") {
			add("seagrass");
			add("bone_meal");
		} else {
			add(key === "pitcher_crop" ? "pitcher_pod" : key);
		}
		return true;
	}
	if (key.endsWith("_slab")) {
		add(key, props.type === "double" ? 2 : 1);
		return true;
	}
	if (key === "candle" || key.endsWith("_candle")) {
		add(key, quantity(props.candles, 4));
		return true;
	}
	const amount = quantityProperties.get(key);
	if (amount) {
		add(key, quantity(props[amount[0]], amount[1]));
		return true;
	}
	if (multiface.has(key)) {
		add(key, faces.filter((face) => props[face] === "true").length || 1);
		return true;
	}
	if (key === "pale_moss_carpet" && props.bottom === "false") return true;
	if (key === "shelf_mushroom" && props.age === "1") add("bone_meal");
	if (key === "respawn_anchor") add("glowstone", quantity(props.charges, 4, 0));
	return false;
}
