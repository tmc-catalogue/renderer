/**
 * Start nucleation's WebAssembly the fast way first: fetched as a real .wasm file, the
 * browser compiles it while it downloads and keeps the compiled code in its cache for
 * the next visit. The inlined copy (a base64 data URL, about a third larger and never
 * cached as compiled code) is only fetched if that fails, for example under a bundler
 * that breaks the .wasm file's address.
 */
export declare function initNucleation(init: (input?: unknown) => Promise<unknown>, inline: () => Promise<string>, url?: string | URL | false): Promise<"file" | "inline">;
//# sourceMappingURL=nucleationWasm.d.ts.map