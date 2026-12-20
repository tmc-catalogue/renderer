import { describe, expect, it, vi } from "vitest";
import { initNucleation } from "./nucleationWasm";

describe("initNucleation", () => {
	it("loads nucleation's own .wasm file and never fetches the inlined copy", async () => {
		const init = vi.fn(async () => ({}));
		const inline = vi.fn(async () => "data:application/wasm;base64,AA==");
		expect(await initNucleation(init, inline)).toBe("file");
		expect(init).toHaveBeenCalledWith();
		expect(inline).not.toHaveBeenCalled();
	});

	it("passes a configured URL through", async () => {
		const init = vi.fn(async () => ({}));
		await initNucleation(init, async () => "", "/static/nucleation_bg.wasm");
		expect(init).toHaveBeenCalledWith({ module_or_path: "/static/nucleation_bg.wasm" });
	});

	it("falls back to the inlined copy when the file fails", async () => {
		const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
		const init = vi
			.fn<(input?: unknown) => Promise<unknown>>()
			.mockRejectedValueOnce(new WebAssembly.CompileError("not wasm"))
			.mockResolvedValueOnce({});
		const inline = vi.fn(async () => "data:application/wasm;base64,AA==");
		expect(await initNucleation(init, inline)).toBe("inline");
		expect(init).toHaveBeenLastCalledWith("data:application/wasm;base64,AA==");
		warn.mockRestore();
	});

	it("uses only the inlined copy when told to", async () => {
		const init = vi.fn(async () => ({}));
		const inline = vi.fn(async () => "data:x");
		expect(await initNucleation(init, inline, false)).toBe("inline");
		expect(init).toHaveBeenCalledTimes(1);
		expect(init).toHaveBeenCalledWith("data:x");
	});
});
