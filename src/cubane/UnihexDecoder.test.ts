import JSZip from "jszip";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { UnihexRequest, UnihexResponse } from "./UnihexArchive";
import { UnihexDecoder } from "./UnihexDecoder";

const createWorker = vi.hoisted(() => vi.fn());
vi.mock("../workers/UnihexFont.worker?worker&inline", () => ({
	default: class {
		constructor() {
			return createWorker();
		}
	},
}));

function fakeWorker() {
	const instance = {
		onmessage: null as ((event: MessageEvent<UnihexResponse>) => void) | null,
		onerror: null as ((event: Event) => void) | null,
		onmessageerror: null as ((event: Event) => void) | null,
		postMessage: vi.fn<(request: UnihexRequest) => void>(),
		terminate: vi.fn(),
	};
	createWorker.mockReturnValue(instance);
	return instance;
}

beforeEach(() => createWorker.mockReset());

describe("Unihex worker client", () => {
	it("sends each archive once and resolves concurrent lookups by request ID", async () => {
		const decoder = new UnihexDecoder();
		const worker = fakeWorker();
		const archive = new Blob();
		const regular = decoder.lookup("regular", archive, 0x53d1);
		const missing = decoder.lookup("regular", archive, 0x3106c);
		const alternate = decoder.lookup("alternate", archive, 0x3106c);
		try {
			await vi.waitFor(() => expect(worker.postMessage).toHaveBeenCalledTimes(3));
			const [[first], [second], [third]] = worker.postMessage.mock.calls;
			expect(first).toMatchObject({ archive: "regular", codePoint: 0x53d1, blob: archive });
			expect(second).toMatchObject({ archive: "regular", codePoint: 0x3106c });
			expect(second).not.toHaveProperty("blob");
			expect(third).toMatchObject({ archive: "alternate", codePoint: 0x3106c, blob: archive });
			for (const [id, glyph] of [
				[third.id, "alternate bits"],
				[second.id, undefined],
				[first.id, "regular bits"],
			] as const) {
				worker.onmessage?.(new MessageEvent("message", { data: { id, glyph } }));
			}
			expect(await Promise.all([regular, missing, alternate])).toEqual([
				"regular bits",
				undefined,
				"alternate bits",
			]);
			expect(createWorker).toHaveBeenCalledOnce();
		} finally {
			decoder.dispose();
		}
		expect(worker.terminate).toHaveBeenCalledOnce();
	});

	it("retries pending glyph lookups locally after a worker error", async () => {
		const decoder = new UnihexDecoder();
		const worker = fakeWorker();
		const bits = "ff" + "00".repeat(15);
		const zip = new JSZip();
		zip.file("font.hex", `20000:${bits}\n`);
		const archive = new Blob([await zip.generateAsync({ type: "arraybuffer" })]);
		try {
			const pending = decoder.lookup("custom", archive, 0x20000);
			await vi.waitFor(() => expect(worker.postMessage).toHaveBeenCalledOnce());
			worker.onerror?.(new Event("error"));
			expect(await pending).toBe(bits);
			expect(await decoder.lookup("custom", archive, 0x20000)).toBe(bits);
			expect(createWorker).toHaveBeenCalledOnce();
		} finally {
			decoder.dispose();
		}
		expect(worker.terminate).toHaveBeenCalledOnce();
	});

	it("settles pending lookups and stops the worker when a font is disposed", async () => {
		const decoder = new UnihexDecoder();
		const worker = fakeWorker();
		const archive = new Blob();
		const pending = decoder.lookup("regular", archive, 0x53d1);
		await vi.waitFor(() => expect(worker.postMessage).toHaveBeenCalledOnce());
		decoder.dispose();
		expect(await pending).toBeUndefined();
		expect(await decoder.lookup("regular", archive, 0x4e00)).toBeUndefined();
		expect(worker.postMessage).toHaveBeenCalledOnce();
		expect(worker.terminate).toHaveBeenCalledOnce();
	});
});
