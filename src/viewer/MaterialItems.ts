import metadata from "./minecraftMetadata.json";
import { collectVanillaMaterial } from "./MaterialRules";

export interface MinecraftDisplay {
	name: string;
	/** URL of a rendered vanilla sprite, when available. */
	iconUrl: string | null;
}

export interface MaterialItemCount extends MinecraftDisplay {
	id: string;
	count: number;
	/** Maximum items per stack, when known. */
	stackSize: number | null;
	/** Compact inventory breakdown, e.g. "1 sh + 20 st + 41". */
	packing: string;
}

/** A setup requirement associated with blocks or entities in the schematic. */
export interface MaterialNote extends MinecraftDisplay {
	id: string;
	count: number;
	message: string;
}

export interface MaterialList {
	items: MaterialItemCount[];
	notes: MaterialNote[];
}

interface MaterialBlockCount {
	id: string;
	count: number;
	properties?: Readonly<Record<string, string>>;
}

type BlockEntry = readonly [name: string, sprite: string | null];
type ItemEntry = readonly [name: string, sprite: string | null, stackSize: number];

const blocks = metadata.blocks as unknown as Record<string, BlockEntry>;
const itemsByKey = metadata.items as unknown as Record<string, ItemEntry>;
const sprites = (metadata as { version: string; sprites?: Record<string, string> }).sprites;
const spriteRoot = "https://minecraft-data.commandleo.xyz/emojis/";
const itemAliases = new Map([
	["redstone_wire", "redstone"],
	["wall_torch", "torch"],
	["redstone_wall_torch", "redstone_torch"],
	["soul_wall_torch", "soul_torch"],
	["tripwire", "string"],
]);

function minecraftKey(id: string): string {
	return id.replace(/^minecraft:/, "");
}

function lookup<T>(entries: Record<string, T>, key: string): T | undefined {
	return Object.prototype.hasOwnProperty.call(entries, key) ? entries[key] : undefined;
}

function display(id: string, row?: BlockEntry | ItemEntry): MinecraftDisplay {
	const key = minecraftKey(id);
	const sprite = row?.[1];
	const png = sprite && sprites && lookup(sprites, sprite);
	return {
		name: row?.[0] ?? key.replace(/_/g, " ").replace(/\b\w/g, (letter) => letter.toUpperCase()),
		iconUrl: png
			? `data:image/png;base64,${png}`
			: sprite
				? `${spriteRoot}${encodeURIComponent(sprite)}.png`
				: null,
	};
}

export function getBlockDisplay(id: string): MinecraftDisplay {
	const block = lookup(blocks, minecraftKey(id));
	const appearance = display(id, block);
	if (appearance.iconUrl) return appearance;
	const item = lookup(itemsByKey, minecraftKey(inventoryId(id)));
	return { ...appearance, iconUrl: display(id, item).iconUrl };
}

function inventoryId(blockId: string): string {
	const key = minecraftKey(blockId);
	if (key.includes(":")) return blockId;
	const item =
		itemAliases.get(key) ?? key.replace(/_wall_(hanging_sign|sign|banner|head|skull)$/, "_$1");
	return lookup(itemsByKey, item) ? `minecraft:${item}` : blockId;
}

function formatPacking(count: number, stackSize: number | null): string {
	if (stackSize === null) return "";
	const shulkers = Math.floor(count / (27 * stackSize));
	const remainder = count % (27 * stackSize);
	if (stackSize === 1) return shulkers ? `${shulkers} sh${remainder ? ` + ${remainder}` : ""}` : "";
	const stacks = Math.floor(remainder / stackSize);
	const singles = remainder % stackSize;
	if (!shulkers && !stacks) return "";
	return [
		shulkers ? `${shulkers} sh` : "",
		stacks ? `${stacks} st` : "",
		singles ? String(singles) : "",
	]
		.filter(Boolean)
		.join(" + ");
}

export function countMaterialItems(
	blockCounts: readonly MaterialBlockCount[]
): MaterialItemCount[] {
	return countMaterialList(blockCounts).items;
}

export function countMaterialList(
	blockCounts: readonly MaterialBlockCount[],
	extraItems: ReadonlyMap<string, number> = new Map(),
	extraNotes: readonly Pick<MaterialNote, "id" | "count" | "message">[] = []
): MaterialList {
	const counts = new Map(extraItems);
	const notes = new Map<string, MaterialNote>();
	const add = (id: string, count: number) => {
		if (count > 0) counts.set(id, (counts.get(id) ?? 0) + count);
	};
	const note = (id: string, count: number, message: string) => {
		const key = JSON.stringify([id, message]);
		const row = notes.get(key);
		if (row) row.count += count;
		else notes.set(key, { id, count, message, ...getBlockDisplay(id) });
	};
	for (const { id, count, properties = {} } of blockCounts) {
		if (count <= 0) continue;
		const key = minecraftKey(id);
		const handled =
			!key.includes(":") &&
			(lookup(blocks, key) || /^(?:air|cave_air|void_air|flowing_water|flowing_lava)$/.test(key)) &&
			collectVanillaMaterial(
				key,
				properties,
				(item, quantity = 1) => add(`minecraft:${item}`, count * quantity),
				(message) => note(`minecraft:${key}`, count, message)
			);
		if (!handled) add(inventoryId(id), count);
	}
	for (const { id, count, message } of extraNotes) note(id, count, message);
	const items = [...counts]
		.map(([id, count]) => {
			const item = lookup(itemsByKey, minecraftKey(id));
			const stackSize = item?.[2] ?? null;
			return {
				id,
				count,
				...(item ? display(id, item) : getBlockDisplay(id)),
				stackSize,
				packing: formatPacking(count, stackSize),
			};
		})
		.sort((a, b) => b.count - a.count || a.id.localeCompare(b.id));
	return {
		items,
		notes: [...notes.values()].sort(
			(a, b) => a.id.localeCompare(b.id) || a.message.localeCompare(b.message)
		),
	};
}

let blockList: { id: string; name: string }[] | undefined;

/** Every block id the bundled Minecraft metadata knows (air variants left out), by display name. */
export function listBlocks(): readonly { id: string; name: string }[] {
	return (blockList ??= Object.entries(blocks)
		.filter(([key]) => !/^(cave_|void_)?air$/.test(key))
		.map(([key, [name]]) => ({ id: `minecraft:${key}`, name }))
		.sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id)));
}

/** True when the bundled metadata lists the block id. */
export function isKnownBlock(id: string): boolean {
	return id.startsWith("minecraft:") && lookup(blocks, minecraftKey(id)) !== undefined;
}

export function isKnownItem(id: string): boolean {
	return id.startsWith("minecraft:") && lookup(itemsByKey, minecraftKey(id)) !== undefined;
}
