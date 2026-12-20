import metadata from "./minecraftMetadata.json";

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

type BlockEntry = readonly [name: string, sprite: string | null];
type ItemEntry = readonly [name: string, sprite: string | null, stackSize: number];

const blocks = metadata.blocks as unknown as Record<string, BlockEntry>;
const items = metadata.items as unknown as Record<string, ItemEntry>;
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
	const item = lookup(items, minecraftKey(inventoryId(id)));
	return { ...appearance, iconUrl: display(id, item).iconUrl };
}

function inventoryId(blockId: string): string {
	const key = minecraftKey(blockId);
	if (key.includes(":")) return blockId;
	const item =
		itemAliases.get(key) ?? key.replace(/_wall_(hanging_sign|sign|banner|head|skull)$/, "_$1");
	return lookup(items, item) ? `minecraft:${item}` : blockId;
}

function formatPacking(count: number, stackSize: number | null): string {
	if (stackSize === null) return "";
	const shulkers = Math.floor(count / (27 * stackSize));
	const remainder = count % (27 * stackSize);
	const stacks = Math.floor(remainder / stackSize);
	const singles = remainder % stackSize;
	if (!shulkers && (stackSize === 1 || !stacks)) return "";
	return [
		shulkers ? `${shulkers} sh` : "",
		stacks ? `${stacks} st` : "",
		singles ? String(singles) : "",
	]
		.filter(Boolean)
		.join(" + ");
}

export function countMaterialItems(
	blockCounts: readonly { id: string; count: number }[]
): MaterialItemCount[] {
	const counts = new Map<string, number>();
	for (const { id, count } of blockCounts) {
		const item = inventoryId(id);
		counts.set(item, (counts.get(item) ?? 0) + count);
	}
	return [...counts]
		.map(([id, count]) => {
			const item = lookup(items, minecraftKey(id));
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
