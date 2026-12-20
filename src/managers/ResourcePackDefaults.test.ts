import { afterEach, describe, expect, it, vi } from "vitest";
import { ResourcePackManager } from "./ResourcePackManager";

afterEach(() => vi.restoreAllMocks());

function manager() {
	vi.spyOn(ResourcePackManager.prototype as any, "initDB").mockResolvedValue(undefined);
	const packs = new ResourcePackManager({ enableUI: false });
	const loaded: Array<{ name?: string; options: unknown }> = [];
	vi.spyOn(packs, "loadPackFromBlob").mockImplementation(async (_blob, name, options = {}) => {
		loaded.push({ name, options });
		return name ?? "";
	});
	return { packs, loaded };
}

describe("default resource packs", () => {
	it("adds a pack stack in one pass, with the top packs' priorities", async () => {
		const { packs, loaded } = manager();
		let release!: () => void;
		const gate = new Promise<void>((resolve) => (release = resolve));
		const started: string[] = [];
		const slow = (name: string) => async () => {
			started.push(name);
			await gate;
			return new Blob([name]);
		};
		const pending = packs.getResourcePackBlobs({
			vanillaPack: slow("vanilla"),
			"Redstone Tweaks": { load: slow("tweaks"), priority: -1 },
		});
		await new Promise((resolve) => setTimeout(resolve, 0));
		// Both downloads run at once rather than one after the other.
		expect(started).toEqual(["vanilla", "tweaks"]);
		release();
		await pending;
		expect(loaded).toEqual([
			{ name: "vanillaPack", options: {} },
			{ name: "Redstone Tweaks", options: { priority: -1 } },
		]);
	});

	it("reports a failed download and still adds the others", async () => {
		const { packs, loaded } = manager();
		const log = vi.spyOn(console, "error").mockImplementation(() => {});
		await packs.getResourcePackBlobs({
			broken: () => Promise.reject(new Error("offline")),
			vanillaPack: async () => new Blob(["v"]),
		});
		expect(loaded.map((pack) => pack.name)).toEqual(["vanillaPack"]);
		expect(log).toHaveBeenCalledWith("Failed to fetch default pack broken:", expect.any(Error));
	});
});
