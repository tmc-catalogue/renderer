import JSZip from "jszip";

export type UnihexRequest = {
	id: number;
	archive: string;
	codePoint: number;
	blob?: Blob;
};

export type UnihexResponse = { id: number; glyph: string | undefined };

export async function readUnihexArchive(blob: Blob): Promise<Map<number, string>> {
	const glyphs = new Map<number, string>();
	try {
		const zip = await JSZip.loadAsync(await blob.arrayBuffer());
		for (const entry of Object.values(zip.files)) {
			if (entry.dir || !entry.name.endsWith(".hex")) continue;
			const contents = await entry.async("string");
			for (const [, cp, bits] of contents.matchAll(
				/^([0-9a-f]{4,6}):([0-9a-f]{32}|[0-9a-f]{64}|[0-9a-f]{96}|[0-9a-f]{128})\r?$/gim
			)) {
				const codePoint = Number.parseInt(cp, 16);
				if (codePoint <= 0x10ffff) glyphs.set(codePoint, bits);
			}
		}
	} catch {
		// Keep any decoded entries and let the font stack handle missing glyphs.
	}
	return glyphs;
}
