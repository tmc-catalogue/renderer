// Canvas silently substitutes a system glyph when a face doesn't cover a code
// point. Read the font's Unicode cmap so that the next pack provider gets a turn.
export function readFontCoverage(bytes: ArrayBuffer): (codePoint: number) => boolean {
	const view = new DataView(bytes);
	const u16 = (at: number) => view.getUint16(at);
	const u32 = (at: number) => view.getUint32(at);
	const root = u32(0) === 0x74746366 ? u32(12) : 0; // First face in an OpenType collection.
	const count = u16(root + 4);
	const lookups: ((codePoint: number) => boolean)[] = [];
	for (let i = 0; i < count; i++) {
		const table = root + 12 + i * 16;
		if (u32(table) !== 0x636d6170) continue; // cmap
		const base = u32(table + 8);
		const end = base + u32(table + 12);
		if (end > bytes.byteLength || base + 4 > end) break;
		const seen = new Set<number>();
		for (let j = 0; j < u16(base + 2); j++) {
			const entry = base + 4 + j * 8;
			if (entry + 8 > end) break;
			const platform = u16(entry);
			const encoding = u16(entry + 2);
			if (platform !== 0 && (platform !== 3 || (encoding !== 1 && encoding !== 10))) continue;
			const offset = base + u32(entry + 4);
			if (offset + 4 > end || seen.has(offset)) continue;
			seen.add(offset);
			const lookup = cmapLookup(view, offset, end);
			if (lookup) lookups.push(lookup);
		}
		break;
	}
	return (codePoint) => lookups.some((lookup) => lookup(codePoint));
}

function cmapLookup(
	view: DataView,
	offset: number,
	end: number
): ((codePoint: number) => boolean) | undefined {
	const u16 = (at: number) => view.getUint16(at);
	const u32 = (at: number) => view.getUint32(at);
	const format = u16(offset);
	const wide = format === 10 || format === 12 || format === 13;
	if (wide && offset + 8 > end) return undefined;
	const limit = offset + (wide ? u32(offset + 4) : u16(offset + 2));
	if (limit > end) return undefined;
	if (format === 0 && offset + 262 <= limit) {
		return (cp) => cp < 256 && view.getUint8(offset + 6 + cp) !== 0;
	}
	if (format === 6 || format === 10) {
		const startOffset = offset + (wide ? 12 : 6);
		const entries = startOffset + (wide ? 8 : 4);
		if (entries > limit) return undefined;
		const first = wide ? u32(startOffset) : u16(startOffset);
		const count = wide ? u32(startOffset + 4) : u16(startOffset + 2);
		if (entries + count * 2 > limit) return undefined;
		return (cp) => cp >= first && cp < first + count && u16(entries + (cp - first) * 2) !== 0;
	}
	if (format === 4 && offset + 16 <= limit) {
		const count = u16(offset + 6) / 2;
		const ends = offset + 14;
		const starts = ends + count * 2 + 2;
		const deltas = starts + count * 2;
		const ranges = deltas + count * 2;
		if (!Number.isInteger(count) || ranges + count * 2 > limit) return undefined;
		return (cp) => {
			if (cp > 0xffff) return false;
			let low = 0;
			let high = count;
			while (low < high) {
				const middle = (low + high) >>> 1;
				if (u16(ends + middle * 2) < cp) low = middle + 1;
				else high = middle;
			}
			if (low === count || cp < u16(starts + low * 2)) return false;
			const range = ranges + low * 2;
			const delta = u16(deltas + low * 2);
			if (u16(range) === 0) return ((cp + delta) & 0xffff) !== 0;
			const at = range + u16(range) + (cp - u16(starts + low * 2)) * 2;
			if (at + 2 > limit) return false;
			const glyph = u16(at);
			return glyph !== 0 && ((glyph + delta) & 0xffff) !== 0;
		};
	}
	if ((format === 12 || format === 13) && offset + 16 <= limit) {
		const count = u32(offset + 12);
		const groups = offset + 16;
		if (groups + count * 12 > limit) return undefined;
		return (cp) => {
			let low = 0;
			let high = count;
			while (low < high) {
				const middle = (low + high) >>> 1;
				const group = groups + middle * 12;
				const first = u32(group);
				if (cp < first) high = middle;
				else if (cp > u32(group + 4)) low = middle + 1;
				else return u32(group + 8) + (format === 12 ? cp - first : 0) !== 0;
			}
			return false;
		};
	}
	return undefined;
}
