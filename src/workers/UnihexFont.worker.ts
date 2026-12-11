import {
	readUnihexArchive,
	type UnihexRequest,
	type UnihexResponse,
} from "../cubane/UnihexArchive";

const archives = new Map<string, Promise<Map<number, string>>>();

self.onmessage = async ({ data }: MessageEvent<UnihexRequest>) => {
	const { id, archive, codePoint, blob } = data;
	// Store the promise before yielding so concurrent requests share one decode.
	if (blob && !archives.has(archive)) archives.set(archive, readUnihexArchive(blob));
	const index = await archives.get(archive);
	const response: UnihexResponse = { id, glyph: index?.get(codePoint) };
	self.postMessage(response);
};
