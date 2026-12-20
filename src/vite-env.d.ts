/// <reference types="vite/client" />

// vite.config.js inlines WASM imports as data URLs.
declare module "*.wasm" {
	const url: string;
	export default url;
}

// scripts/entity-models-plugin.mjs: entity model names, and one lazy chunk per model.
declare module "virtual:entity-models" {
	export const names: string[];
	export const loaders: Record<string, () => Promise<{ default: string }>>;
}
