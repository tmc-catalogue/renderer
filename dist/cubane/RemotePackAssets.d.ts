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
export declare class RemotePackAssets {
    private readonly baseUrl;
    private readonly fetcher;
    private readonly files;
    private readonly pending;
    constructor(baseUrl: string, files: Iterable<string>, fetcher?: typeof fetch);
    /** Read the manifest at `baseUrl` + manifest.json. */
    static load(baseUrl: string, fetcher?: typeof fetch): Promise<RemotePackAssets>;
    has(zipPath: string): boolean;
    get size(): number;
    /** The file's bytes, fetched once; undefined when the pack has no such file. */
    blob(zipPath: string): Promise<Blob | undefined>;
    text(zipPath: string): Promise<string | undefined>;
}
//# sourceMappingURL=RemotePackAssets.d.ts.map