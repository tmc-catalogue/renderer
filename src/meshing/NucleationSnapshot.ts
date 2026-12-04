import type { SchematicWrapper } from "../nucleationExports";
import {
	containsCell,
	isAirBlock,
	paletteState,
	type BlockBounds,
	type BlockPosition,
} from "./BlockStates";
import { prioritizedRegionNames, rememberRegionOrder } from "./RegionOrder";

export type BlockState = { name: string; properties: Record<string, string> };
type BlockEntity = { id: string; position: BlockPosition; payload: Uint8Array };
type Entity = { position: BlockPosition; payload: Uint8Array };
const AIR: BlockState = { name: "minecraft:air", properties: {} };
const decoder = new TextDecoder();
const encoder = new TextEncoder();

// Nucleation 0.2.18 uses little-endian bincode for its version 1 snapshot.
// The WASM API can only write full states to the default region. Editing the
// snapshot lets us keep palettes, typed NBT, and bounded named regions intact.
class SnapshotReader {
	offset = 0;
	readonly view: DataView;

	constructor(readonly bytes: Uint8Array) {
		this.view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	}

	u32(): number {
		const value = this.view.getUint32(this.offset, true);
		this.offset += 4;
		return value;
	}

	length(): number {
		const length = this.u32();
		if (this.u32() !== 0) throw new Error("Invalid Nucleation snapshot length");
		return length;
	}

	take(length: number): Uint8Array {
		const start = this.offset;
		this.offset += length;
		if (this.offset > this.bytes.length) throw new Error("Truncated Nucleation snapshot");
		return this.bytes.subarray(start, this.offset);
	}

	string(): string {
		return decoder.decode(this.take(this.length()));
	}

	point(): BlockPosition {
		const p: BlockPosition = [
			this.view.getInt32(this.offset, true),
			this.view.getInt32(this.offset + 4, true),
			this.view.getInt32(this.offset + 8, true),
		];
		this.take(12);
		return p;
	}

	skipNbtMap(entity: boolean): void {
		for (let count = this.length(); count > 0; count--) {
			this.take(this.length());
			this.skipNbt(entity);
		}
	}

	readNbtMap(): Record<string, unknown> {
		return Object.fromEntries(
			Array.from({ length: this.length() }, () => [this.string(), this.readNbt()])
		);
	}

	private readNbt(): unknown {
		const tag = this.u32();
		if (tag === 7) return this.string();
		if (tag === 8) return Array.from({ length: this.length() }, () => this.readNbt());
		if (tag === 9) return this.readNbtMap();
		if (tag === 6 || tag === 10 || tag === 11) {
			const size = tag === 6 ? 1 : tag === 10 ? 4 : 8;
			const length = this.length();
			const start = this.offset;
			this.take(length * size);
			return Array.from({ length }, (_, i) =>
				this.readNbtNumber(start + i * size, tag === 6 ? 0 : tag === 10 ? 2 : 3)
			);
		}
		const size = [1, 2, 4, 8, 4, 8][tag];
		if (!size) throw new Error("Invalid block entity NBT tag in Nucleation snapshot");
		const start = this.offset;
		this.take(size);
		return this.readNbtNumber(start, tag);
	}

	private readNbtNumber(start: number, tag: number): number {
		switch (tag) {
			case 0:
				return this.view.getInt8(start);
			case 1:
				return this.view.getInt16(start, true);
			case 2:
				return this.view.getInt32(start, true);
			case 3:
				return Number(this.view.getBigInt64(start, true));
			case 4:
				return this.view.getFloat32(start, true);
			default:
				return this.view.getFloat64(start, true);
		}
	}

	private skipNbt(entity: boolean): void {
		// Entity and block-entity NBT use separate serde enums in Nucleation.
		const tag = this.u32();
		const sizes = entity ? [0, 4, 8, 4, 8, 1, 2, 1, 4, 8, 1] : [1, 2, 4, 8, 4, 8, 1, 0, 0, 0, 4, 8];
		if (tag === (entity ? 0 : 7)) {
			this.take(this.length());
		} else if (tag === (entity ? 11 : 8)) {
			for (let count = this.length(); count > 0; count--) this.skipNbt(entity);
		} else if (tag === (entity ? 12 : 9)) {
			this.skipNbtMap(entity);
		} else if (entity ? tag >= 8 && tag <= 10 : tag === 6 || tag === 10 || tag === 11) {
			this.take(this.length() * sizes[tag]);
		} else if (sizes[tag]) {
			this.take(sizes[tag]);
		} else {
			throw new Error("Invalid NBT tag in Nucleation snapshot");
		}
	}
}

function bytes(length: number, write: (view: DataView) => void): Uint8Array {
	const result = new Uint8Array(length);
	write(new DataView(result.buffer));
	return result;
}

function count(n: number): Uint8Array {
	return bytes(8, (view) => view.setUint32(0, n, true));
}

function point(position: BlockPosition): Uint8Array {
	return bytes(12, (view) => position.forEach((v, axis) => view.setInt32(4 * axis, v, true)));
}

function string(value: string): Uint8Array[] {
	const data = encoder.encode(value);
	return [count(data.length), data];
}

function translate(position: BlockPosition, [dx, dy, dz]: BlockPosition): BlockPosition {
	return [position[0] + dx, position[1] + dy, position[2] + dz];
}

function decodeBlockEntity(entity: BlockEntity) {
	return {
		id: entity.id,
		position: entity.position,
		nbt: new SnapshotReader(entity.payload).readNbtMap(),
	};
}

class SnapshotRegion {
	readonly max: BlockPosition;
	readonly blockEntities = new Map<string, BlockEntity>();
	readonly entities: Entity[] = [];
	private readonly blocks: DataView;
	private readonly stateIndices = new Map<string, number>();
	private readonly airIndex: number;

	constructor(
		readonly name: string,
		readonly min: BlockPosition,
		private readonly size: BlockPosition,
		private readonly blockBytes: Uint8Array,
		private readonly palette: BlockState[]
	) {
		this.max = [min[0] + size[0] - 1, min[1] + size[1] - 1, min[2] + size[2] - 1];
		this.blocks = new DataView(blockBytes.buffer, blockBytes.byteOffset, blockBytes.byteLength);
		for (let i = 0; i < palette.length; i++) this.stateIndices.set(paletteState(palette[i]), i);
		this.airIndex = this.indexState(AIR);
	}

	static read(reader: SnapshotReader): SnapshotRegion {
		const name = reader.string();
		const min = reader.point();
		const size = reader.point();
		const blockBytes = reader.take(reader.length() * 8);
		const palette = Array.from({ length: reader.length() }, () => {
			const name = reader.string();
			const properties = Object.fromEntries(
				Array.from({ length: reader.length() }, () => [reader.string(), reader.string()])
			);
			return { name, properties };
		});
		const region = new SnapshotRegion(name, min, size, blockBytes, palette);
		for (let n = reader.length(); n > 0; n--) {
			const id = reader.offset;
			reader.take(reader.length());
			const position = [
				reader.view.getFloat64(reader.offset, true),
				reader.view.getFloat64(reader.offset + 8, true),
				reader.view.getFloat64(reader.offset + 16, true),
			] as BlockPosition;
			reader.take(24);
			reader.skipNbtMap(true);
			const payload = reader.bytes.subarray(id, reader.offset);
			region.entities.push({ position, payload });
		}
		for (let n = reader.length(); n > 0; n--) {
			const start = reader.offset;
			reader.skipNbtMap(false);
			const id = reader.string();
			const payload = reader.bytes.subarray(start, reader.offset);
			const position = reader.point();
			region.blockEntities.set(position.join(","), { id, position, payload });
		}
		return region;
	}

	static create(name: string, min: BlockPosition, max: BlockPosition): SnapshotRegion {
		const size: BlockPosition = [max[0] - min[0] + 1, max[1] - min[1] + 1, max[2] - min[2] + 1];
		return new SnapshotRegion(name, min, size, new Uint8Array(size[0] * size[1] * size[2] * 8), [
			AIR,
		]);
	}

	expand(min: BlockPosition, max: BlockPosition): SnapshotRegion {
		const low = this.min.map((value, axis) => Math.min(value, min[axis])) as BlockPosition;
		const high = this.max.map((value, axis) => Math.max(value, max[axis])) as BlockPosition;
		if (low.every((value, i) => value === this.min[i] && high[i] === this.max[i])) return this;
		const size = high.map((value, i) => value - low[i] + 1) as BlockPosition;
		const grown = new SnapshotRegion(
			this.name,
			low,
			size,
			new Uint8Array(size[0] * size[1] * size[2] * 8),
			this.palette
		);
		if (grown.airIndex)
			for (let offset = 0; offset < grown.blockBytes.length; offset += 8)
				grown.blocks.setUint32(offset, grown.airIndex, true);
		for (let y = this.min[1]; y <= this.max[1]; y++)
			for (let z = this.min[2]; z <= this.max[2]; z++) {
				const position: BlockPosition = [this.min[0], y, z];
				const start = this.offset(position);
				grown.blockBytes.set(
					this.blockBytes.subarray(start, start + this.size[0] * 8),
					grown.offset(position)
				);
			}
		for (const entity of this.entities) grown.entities.push(entity);
		for (const [key, entity] of this.blockEntities) grown.blockEntities.set(key, entity);
		return grown;
	}

	private indexState(state: BlockState): number {
		const key = paletteState(state);
		let index = this.stateIndices.get(key);
		if (index === undefined) {
			index = this.palette.length;
			this.palette.push(state);
			this.stateIndices.set(key, index);
		}
		return index;
	}

	private offset([x, y, z]: BlockPosition): number {
		return (
			(((y - this.min[1]) * this.size[2] + z - this.min[2]) * this.size[0] + x - this.min[0]) * 8
		);
	}

	get(position: BlockPosition): BlockState {
		return this.palette[this.blocks.getUint32(this.offset(position), true)];
	}

	set(position: BlockPosition, state: BlockState): void {
		this.blocks.setUint32(this.offset(position), this.indexState(state), true);
	}

	forEachCell(
		bounds: BlockBounds,
		visit: (p: BlockPosition, state: BlockState) => void,
		cells: "all" | "occupied" | "explicit" = "all"
	): void {
		const maxX = Math.min(this.max[0], bounds.max[0]);
		const maxY = Math.min(this.max[1], bounds.max[1]);
		const maxZ = Math.min(this.max[2], bounds.max[2]);
		const minX = Math.max(this.min[0], bounds.min[0]);
		for (let y = Math.max(this.min[1], bounds.min[1]); y <= maxY; y++) {
			for (let z = Math.max(this.min[2], bounds.min[2]); z <= maxZ; z++) {
				let offset = this.offset([minX, y, z]);
				for (let x = minX; x <= maxX; x++, offset += 8) {
					const index = this.blocks.getUint32(offset, true);
					if (cells !== "all" && index === this.airIndex) continue;
					const state = this.palette[index];
					if (cells !== "occupied" || !isAirBlock(state.name)) visit([x, y, z], state);
				}
			}
		}
	}

	write(output: Uint8Array[]): void {
		output.push(...string(this.name), point(this.min), point(this.size));
		output.push(count(this.blockBytes.length / 8), this.blockBytes, count(this.palette.length));
		for (const state of this.palette) {
			const properties = Object.entries(state.properties);
			output.push(...string(state.name), count(properties.length));
			for (const [key, value] of properties) output.push(...string(key), ...string(value));
		}
		output.push(count(this.entities.length));
		for (const { payload } of this.entities) output.push(payload);
		output.push(count(this.blockEntities.size));
		for (const { position, payload } of this.blockEntities.values())
			output.push(payload, point(position));
	}
}

export class NucleationSnapshot {
	readonly regions: SnapshotRegion[];
	private readonly metadata: Uint8Array;
	private readonly tail: Uint8Array;

	constructor(wrapper: SchematicWrapper) {
		const reader = new SnapshotReader(wrapper.toSnapshot());
		if (reader.u32() !== 0x4e53554e || reader.u32() !== 1)
			throw new Error("Unsupported Nucleation snapshot version");
		// Metadata consists of three optional strings, two timestamps, and three versions.
		for (const size of [0, 0, 0, 8, 8, 4, 4, 4]) {
			if (reader.take(1)[0]) reader.take(size || reader.length());
		}
		this.metadata = reader.bytes.subarray(0, reader.offset);
		const primary = SnapshotRegion.read(reader);
		const regions = new Map([[primary.name, primary]]);
		for (let n = reader.length(); n > 0; n--)
			regions.set(reader.string(), SnapshotRegion.read(reader));
		const ordered = prioritizedRegionNames(wrapper, [...regions.keys()]);
		this.regions = ordered.flatMap((name) => regions.get(name) ?? []);
		this.tail = reader.bytes.subarray(reader.offset); // default name and definition regions
	}

	covering(position: BlockPosition): SnapshotRegion[] {
		return this.regions.filter((region) => containsCell(region, ...position));
	}

	readState(position: BlockPosition): BlockState | undefined {
		let first: BlockState | undefined;
		for (const region of this.regions) {
			if (!containsCell(region, ...position)) continue;
			const block = region.get(position);
			if (!isAirBlock(block.name)) return block;
			first ??= block;
		}
		return first;
	}

	readBlockEntity(position: BlockPosition, matches: (id: string) => boolean) {
		const entity = this.findBlockEntity(position, matches);
		return entity ? decodeBlockEntity(entity) : undefined;
	}

	private findBlockEntity(position: BlockPosition, matches: (id: string) => boolean) {
		const regions = this.covering(position);
		const owner = regions.find((region) => !isAirBlock(region.get(position).name));
		const key = position.join(",");
		const own = owner?.blockEntities.get(key);
		let entity = own && matches(own.id) ? own : undefined;
		if (!entity) {
			for (const region of regions) {
				if (!isAirBlock(region.get(position).name)) continue;
				const candidate = region.blockEntities.get(key);
				if (candidate && matches(candidate.id)) {
					entity = candidate;
					break;
				}
			}
		}
		return entity;
	}

	createBlockEntityReader() {
		const entities = new Map<string, BlockEntity | undefined>();
		for (const region of this.regions)
			for (const [key, { position }] of region.blockEntities) {
				if (entities.has(key)) continue;
				const entity = this.findBlockEntity(position, () => true);
				entities.set(key, entity && { ...entity, payload: entity.payload.slice() });
			}
		return (position: BlockPosition) => {
			const entity = entities.get(position.join(","));
			return entity ? decodeBlockEntity(entity) : undefined;
		};
	}

	addRegion(name: string, min: BlockPosition, max: BlockPosition): SnapshotRegion {
		const region = SnapshotRegion.create(name, min, max);
		this.regions.push(region);
		return region;
	}

	addEntity({ position, payload }: Entity, offset: BlockPosition): void {
		const moved = translate(position, offset);
		const copy = payload.slice();
		const view = new DataView(copy.buffer);
		const start = view.getUint32(0, true) + 8; // serialized entity ID
		moved.forEach((v, axis) => view.setFloat64(start + axis * 8, v, true));
		this.regions[0].entities.push({ position: moved, payload: copy });
	}

	applyTo(wrapper: SchematicWrapper): void {
		const parts = [this.metadata];
		this.regions[0].write(parts);
		parts.push(count(this.regions.length - 1));
		for (const region of this.regions.slice(1)) {
			parts.push(...string(region.name));
			region.write(parts);
		}
		parts.push(this.tail);
		const result = new Uint8Array(parts.reduce((length, part) => length + part.length, 0));
		let offset = 0;
		for (const part of parts) {
			result.set(part, offset);
			offset += part.length;
		}
		const version = wrapper.getSourceDataVersion();
		wrapper.fromSnapshot(result);
		if (version !== undefined) wrapper.setSourceDataVersion(version);
		rememberRegionOrder(
			wrapper,
			this.regions.map((region) => region.name)
		);
	}
}
