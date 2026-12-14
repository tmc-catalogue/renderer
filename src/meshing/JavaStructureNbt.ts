import { gzip, ungzip } from "pako";
import { paletteState, type BlockPosition } from "./BlockStates";
import { canMeshDenseVolume } from "./SchematicBlocks";

const BYTE_LENGTHS = [0, 1, 2, 4, 8, 4, 8];
const ENCODER = new TextEncoder();
const DECODER = new TextDecoder();
type Tag = { type: number; start: number; end: number };

/** Big-endian NBT spans let block entities and entities retain their original typed payloads. */
class NbtReader {
	private readonly view: DataView;
	private offset = 0;

	constructor(readonly bytes: Uint8Array) {
		this.view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	}

	private advance(length: number): number {
		const start = this.offset;
		this.offset += length;
		if (length < 0 || this.offset > this.bytes.length) throw new Error("Invalid NBT length");
		return start;
	}

	private byte(): number {
		return this.view.getUint8(this.advance(1));
	}

	private int(): number {
		return this.view.getInt32(this.advance(4));
	}

	private string(): string {
		const length = this.view.getUint16(this.advance(2));
		const start = this.advance(length);
		return DECODER.decode(this.bytes.subarray(start, this.offset));
	}

	private skip(type: number, depth = 0): void {
		if (depth > 512) throw new Error("NBT is nested too deeply");
		if (type > 0 && type < BYTE_LENGTHS.length) {
			this.advance(BYTE_LENGTHS[type]);
		} else if (type === 7 || type === 11 || type === 12) {
			this.advance(this.int() * (type === 7 ? 1 : type === 11 ? 4 : 8));
		} else if (type === 8) {
			this.advance(this.view.getUint16(this.advance(2)));
		} else if (type === 9) {
			const element = this.byte();
			const length = this.int();
			if (length < 0) throw new Error("Invalid NBT list length");
			for (let i = 0; i < length; i++) this.skip(element, depth + 1);
		} else if (type === 10) {
			for (let member = this.byte(); member !== 0; member = this.byte()) {
				this.advance(this.view.getUint16(this.advance(2)));
				this.skip(member, depth + 1);
			}
		} else {
			throw new Error(`Unsupported NBT tag type ${type}`);
		}
	}

	private span(type: number): Tag {
		const start = this.offset;
		this.skip(type);
		return { type, start, end: this.offset };
	}

	root(): Map<string, Tag> {
		if (this.byte() !== 10) throw new Error("Expected an NBT compound");
		this.advance(this.view.getUint16(this.advance(2)));
		return this.compound({ type: 10, start: this.offset, end: this.bytes.length });
	}

	compound(tag?: Tag): Map<string, Tag> {
		if (tag?.type !== 10) throw new Error("Expected an NBT compound");
		this.offset = tag.start;
		const contents = new Map<string, Tag>();
		for (let type = this.byte(); type !== 0; type = this.byte()) {
			const name = this.string();
			contents.set(name, this.span(type));
		}
		return contents;
	}

	list(tag: Tag | undefined, elementType: number): Tag[] {
		if (tag?.type !== 9) throw new Error("Expected an NBT list");
		this.offset = tag.start;
		const type = this.byte();
		const length = this.int();
		if (length < 0 || (length !== 0 && type !== elementType)) {
			throw new Error("Invalid NBT list");
		}
		const values: Tag[] = [];
		for (let i = 0; i < length; i++) values.push(this.span(type));
		return values;
	}

	intValue(tag?: Tag): number {
		if (tag?.type !== 3) throw new Error("Expected an NBT int");
		return this.view.getInt32(tag.start);
	}

	position(tag: Tag | undefined, type: 3 | 6): BlockPosition {
		const values = this.list(tag, type);
		if (values.length !== 3) throw new Error("Expected three coordinates");
		return values.map(({ start }) =>
			type === 3 ? this.view.getInt32(start) : this.view.getFloat64(start)
		) as BlockPosition;
	}

	text(tag?: Tag): string {
		if (tag?.type !== 8) throw new Error("Expected an NBT string");
		this.offset = tag.start;
		return this.string();
	}

	payload(tag: Tag): Uint8Array {
		return this.bytes.subarray(tag.start, tag.end);
	}
}

class NbtWriter {
	private readonly parts: Uint8Array[] = [];

	private number(length: 1 | 2 | 4, value: number): void {
		const bytes = new Uint8Array(length);
		const view = new DataView(bytes.buffer);
		if (length === 1) view.setUint8(0, value);
		else if (length === 2) view.setUint16(0, value);
		else view.setInt32(0, value);
		this.parts.push(bytes);
	}

	private header(type: number, name: string): void {
		const bytes = ENCODER.encode(name);
		if (bytes.length > 0xffff) throw new Error("NBT tag name is too long");
		this.number(1, type);
		this.number(2, bytes.length);
		this.parts.push(bytes);
	}

	int(name: string, value: number): void {
		this.header(3, name);
		this.number(4, value);
	}

	short(name: string, value: number): void {
		this.header(2, name);
		this.number(2, value);
	}

	bytes(name: string, value: Uint8Array): void {
		this.header(7, name);
		this.number(4, value.length);
		this.parts.push(value);
	}

	intArray(name: string, values: BlockPosition): void {
		this.header(11, name);
		this.number(4, values.length);
		for (const value of values) this.number(4, value);
	}

	raw(name: string, type: number, value: Uint8Array): void {
		this.header(type, name);
		this.parts.push(value);
	}

	compound(name: string, write: () => void): void {
		this.header(10, name);
		write();
		this.number(1, 0);
	}

	compounds<T>(name: string, values: T[], write: (value: T) => void): void {
		this.header(9, name);
		this.number(1, 10);
		this.number(4, values.length);
		for (const value of values) {
			write(value);
			this.number(1, 0);
		}
	}

	finish(): Uint8Array {
		const bytes = new Uint8Array(this.parts.reduce((length, part) => length + part.length, 0));
		let offset = 0;
		for (const part of this.parts) {
			bytes.set(part, offset);
			offset += part.length;
		}
		return bytes;
	}
}

function blockData(blocks: ReadonlyMap<number, number>, volume: number): Uint8Array {
	let length = volume;
	for (const index of blocks.values())
		for (let remaining = index >>> 7; remaining > 0; remaining >>>= 7) length++;
	if (length > 0x7fffffff) throw new Error("Structure is too large for a Sponge schematic");
	const data = new Uint8Array(length);
	let offset = 0;
	for (const [position, index] of [...blocks].sort(([a], [b]) => a - b)) {
		let remaining = index;
		let cursor = position + offset;
		while (remaining > 0x7f) {
			data[cursor++] = (remaining & 0x7f) | 0x80;
			remaining >>>= 7;
			offset++;
		}
		data[cursor] = remaining;
	}
	return data;
}

/** Translate Java structure NBT to the Sponge v3 format supported by Nucleation. */
export function javaStructureToSchematic(data: Uint8Array): Uint8Array | undefined {
	let reader: NbtReader;
	let root: Map<string, Tag>;
	try {
		const raw = data[0] === 0x1f && data[1] === 0x8b ? ungzip(data) : data;
		reader = new NbtReader(raw);
		root = reader.root();
	} catch {
		// Malformed or non-Java data retains the original Nucleation error.
		return undefined;
	}
	const sizeTag = root.get("size");
	const blocksTag = root.get("blocks");
	const singlePalette = root.get("palette");
	const variants = root.get("palettes");
	if (!sizeTag || !blocksTag || (!singlePalette && !variants)) return undefined;
	// Structure placement uses one palette for all blocks. Keep the first variant stable.
	const paletteTag = singlePalette ?? reader.list(variants, 9)[0];
	const dimensions = reader.position(sizeTag, 3);
	const [width, height, length] = dimensions;
	const volume = width * height * length;
	if ([width, height, length].some((n) => n < 0 || n > 0x7fff)) {
		throw new Error("Java structure dimensions are outside the Sponge schematic range");
	}
	if (!canMeshDenseVolume(dimensions, volume)) {
		throw new Error("Java structure is too large for dense schematic import");
	}
	const dataVersionTag = root.get("DataVersion");
	const dataVersion = dataVersionTag && reader.intValue(dataVersionTag);
	const palette = new Map([["minecraft:air", 0]]);
	const states = reader.list(paletteTag, 10).map((entry) => {
		const fields = reader.compound(entry);
		const name = reader.text(fields.get("Name"));
		if (name === "minecraft:air" || name === "air") return 0;
		const properties = fields.get("Properties");
		const state = paletteState({
			name,
			properties: properties
				? Object.fromEntries(
						[...reader.compound(properties)].map(([key, value]) => [key, reader.text(value)])
					)
				: undefined,
		});
		if (!palette.has(state)) palette.set(state, palette.size);
		return palette.get(state)!;
	});
	const blocks = new Map<number, number>();
	const blockEntities = new Map<number, { position: BlockPosition; id: Tag; nbt: Tag }>();
	for (const entry of reader.list(blocksTag, 10)) {
		const fields = reader.compound(entry);
		const position = reader.position(fields.get("pos"), 3);
		const [x, y, z] = position;
		const index = states[reader.intValue(fields.get("state"))];
		if (
			x < 0 ||
			y < 0 ||
			z < 0 ||
			x >= width ||
			y >= height ||
			z >= length ||
			index === undefined
		) {
			throw new Error("A Java structure block has an invalid position or palette index");
		}
		const cell = (y * length + z) * width + x;
		if (index) blocks.set(cell, index);
		else blocks.delete(cell);
		const nbt = fields.get("nbt");
		const id = nbt && reader.compound(nbt).get("id");
		if (id?.type === 8 && nbt && index) blockEntities.set(cell, { position, id, nbt });
		else blockEntities.delete(cell);
	}
	const entitiesTag = root.get("entities");
	const entities = (entitiesTag ? reader.list(entitiesTag, 10) : []).flatMap((entry) => {
		const fields = reader.compound(entry);
		const nbt = fields.get("nbt");
		const position = fields.get("pos");
		const id = nbt && reader.compound(nbt).get("id");
		if (!position || id?.type !== 8 || !nbt) return [];
		if (!reader.position(position, 6).every(Number.isFinite)) {
			throw new Error("A Java structure entity has invalid coordinates");
		}
		return [{ position, id, nbt }];
	});
	const writer = new NbtWriter();
	writer.compound("", () =>
		writer.compound("Schematic", () => {
			writer.int("Version", 3);
			if (dataVersion !== undefined) writer.int("DataVersion", dataVersion);
			writer.short("Width", width);
			writer.short("Height", height);
			writer.short("Length", length);
			writer.intArray("Offset", [0, 0, 0]);
			writer.compound("Blocks", () => {
				writer.compound("Palette", () => {
					for (const [state, index] of palette) writer.int(state, index);
				});
				writer.bytes("Data", blockData(blocks, volume));
				writer.compounds("BlockEntities", [...blockEntities.values()], ({ position, id, nbt }) => {
					writer.intArray("Pos", position);
					writer.raw("Id", 8, reader.payload(id));
					writer.raw("Data", 10, reader.payload(nbt));
				});
			});
			writer.compounds("Entities", entities, ({ position, id, nbt }) => {
				writer.raw("Pos", 9, reader.payload(position));
				writer.raw("Id", 8, reader.payload(id));
				writer.raw("Data", 10, reader.payload(nbt));
			});
		})
	);
	return gzip(writer.finish());
}
