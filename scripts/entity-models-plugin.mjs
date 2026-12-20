import fs from "fs";

const ENTRY = "virtual:entity-models";
const MODEL = "virtual:entity-model/";

/**
 * Serves src/cubane/models.json as one small index of model names plus one lazily
 * imported chunk per model, so the bundle only fetches the entity models a schematic
 * actually uses. The JSON stays the single source; nothing generated is committed.
 */
export function entityModels(file) {
	let models;
	const read = () => (models ??= JSON.parse(fs.readFileSync(file, "utf8")));
	return {
		name: "entity-models",
		resolveId(id) {
			if (id === ENTRY || id.startsWith(MODEL)) return "\0" + id;
		},
		load(id) {
			if (id === "\0" + ENTRY) {
				this.addWatchFile(file);
				const names = Object.keys(read()).sort();
				const loaders = names
					.map(
						(name) => `\t${JSON.stringify(name)}: () => import(${JSON.stringify(MODEL + name)}),`
					)
					.join("\n");
				return `export const names = ${JSON.stringify(names)};\nexport const loaders = {\n${loaders}\n};\n`;
			}
			if (id.startsWith("\0" + MODEL)) {
				this.addWatchFile(file);
				const name = id.slice(MODEL.length + 1);
				const data = read()[name];
				if (typeof data !== "string") this.error(`Unknown entity model ${name}`);
				return `export default ${JSON.stringify(data)};\n`;
			}
		},
		watchChange(id) {
			if (id === file) models = undefined;
		},
		outputOptions(options) {
			const previous = options.chunkFileNames;
			return {
				...options,
				chunkFileNames(chunk) {
					if (chunk.facadeModuleId?.startsWith("\0" + MODEL)) {
						const fallback = typeof previous === "string" ? previous : "[name]-[hash].js";
						const dir = fallback.slice(0, fallback.lastIndexOf("/") + 1);
						const ext = fallback.slice(fallback.lastIndexOf("."));
						return dir + "entity-models/[name]-[hash]" + ext;
					}
					return typeof previous === "function"
						? previous(chunk)
						: (previous ?? "[name]-[hash].js");
				},
			};
		},
	};
}
