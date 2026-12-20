/**
 * Files of the vanilla pack that are kept out of its zip and fetched one by one, only
 * when something asks for them: GUI art, item and painting textures, unicode font
 * archives and the like. scripts/split-pack.mjs writes them next to a manifest that
 * lists every path, so a file the pack doesn't have is never requested.
 */
export interface RemotePackManifest {
	version: 1;
	/** Zip paths, e.g. "assets/minecraft/textures/painting/kebab.png". */
	files: string[];
}

export class RemotePackAssets {
	private readonly files: Set<string>;
	private readonly pending = new Map<string, Promise<Blob | undefined>>();

	constructor(
		private readonly baseUrl: string,
		files: Iterable<string>,
		private readonly fetcher: typeof fetch = (...args) => fetch(...args)
	) {
		this.files = new Set(files);
	}

	/** Read the manifest at `baseUrl` + manifest.json. */
	static async load(baseUrl: string, fetcher: typeof fetch = (...args) => fetch(...args)) {
		const base = baseUrl.endsWith("/") ? baseUrl : baseUrl + "/";
		const response = await fetcher(base + "manifest.json");
		if (!response.ok) throw new Error(`Pack asset manifest failed: ${response.status}`);
		const manifest = (await response.json()) as RemotePackManifest;
		if (manifest?.version !== 1 || !Array.isArray(manifest.files))
			throw new Error("Unsupported pack asset manifest");
		return new RemotePackAssets(base, manifest.files, fetcher);
	}

	has(zipPath: string): boolean {
		return this.files.has(zipPath);
	}

	get size(): number {
		return this.files.size;
	}

	/** The file's bytes, fetched once; undefined when the pack has no such file. */
	blob(zipPath: string): Promise<Blob | undefined> {
		if (!this.files.has(zipPath)) return Promise.resolve(undefined);
		let request = this.pending.get(zipPath);
		if (!request) {
			const url = this.baseUrl + zipPath.split("/").map(encodeURIComponent).join("/");
			request = this.fetcher(url).then((response) => {
				if (!response.ok) throw new Error(`Pack asset ${zipPath} failed: ${response.status}`);
				return response.blob();
			});
			// A failed request (offline, a redeploy) may work on a later try.
			request.catch(() => this.pending.delete(zipPath));
			this.pending.set(zipPath, request);
		}
		return request;
	}

	async text(zipPath: string): Promise<string | undefined> {
		return (await this.blob(zipPath))?.text();
	}
}
