// Generate a real Litematica file so the demo exercises the viewer's usual import path.
import { readFileSync, writeFileSync } from "node:fs";
import init, { SchematicWrapper } from "nucleation";
await init();
const metadata = JSON.parse(
	readFileSync(new URL("../src/viewer/minecraftMetadata.json", import.meta.url))
);
const mobs = Object.keys(metadata.items)
	.filter((k) => k.endsWith("_spawn_egg"))
	.map((k) => k.slice(0, -10));
const boats = [
	"oak",
	"spruce",
	"birch",
	"jungle",
	"acacia",
	"cherry",
	"dark_oak",
	"mangrove",
	"pale_oak",
].flatMap((k) => [k + "_boat", k + "_chest_boat"]);
const sections = {
	Mobs: mobs,
	Vehicles: [
		...boats,
		"bamboo_raft",
		"bamboo_chest_raft",
		"minecart",
		"chest_minecart",
		"hopper_minecart",
		"furnace_minecart",
		"tnt_minecart",
		"command_block_minecart",
		"spawner_minecart",
	],
	Displays: [
		"armor_stand",
		"item_frame",
		"glow_item_frame",
		"painting",
		"item",
		"block_display",
		"item_display",
		"text_display",
	],
	Projectiles: [
		"arrow",
		"spectral_arrow",
		"trident",
		"snowball",
		"egg",
		"ender_pearl",
		"eye_of_ender",
		"experience_bottle",
		"splash_potion",
		"lingering_potion",
		"fireball",
		"small_fireball",
		"dragon_fireball",
		"firework_rocket",
		"wither_skull",
		"wind_charge",
		"breeze_wind_charge",
		"shulker_bullet",
		"llama_spit",
	],
	Other: [
		"falling_block",
		"tnt",
		"experience_orb",
		"end_crystal",
		"evoker_fangs",
		"leash_knot",
		"fishing_bobber",
		"lightning_bolt",
		"player",
		"giant",
		"illusioner",
	],
};
const nbt = {
	armor_stand:
		'ShowArms:1b,Pose:{LeftArm:[-55f,0f,-30f]},equipment:{head:{id:"minecraft:diamond_helmet"},chest:{id:"minecraft:diamond_chestplate"},mainhand:{id:"minecraft:diamond_sword"}}',
	item_frame: 'Facing:3b,Item:{id:"minecraft:oak_log"}',
	glow_item_frame: 'Facing:3b,Item:{id:"minecraft:shulker_shell"}',
	item: 'Item:{id:"minecraft:golden_apple"}',
	item_display: 'item:{id:"minecraft:diamond"}',
	painting: 'variant:"minecraft:kebab",Facing:3b',
	text_display: 'text:"Hello, world!"',
	block_display: 'block_state:{Name:"minecraft:grass_block"}',
	falling_block: 'BlockState:{Name:"minecraft:sand"}',
	villager: 'VillagerData:{profession:"minecraft:farmer",type:"minecraft:plains"}',
	sheep: "Color:3b",
	pufferfish: "PuffState:2",
	slime: "Size:2",
	magma_cube: "Size:2",
};
const entries = Object.entries(sections).flatMap(([section, ids]) =>
	ids.map((id) => ({ section, id, extra: nbt[id] }))
);
entries.push(
	...[
		["minecart", "Villager in minecart", 'Passengers:[{id:"minecraft:villager"}]'],
		["pig", "Baby pig", "Age:-5000"],
		["creeper", "Charged creeper", "powered:1b"],
		[
			"zombie",
			"Armored zombie",
			'equipment:{head:{id:"minecraft:golden_helmet"},mainhand:{id:"minecraft:iron_sword"}}',
		],
		[
			"armor_stand",
			"Posed stand",
			"ShowArms:1b,Pose:{RightArm:[-60f,0f,40f],LeftArm:[-50f,0f,-35f]}",
		],
	].map(([id, label, extra]) => ({ section: "Variants", id, label, extra }))
);
const s = new SchematicWrapper();
const columns = 13;
const rows = Math.ceil(entries.length / columns);
for (let x = 0; x < columns * 6; x++)
	for (let z = 0; z < rows * 6; z++)
		s.set_block_from_string(
			x,
			0,
			z,
			"minecraft:" +
				((Math.floor(x / 6) + Math.floor(z / 6)) % 2 ? "smooth_stone" : "light_gray_concrete")
		);
for (const [i, e] of entries.entries()) {
	const x = 3 + 6 * (i % columns),
		z = 3 + 6 * Math.floor(i / columns);
	const y = [
		"item_frame",
		"glow_item_frame",
		"painting",
		"item_display",
		"experience_orb",
		"fishing_bobber",
	].includes(e.id)
		? 2
		: 1;
	s.addEntityFromSnbt(
		`{id:"minecraft:${e.id}",Pos:[${x}.5d,${y}.0d,${z}.5d]${e.extra ? "," + e.extra : ""}}`
	);
	e.x = x;
	e.z = z;
}
writeFileSync(
	new URL("../test/public/schematics/entity-gallery.litematic", import.meta.url),
	s.to_litematic()
);
writeFileSync(
	new URL("../test/pages/scripts/entity-gallery.json", import.meta.url),
	JSON.stringify(
		entries.map(({ id, label, section, x, z }) => ({ id, label, section, x, z })),
		null,
		2
	) + "\n"
);
console.log(s.entity_count(), "entities");
s.free();
