import type { SchematicWrapper } from "../nucleationExports";
import { NucleationSnapshot, type BlockState } from "./NucleationSnapshot";
import {
	containsCell,
	isAirBlock,
	paletteState,
	type BlockBounds,
	type BlockPosition,
} from "./BlockStates";
import {
	nativeLoadRevision,
	nativeRegionBounds,
	nativeRegionGeometryRevision,
} from "./RegionOrder";
import { canMeshDenseVolume, SchematicBlocks } from "./SchematicBlocks";

const AIR: BlockState = { name: "minecraft:air", properties: {} };
const editTiles = new WeakMap<
	SchematicWrapper,
	{ revision: number; tiles: ReadonlyMap<string, string> }
>();
const snapshotRegionBounds = new WeakMap<
	SchematicWrapper,
	{
		revision: number;
		schematicRevision: number;
		volume: number;
		bounds: ReadonlyMap<string, BlockBounds>;
	}
>();
type Region = NucleationSnapshot["regions"][number];
type BlockEntity = Region["blockEntities"] extends Map<string, infer Entry> ? Entry : never;
type Placement = {
	position: BlockPosition;
	state: BlockState;
	entity?: BlockEntity;
	replaceEntity?: boolean;
};

const shift = ([x, y, z]: BlockPosition, [dx, dy, dz]: BlockPosition): BlockPosition => [
	x + dx,
	y + dy,
	z + dz,
];

class RegionalWriter {
	private readonly tiles = new Map<string, Map<string, Placement>>();
	private readonly names: Set<string>;

	constructor(private readonly snapshot: NucleationSnapshot) {
		this.names = new Set(snapshot.regions.map(({ name }) => name));
	}

	set(placement: Placement, cover = this.snapshot.covering(placement.position)): void {
		const { position, state, entity, replaceEntity } = placement;
		const key = position.join(",");
		const owner = cover.find((region) => !isAirBlock(region.get(position).name)) ?? cover[0];
		if (isAirBlock(state.name)) {
			for (const region of cover) {
				if (region === owner) region.set(position, state);
				else if (!isAirBlock(region.get(position).name)) region.set(position, AIR);
				region.blockEntities.delete(key);
			}
			if (owner && entity) owner.blockEntities.set(key, { ...entity, position });
			if (owner || (state.name === AIR.name && !entity)) {
				this.tiles.get(this.tileKey(position))?.delete(key);
				return;
			}
		} else if (owner) {
			const old = owner.get(position);
			const replaceNbt = replaceEntity || old.name !== state.name || entity !== undefined;
			if (replaceNbt)
				for (const region of cover)
					if (region !== owner && isAirBlock(region.get(position).name))
						region.blockEntities.delete(key);
			owner.set(position, state);
			if (entity) owner.blockEntities.set(key, { ...entity, position });
			else if (replaceNbt) owner.blockEntities.delete(key);
			return;
		}
		const tileKey = this.tileKey(position);
		let tile = this.tiles.get(tileKey);
		if (!tile) this.tiles.set(tileKey, (tile = new Map()));
		const previous = tile.get(key);
		if (!isAirBlock(state.name) && !entity && !replaceEntity && previous?.state.name === state.name)
			tile.set(key, { ...placement, entity: previous.entity });
		else tile.set(key, placement);
	}

	private tileKey([x, y, z]: BlockPosition): string {
		return `${Math.floor(x / 16)},${Math.floor(y / 16)},${Math.floor(z / 16)}`;
	}

	applyTo(wrapper: SchematicWrapper): void {
		const previous = editTiles.get(wrapper);
		const owned = new Map(
			previous?.revision === nativeLoadRevision(wrapper) ? previous.tiles : undefined
		);
		for (const [tileKey, tile] of this.tiles) {
			if (!tile.size) continue;
			const min: BlockPosition = [Infinity, Infinity, Infinity];
			const max: BlockPosition = [-Infinity, -Infinity, -Infinity];
			for (const { position } of tile.values())
				for (let axis = 0; axis < 3; axis++) {
					min[axis] = Math.min(min[axis], position[axis]);
					max[axis] = Math.max(max[axis], position[axis]);
				}
			const nameForTile = owned.get(tileKey);
			const existing =
				nameForTile === undefined
					? -1
					: this.snapshot.regions.findIndex(
							(region) =>
								region.name === nameForTile &&
								this.tileKey(region.min) === tileKey &&
								this.tileKey(region.max) === tileKey
						);
			let region: Region;
			if (existing >= 0) {
				region = this.snapshot.regions[existing].expand(min, max);
				this.snapshot.regions[existing] = region;
			} else {
				const base = `Renderer ${tileKey}`;
				let name = base;
				for (let suffix = 2; this.names.has(name); suffix++) name = `${base} (${suffix})`;
				this.names.add(name);
				owned.set(tileKey, name);
				region = this.snapshot.addRegion(name, min, max);
			}
			for (const [key, { position, state, entity }] of tile) {
				region.set(position, state);
				if (entity) region.blockEntities.set(key, { ...entity, position });
			}
		}
		this.snapshot.applyTo(wrapper);
		if (owned.size) editTiles.set(wrapper, { revision: nativeLoadRevision(wrapper), tiles: owned });
	}
}

function withStateParser<T>(
	wrapper: SchematicWrapper,
	use: (parse: (text: string, nbt?: Record<string, string>) => Omit<Placement, "position">) => T
): T {
	let scratch: SchematicWrapper | undefined;
	const cache = new Map<string, Omit<Placement, "position">>();
	try {
		return use((text, nbt) => {
			const cached = !nbt && cache.get(text);
			if (cached) return cached;
			if (!nbt && !text.includes("[") && !text.includes("{")) {
				const value = { state: { name: text, properties: {} } };
				cache.set(text, value);
				return value;
			}
			scratch ??= new (wrapper.constructor as typeof SchematicWrapper)();
			scratch.removeBlockEntity(0, 0, 0);
			if (nbt) scratch.setBlockWithNbt(0, 0, 0, text, nbt);
			else scratch.set_block_from_string(0, 0, 0, text);
			const region = new NucleationSnapshot(scratch).regions[0];
			const value = { state: region.get([0, 0, 0]), entity: region.blockEntities.get("0,0,0") };
			if (!nbt) cache.set(text, value);
			return value;
		});
	} finally {
		scratch?.free();
	}
}

function writePlainBlocks(
	wrapper: SchematicWrapper,
	updates: ReadonlyArray<readonly [BlockPosition, string]>
): boolean {
	if (updates.some(([, state]) => state.includes("[") || state.includes("{"))) return false;
	const names = wrapper.get_region_names();
	const regions = names.map((name, i) => ({
		name,
		bounds: nativeRegionBounds(wrapper, name, i === 0),
	}));
	if (regions.some(({ bounds }) => !bounds)) return false;
	const owners: string[] = [];
	for (const [position, state] of updates) {
		const cover = regions.filter(({ bounds }) => bounds && containsCell(bounds, ...position));
		if (cover.length !== 1) return false;
		if (wrapper.get_block_entity(...position) && wrapper.get_block(...position) !== state)
			return false;
		owners.push(cover[0].name);
	}
	for (let i = 0; i < updates.length; i++) {
		const [position, state] = updates[i];
		wrapper.set_block_in_region(owners[i], ...position, state);
	}
	return true;
}

export function writeRegionalBlocks(
	wrapper: SchematicWrapper,
	updates: ReadonlyArray<readonly [BlockPosition, string]>,
	nbt?: Record<string, string>
): void {
	if (!nbt && writePlainBlocks(wrapper, updates)) return;
	const writer = new RegionalWriter(new NucleationSnapshot(wrapper));
	withStateParser(wrapper, (parse) => {
		for (const [position, block] of updates) writer.set({ position, ...parse(block, nbt) });
	});
	writer.applyTo(wrapper);
}

export function replaceRegionalBlock(
	wrapper: SchematicWrapper,
	oldName: string,
	newBlock: string,
	bounds: BlockBounds,
	flattened = false
): boolean {
	const snapshot = new NucleationSnapshot(wrapper);
	const writer = new RegionalWriter(snapshot);
	const replacement = withStateParser(wrapper, (parse) => parse(newBlock));
	const fillsGap = replacement.state.name !== AIR.name || replacement.entity !== undefined;
	if (flattened && oldName === AIR.name && fillsGap) {
		const coverage = enclosingBounds(snapshot.regions, bounds);
		if (!coverage) return false;
		const { min, max } = coverage;
		let replaced = false;
		// Explicitly replacing air can fill the entire enclosed volume, including
		// cells outside every source region. Reads and solid replacements stay sparse.
		for (let y = min[1]; y <= max[1]; y++) {
			for (let z = min[2]; z <= max[2]; z++) {
				for (let x = min[0]; x <= max[0]; x++) {
					const position: BlockPosition = [x, y, z];
					if ((snapshot.readState(position)?.name ?? AIR.name) !== AIR.name) continue;
					writer.set({ position, ...replacement });
					replaced = true;
				}
			}
		}
		if (replaced) writer.applyTo(wrapper);
		return replaced;
	}
	const cells = isAirBlock(oldName) ? "all" : "occupied";
	const samePlainAir =
		oldName === AIR.name && !fillsGap && !Object.keys(replacement.state.properties).length;
	const entities = samePlainAir
		? new Set(snapshot.regions.flatMap((region) => [...region.blockEntities.keys()]))
		: undefined;
	const visited = new Set<string>();
	for (const region of snapshot.regions) {
		region.forEachCell(
			bounds,
			(position, state) => {
				if (state.name !== oldName) return;
				if (entities?.size === 0 && !Object.keys(state.properties).length) return;
				const key = position.join(",");
				if (visited.has(key)) return;
				const current = snapshot.readState(position);
				if (current?.name !== oldName) return;
				if (entities && !entities.has(key) && !Object.keys(current.properties).length) return;
				visited.add(key);
				writer.set({ position, ...replacement });
			},
			cells
		);
	}
	if (!visited.size) return false;
	writer.applyTo(wrapper);
	return true;
}

function copiedRegionBounds(wrapper: SchematicWrapper, bounds: BlockBounds): BlockBounds[] | null {
	const names = wrapper.get_region_names();
	const covered: BlockBounds[] = [];
	for (let i = 0; i < names.length; i++) {
		const box = nativeRegionBounds(wrapper, names[i], i === 0);
		if (!box) return null;
		const min = box.min.map((value, axis) => Math.max(value, bounds.min[axis])) as BlockPosition;
		const max = box.max.map((value, axis) => Math.min(value, bounds.max[axis])) as BlockPosition;
		if (min.some((value, axis) => value > max[axis])) continue;
		if (
			covered.some((other) =>
				min.every((value, axis) => value <= other.max[axis] && max[axis] >= other.min[axis])
			)
		)
			return null;
		covered.push({ min, max });
	}
	return covered;
}

export function allocatedCopyBounds(
	wrapper: SchematicWrapper,
	clip?: BlockBounds,
	schematicRevision?: number
): BlockBounds | null {
	const names = wrapper.get_region_names();
	const boxes = names.map((name, i) => nativeRegionBounds(wrapper, name, i === 0));
	const fallback = boxes.some((box) => !box)
		? getSnapshotRegionBounds(wrapper, schematicRevision)
		: undefined;
	const regions = boxes.flatMap((box, i) => box ?? fallback?.get(names[i]) ?? []);
	if (clip) return enclosingBounds(regions, clip);
	const entities = [];
	for (const { position } of wrapper.get_entities() ?? []) {
		if (position?.length !== 3) continue;
		const cell = position.map(Math.floor) as BlockPosition;
		entities.push({ min: cell, max: cell });
	}
	return enclosingBounds([...regions, ...entities]);
}

function getSnapshotRegionBounds(
	wrapper: SchematicWrapper,
	schematicRevision?: number
): ReadonlyMap<string, BlockBounds> {
	const revision =
		schematicRevision === undefined ? undefined : nativeRegionGeometryRevision(wrapper);
	const volume = revision === undefined ? undefined : wrapper.get_volume();
	const cached = snapshotRegionBounds.get(wrapper);
	if (
		cached &&
		cached.revision === revision &&
		cached.schematicRevision === schematicRevision &&
		cached.volume === volume
	)
		return cached.bounds;
	// Native writes grow allocated volume. Reloads and named rotations also
	// invalidate these detached coordinates without keeping the snapshot bytes.
	const bounds = new Map(
		new NucleationSnapshot(wrapper).regions.map(({ name, min, max }) => [name, { min, max }])
	);
	if (revision !== undefined && schematicRevision !== undefined && volume !== undefined)
		snapshotRegionBounds.set(wrapper, { revision, schematicRevision, volume, bounds });
	return bounds;
}

function enclosingBounds(regions: readonly BlockBounds[], clip?: BlockBounds): BlockBounds | null {
	const min: BlockPosition = [Infinity, Infinity, Infinity];
	const max: BlockPosition = [-Infinity, -Infinity, -Infinity];
	for (const bounds of regions) {
		const low = bounds.min.map((value, axis) => Math.max(value, clip?.min[axis] ?? value));
		const high = bounds.max.map((value, axis) => Math.min(value, clip?.max[axis] ?? value));
		if (low.some((value, axis) => value > high[axis])) continue;
		for (let axis = 0; axis < 3; axis++) {
			min[axis] = Math.min(min[axis], low[axis]);
			max[axis] = Math.max(max[axis], high[axis]);
		}
	}
	return Number.isFinite(min[0]) ? { min, max } : null;
}

export function copySchematicRegion(
	source: SchematicWrapper,
	destination: SchematicWrapper,
	bounds: BlockBounds,
	target: BlockPosition,
	excludedBlocks: readonly string[],
	layerClip?: BlockBounds
): void {
	const delta: BlockPosition = [
		target[0] - bounds.min[0],
		target[1] - bounds.min[1],
		target[2] - bounds.min[2],
	];
	const targetBounds = { min: target, max: shift(bounds.max, delta) };
	if (!layerClip && source !== destination && destination.get_region_names().length === 1) {
		const sourceSize = bounds.max.map((value, i) => value - bounds.min[i] + 1) as BlockPosition;
		const previous = nativeRegionBounds(destination, "", true);
		const sourceCount = source.get_block_count();
		const sourceCells = sourceSize[0] * sourceSize[1] * sourceSize[2];
		const sourceRegions = source.get_region_names().length;
		const nativeWork = sourceCells * sourceRegions;
		const disjoint =
			nativeWork <= 16 * 1024 * 1024 &&
			canMeshDenseVolume(sourceSize, sourceCount) &&
			copiedRegionBounds(source, bounds);
		if (disjoint && previous) {
			const destinationCount = destination.get_block_count();
			const storedEntities = destination.get_all_block_entities() ?? [];
			const seed =
				disjoint.length &&
				!destinationCount &&
				previous.min.every((value, i) => value === previous.max[i]) &&
				!destination.entity_count() &&
				!storedEntities.length
					? shift(disjoint[0].min, delta)
					: undefined;
			const base = seed ? { min: seed, max: seed } : previous;
			const min = [...base.min] as BlockPosition;
			const max = [...base.max] as BlockPosition;
			const expansion: number[] = [];
			let selectedCells = 0;
			for (const box of disjoint) {
				selectedCells += box.min.reduce((cells, value, i) => cells * (box.max[i] - value + 1), 1);
				for (const corner of [shift(box.min, delta), shift(box.max, delta)]) {
					if (containsCell(base, ...corner)) continue;
					expansion.push(...corner);
					for (let axis = 0; axis < 3; axis++) {
						min[axis] = Math.min(min[axis], corner[axis]);
						max[axis] = Math.max(max[axis], corner[axis]);
					}
				}
			}
			const size = max.map((value, i) => value - min[i] + 1) as BlockPosition;
			const possibleOccupied = Math.min(sourceCount, selectedCells);
			if (
				((!expansion.length && !seed) || !excludedBlocks.length) &&
				canMeshDenseVolume(size, possibleOccupied + destinationCount) &&
				!storedEntities.some(
					(entity: { position?: BlockPosition }) =>
						entity.position?.length === 3 && containsCell(targetBounds, ...entity.position)
				)
			) {
				let occupied = 0;
				if (!canMeshDenseVolume(sourceSize, 0) || !canMeshDenseVolume(size, destinationCount)) {
					const { min, max } = bounds;
					const tightMin = sourceRegions === 1 ? source.get_tight_bounds_min() : undefined;
					const tightMax = sourceRegions === 1 ? source.get_tight_bounds_max() : undefined;
					if (
						tightMin &&
						tightMax &&
						containsCell(bounds, tightMin[0], tightMin[1], tightMin[2]) &&
						containsCell(bounds, tightMax[0], tightMax[1], tightMax[2])
					) {
						occupied = sourceCount;
					} else {
						const blocks = new SchematicBlocks(source);
						blocks.forEachBlock(
							(x, y, z, index) => {
								const entry = blocks.palette[index];
								if (containsCell(bounds, x, y, z) && !isAirBlock(entry?.name ?? entry?.Name ?? ""))
									occupied++;
							},
							blocks,
							{
								enabled: true,
								min: { x: min[0], y: min[1], z: min[2] },
								max: { x: max[0] + 1, y: max[1] + 1, z: max[2] + 1 },
							}
						);
					}
				}
				// Reserve the actual copied extent without the geometric growth
				// padding of individual native copy writes.
				if (
					canMeshDenseVolume(sourceSize, occupied) &&
					canMeshDenseVolume(size, occupied + destinationCount)
				) {
					if (seed) destination.set_block(...seed, AIR.name);
					if (expansion.length) destination.set_blocks(Int32Array.from(expansion), AIR.name);
					destination.copy_region(source, ...bounds.min, ...bounds.max, ...target, excludedBlocks);
					return;
				}
			}
		}
	}
	const from = new NucleationSnapshot(source);
	const into = new NucleationSnapshot(destination);
	const writer = new RegionalWriter(into);
	// Copy from one coherent snapshot, including the air gaps of a flattened layer.
	const flattenedBounds = layerClip ? enclosingBounds(from.regions, layerClip) : null;
	const covered = (position: BlockPosition) =>
		(!!flattenedBounds && containsCell(flattenedBounds, ...position)) ||
		from.covering(position).length > 0;
	const excluded = withStateParser(
		source,
		(parse) => new Set(excludedBlocks.map((text) => paletteState(parse(text).state)))
	);
	const reverse: BlockPosition = [-delta[0], -delta[1], -delta[2]];

	const blocks = new Map<string, Placement>();
	for (const region of from.regions) {
		region.forEachCell(
			bounds,
			(p, state) => {
				const key = p.join(",");
				const prior = blocks.get(key);
				if (prior && !isAirBlock(prior.state.name)) return;
				if (isAirBlock(state.name) && (prior || from.readState(p)?.name !== state.name)) return;
				blocks.set(key, {
					position: shift(p, delta),
					state,
					entity: region.blockEntities.get(key),
					replaceEntity: true,
				});
			},
			"explicit"
		);
		for (const entity of region.entities) {
			const cell = entity.position.map(Math.floor) as BlockPosition;
			if (containsCell(bounds, ...cell)) into.addEntity(entity, delta);
		}
	}
	// The native API can attach data in one allocated region to a block in
	// another. Prefer data from the block's owner, then the first covering region.
	for (const region of from.regions) {
		for (const [key, entity] of region.blockEntities) {
			if (!containsCell(bounds, ...entity.position) || !containsCell(region, ...entity.position))
				continue;
			const block = blocks.get(key);
			if (block) {
				block.entity ??= entity;
			} else {
				blocks.set(key, {
					position: shift(entity.position, delta),
					state: from.readState(entity.position) ?? AIR,
					entity,
					replaceEntity: true,
				});
			}
		}
	}
	// Clear covered destination cells even where the source region has padding.
	// Gaps outside all source regions leave existing destination blocks alone.
	for (const region of into.regions) {
		region.forEachCell(
			targetBounds,
			(p) => {
				const original = shift(p, reverse);
				const block = blocks.get(original.join(","));
				if (block && !excluded.has(paletteState(block.state))) return;
				if (covered(original)) {
					region.set(p, AIR);
					region.blockEntities.delete(p.join(","));
				}
			},
			"explicit"
		);
		for (const [key, { position }] of region.blockEntities) {
			const original = shift(position, reverse);
			const block = blocks.get(original.join(","));
			if (block && !excluded.has(paletteState(block.state))) continue;
			if (containsCell(targetBounds, ...position) && covered(original))
				region.blockEntities.delete(key);
		}
	}
	for (const placement of blocks.values()) {
		if (!excluded.has(paletteState(placement.state))) writer.set(placement);
		else if (placement.entity) writer.set({ ...placement, state: AIR });
	}
	writer.applyTo(destination);
}
