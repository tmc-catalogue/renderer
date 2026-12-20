import { describe, expect, it } from "vitest";
import path from "path";
// @ts-expect-error plain ESM build script without types
import { entityModels } from "../../scripts/entity-models-plugin.mjs";
import models from "../cubane/models.json";

const plugin = entityModels(path.resolve(__dirname, "../cubane/models.json"));
const context = { addWatchFile() {}, error: (message: string) => { throw new Error(message); } };
const load = (id: string) => plugin.load.call(context, plugin.resolveId(id));

describe("entity models build plugin", () => {
	it("bundles only the names, with one lazy import per model", () => {
		const index = load("virtual:entity-models") as string;
		const names = Object.keys(models);
		expect(index.length).toBeLessThan(80_000);
		expect(index.match(/import\(/g)).toHaveLength(names.length);
		expect(index).not.toContain((models as Record<string, string>).pig.slice(0, 200));
	});

	it("serves each model's data from its own module", () => {
		expect(load("virtual:entity-model/pig")).toBe(
			`export default ${JSON.stringify((models as Record<string, string>).pig)};\n`
		);
		expect(() => load("virtual:entity-model/not_a_mob")).toThrow("Unknown entity model");
	});

	it("names model chunks under entity-models/ and leaves other chunks alone", () => {
		const options = plugin.outputOptions({ chunkFileNames: "[name]-[hash].mjs" });
		expect(options.chunkFileNames({ facadeModuleId: "\0virtual:entity-model/pig" })).toBe(
			"entity-models/[name]-[hash].mjs"
		);
		expect(options.chunkFileNames({ facadeModuleId: "/src/x.ts" })).toBe("[name]-[hash].mjs");
		const site = plugin.outputOptions({ chunkFileNames: "assets/[name]-[hash].js" });
		expect(site.chunkFileNames({ facadeModuleId: "\0virtual:entity-model/pig" })).toBe(
			"assets/entity-models/[name]-[hash].js"
		);
	});
});
