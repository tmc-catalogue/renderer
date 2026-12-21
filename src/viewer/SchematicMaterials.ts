import { isAirBlock, type BlockPosition } from "../meshing/BlockStates";
import type { SchematicBlocks } from "../meshing/SchematicBlocks";
import { matchesBlockState, parseBlockState, type BlockStateParts } from "./BlockReplace";
import { countMaterialList, isKnownBlock, isKnownItem, type MaterialList } from "./MaterialItems";
import { materialCompanion } from "./MaterialRules";
import { decodeEntityNbt, vanillaId, type EntityRecord } from "../meshing/EntityData";

function entityItem(id: string, type: unknown) {
	let candidate = id;
	if (id === "minecraft:boat" || id === "minecraft:chest_boat") {
		const wood = vanillaId(type);
		if (!wood) return;
		const chest = id === "minecraft:chest_boat" ? "chest_" : "";
		candidate = `minecraft:${wood}_${chest}${wood === "bamboo" ? "raft" : "boat"}`;
	}
	if (!isKnownItem(candidate)) return;
	if (
		/^minecraft:(item_frame|glow_item_frame|armor_stand|painting|end_crystal|(?:[a-z_]+_)?minecart|[a-z_]+_(?:boat|raft))$/.test(
			candidate
		)
	)
		return candidate;
}

// Directly placeable entities consume their inventory item. Mobs and other saved
// entities are setup requirements, even when the active pack has no model for them.
function addEntityMaterials(records: EntityRecord[], items: Map<string, number>) {
	const requirements = new Map<string, number>();
	const count = (name: unknown, data: Record<string, unknown>, depth: number) => {
		if (typeof name !== "string" || !name) return;
		const id = name.includes(":") ? name : `minecraft:${name}`;
		const item = entityItem(id, data?.Type);
		const counts = item ? items : requirements;
		const key = item ?? id;
		counts.set(key, (counts.get(key) ?? 0) + 1);
		if (depth < 16 && Array.isArray(data?.Passengers))
			for (const rider of data.Passengers) count(rider?.id, rider, depth + 1);
	};
	for (const record of records) {
		let data = {};
		try {
			data = decodeEntityNbt(record.nbt);
		} catch {
			// The saved id still counts if optional NBT is malformed.
		}
		count(record.id, data, 0);
	}
	return [...requirements].map(([id, count]) => ({ id, count, message: "Entity required" }));
}

const isBookshelf = (id: string) =>
	id === "minecraft:chiseled_bookshelf" || id === "chiseled_bookshelf";

function readState(
	source: SchematicBlocks,
	x: number,
	y: number,
	z: number
): BlockStateParts | undefined {
	const state = source.readState(x, y, z);
	if (!state) return;
	try {
		const adjacent = parseBlockState(state);
		return {
			id: adjacent.id,
			properties: {
				facing: "north",
				half: "lower",
				hinge: "left",
				part: "foot",
				...adjacent.properties,
			},
		};
	} catch {
		// Imported custom states may be outside the vanilla block-state syntax.
		return undefined;
	}
}

export function countSchematicMaterials(
	source: SchematicBlocks,
	readEntities: () => EntityRecord[]
) {
	const palette = source.palette.map((entry) => {
		const id = entry.name ?? entry.Name ?? "";
		const properties = entry.properties ?? entry.Properties ?? {};
		const vanillaId = id.includes(":") ? id : `minecraft:${id}`;
		const companion = isKnownBlock(vanillaId)
			? materialCompanion(vanillaId.slice(10), properties)
			: undefined;
		return { id, properties, vanillaId, companion, bookshelf: isBookshelf(vanillaId) };
	});
	const perIndex = new Uint32Array(palette.length);
	// Save only positions that need neighbor or NBT checks. Raw block counts need neither.
	const positions: number[] = [];
	source.forEachBlock((x, y, z, index) => {
		perIndex[index]++;
		const block = palette[index];
		if (block?.companion || block?.bookshelf) positions.push(x, y, z, index);
	});

	const counts = new Map<string, number>();
	const states: { id: string; count: number; properties: Readonly<Record<string, string>> }[] = [];
	for (const [index, { id, properties }] of palette.entries()) {
		const count = perIndex[index];
		if (!count || !id || isAirBlock(id)) continue;
		counts.set(id, (counts.get(id) ?? 0) + count);
		states.push({ id, count, properties });
	}
	const blocks = [...counts]
		.map(([id, count]) => ({ id, count }))
		.sort((a, b) => b.count - a.count || a.id.localeCompare(b.id));

	let materials: MaterialList | undefined;
	let pendingSource: SchematicBlocks | undefined = positions.length ? source : undefined;
	return {
		blocks,
		getMaterialList(): MaterialList {
			if (materials) return materials;
			const contents = new Map<string, number>();
			const entities = addEntityMaterials(readEntities(), contents);
			const source = pendingSource;
			if (!source) return (materials = countMaterialList(states, contents, entities));

			const fragments = new Map<string, number>();
			let ownerReader: ReturnType<SchematicBlocks["createBlockEntityReader"]> | undefined;
			const readOwner = (position: BlockPosition) =>
				(ownerReader ??= source.createBlockEntityReader())(position);

			for (let i = 0; i < positions.length; i += 4) {
				const x = positions[i],
					y = positions[i + 1],
					z = positions[i + 2];
				const block = palette[positions[i + 3]];
				if (block.companion) {
					const {
						offset: [dx, dy, dz],
						properties,
					} = block.companion;
					const adjacent = readState(source, x + dx, y + dy, z + dz);
					if (!adjacent || !matchesBlockState({ id: block.vanillaId, properties }, adjacent)) {
						fragments.set(block.vanillaId, (fragments.get(block.vanillaId) ?? 0) + 1);
					}
				} else {
					const entity = source.readBlockEntity(x, y, z, isBookshelf, readOwner);
					const items: unknown = entity && isBookshelf(entity.id) ? entity.nbt?.Items : undefined;
					if (!Array.isArray(items)) continue;
					for (const item of items) {
						if (!item || typeof item.id !== "string" || !item.id) continue;
						const amount: unknown = item.count ?? item.Count ?? 1;
						if (typeof amount !== "number" || !Number.isSafeInteger(amount) || amount < 1) continue;
						const id = item.id.includes(":") ? item.id : `minecraft:${item.id}`;
						contents.set(id, (contents.get(id) ?? 0) + amount);
					}
				}
			}
			materials = countMaterialList(
				states,
				contents,
				entities.concat(
					[...fragments].map(([id, count]) => ({
						id,
						count,
						message: "Incomplete placement (matching half missing)",
					}))
				)
			);
			positions.length = 0;
			pendingSource = undefined;
			return materials;
		},
	};
}
