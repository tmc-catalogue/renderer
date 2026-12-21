import { isAirBlock, type BlockPosition } from "../meshing/BlockStates";
import type { SchematicBlocks } from "../meshing/SchematicBlocks";
import { matchesBlockState, parseBlockState, type BlockStateParts } from "./BlockReplace";
import { countMaterialList, isKnownBlock, type MaterialList } from "./MaterialItems";
import { materialCompanion } from "./MaterialRules";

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

export function countSchematicMaterials(source: SchematicBlocks) {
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
			const source = pendingSource;
			if (!source) return (materials = countMaterialList(states));

			const fragments = new Map<string, number>();
			const contents = new Map<string, number>();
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
				[...fragments].map(([id, count]) => ({
					id,
					count,
					message: "Incomplete placement (matching half missing)",
				}))
			);
			positions.length = 0;
			pendingSource = undefined;
			return materials;
		},
	};
}
