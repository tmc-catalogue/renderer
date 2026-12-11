import type { UnihexRequest, UnihexResponse } from "./UnihexArchive";

type PendingGlyph = {
	resolve: (glyph: string | undefined) => void;
	reject: (error: unknown) => void;
};

export class UnihexDecoder {
	private workerLoad?: Promise<Worker | undefined>;
	private worker?: Worker;
	private readonly sentArchives = new Set<string>();
	private readonly localArchives = new Map<string, Promise<Map<number, string>>>();
	private readonly pending = new Map<number, PendingGlyph>();
	private nextId = 0;
	private disposed = false;

	public async lookup(archive: string, blob: Blob, codePoint: number): Promise<string | undefined> {
		if (this.disposed) return undefined;
		const worker = await (this.workerLoad ??= this.startWorker());
		if (worker && worker === this.worker) {
			try {
				return await this.requestGlyph(worker, archive, blob, codePoint);
			} catch (error) {
				if (worker === this.worker) this.stopWorker(error);
			}
		}
		if (this.disposed) return undefined;
		let index = this.localArchives.get(archive);
		if (!index) {
			index = import("./UnihexArchive")
				.then(({ readUnihexArchive }) => readUnihexArchive(blob))
				.catch(() => new Map<number, string>());
			this.localArchives.set(archive, index);
		}
		const glyphs = await index;
		return this.disposed ? undefined : glyphs.get(codePoint);
	}

	public dispose(): void {
		this.disposed = true;
		this.stopWorker(new Error("Unihex decoder disposed"));
		this.localArchives.clear();
	}

	private async startWorker(): Promise<Worker | undefined> {
		if (typeof Worker === "undefined") return undefined;
		try {
			const { default: UnihexWorker } = await import("../workers/UnihexFont.worker?worker&inline");
			if (this.disposed) return undefined;
			const worker = new UnihexWorker();
			this.worker = worker;
			worker.onmessage = ({ data }: MessageEvent<UnihexResponse>) => {
				const request = this.pending.get(data.id);
				this.pending.delete(data.id);
				request?.resolve(data.glyph);
			};
			const onFailure = (error: Event) => {
				if (worker === this.worker) this.stopWorker(error);
			};
			worker.onerror = onFailure;
			worker.onmessageerror = onFailure;
			return worker;
		} catch {
			// Some hosts disallow workers or the inline worker URL.
			return undefined;
		}
	}

	private requestGlyph(
		worker: Worker,
		archive: string,
		blob: Blob,
		codePoint: number
	): Promise<string | undefined> {
		const id = ++this.nextId;
		return new Promise((resolve, reject) => {
			const request: UnihexRequest = { id, archive, codePoint };
			if (!this.sentArchives.has(archive)) request.blob = blob;
			this.pending.set(id, { resolve, reject });
			try {
				worker.postMessage(request);
				this.sentArchives.add(archive);
			} catch (error) {
				this.pending.delete(id);
				reject(error);
			}
		});
	}

	private stopWorker(error: unknown): void {
		const worker = this.worker;
		this.worker = undefined;
		if (worker) {
			worker.onmessage = null;
			worker.onerror = null;
			worker.onmessageerror = null;
			worker.terminate();
		}
		this.workerLoad = Promise.resolve(undefined);
		this.sentArchives.clear();
		for (const request of this.pending.values()) request.reject(error);
		this.pending.clear();
	}
}
