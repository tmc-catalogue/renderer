// Run against a production site build. Playwright and pngjs are external audit tools.
const { chromium } = require("playwright");
const { PNG } = require("pngjs");
const express = require("express");
const fs = require("node:fs");
const path = require("node:path");
const out = process.argv[2],
	base = process.argv[3];
if (!out || (base && path.resolve(base) === path.resolve(out)))
	throw Error("Supply a fresh output directory and optional reference directory");
fs.mkdirSync(path.dirname(out), { recursive: true });
fs.mkdirSync(out);
const referenceRows = base
	? fs.readFileSync(path.join(base, "results.jsonl"), "utf8").trim().split("\n").map(JSON.parse)
	: [];
const fixtures = process.env.BOOT_ONLY
	? []
	: (
			process.env.CASES ||
			"best_earlygame_carpet_duper,cubes_64x48x64,stress_64x48x64,stress_128x64x128,glass-portals,water_test,entity-gallery,26.3-compatibility,Collection,reserved-region-layer-gap"
		).split(",");
const runs = Number(process.env.RUNS ?? 3);
const app = express();
app.use((req, res, next) => {
	res.set("Cross-Origin-Opener-Policy", "same-origin");
	res.set("Cross-Origin-Embedder-Policy", "credentialless");
	next();
});
app.use("/schematics", express.static("test/fixtures"));
app.use(express.static(process.env.SITE || "dist-site", { maxAge: 3600000 }));
const server = app.listen(0, "127.0.0.1");
const record = (row) => {
	fs.appendFileSync(path.join(out, "results.jsonl"), JSON.stringify(row) + "\n");
	console.log(JSON.stringify(row));
};
function install({ probePalette, animate, normals }) {
	const v = window.__viewer,
		r = v.raw,
		rm = r.renderManager,
		sm = r.schematicManager;
	if (animate) {
		// Enable both the scheduler and the flag read when creating new surface materials.
		r.options.enableAnimatedTextures = r.enableAnimatedTextures = true;
	}
	const camera = r.cameraManager.activeCamera.camera;
	const now = () => performance.now(),
		heap = () => performance.memory.usedJSHeapSize / 1048576;
	const proto = Object.getPrototypeOf(sm.getAllSchematics()[0]);
	let times = {},
		frames = 0,
		start,
		preview,
		peak = 0;
	const sample = () => {
		peak = Math.max(peak, heap());
	};
	function trace(obj, names) {
		for (const name of names.split(" ")) {
			const fn = obj[name];
			if (!fn) throw Error("missing instrument " + name);
			obj[name] = function (...args) {
				const t = now();
				const end = () => {
					times[name] = (times[name] || 0) + now() - t;
					sample();
				};
				const ret = fn.apply(this, args);
				if (ret?.then) return ret.finally(end);
				end();
				return ret;
			};
		}
	}
	trace(sm, "parseSchematic");
	trace(
		proto,
		"getGpuMeshBuilder buildSchematicMeshes extractGpuGrid buildTransparentSurfaces buildFluidSurface computeChunkAprons buildSurfaceSections"
	);
	trace(r.worldMeshBuilder, "precomputePaletteGeometries processChunksBatched");
	if (probePalette) {
		const post = Worker.prototype.postMessage;
		Worker.prototype.postMessage = function (...args) {
			if (args[0]?.type !== "updatePalette") return post.apply(this, args);
			const t = now();
			const result = post.apply(this, args);
			times.palettePosts = (times.palettePosts || 0) + 1;
			times.palettePostMs = (times.palettePostMs || 0) + now() - t;
			let bytes = 0;
			for (const block of args[0].paletteData)
				for (const part of block.geometries)
					for (const value of Object.values(part))
						if (ArrayBuffer.isView(value)) bytes += value.byteLength;
			times.paletteBytes = (times.paletteBytes || 0) + bytes;
			return result;
		};
	}
	if (window.GPUBuffer) trace(GPUBuffer.prototype, "mapAsync");
	const render = rm.render.bind(rm);
	rm.render = () => {
		frames++;
		render();
	};
	r.eventEmitter.on("meshesPreview", () => {
		preview = now() - start;
	});
	function aim(a = 0, d = 1) {
		const box = v.worldBounds(false),
			center = box.getCenter(new THREE.Vector3());
		const radius = Math.max(2, box.getSize(new THREE.Vector3()).length()) * d;
		camera.position
			.set(Math.cos(a + 0.74), 0.64, Math.sin(a + 0.74))
			.normalize()
			.multiplyScalar(radius)
			.add(center);
		camera.up.set(0, 1, 0);
		camera.near = 0.05;
		camera.far = Math.max(2048, radius * 4);
		camera.lookAt(center);
		camera.updateProjectionMatrix();
		camera.updateMatrixWorld(true);
	}
	function draw() {
		const info = rm.renderer.info;
		info.autoReset = false;
		info.reset();
		rm.render();
		info.autoReset = true;
		return { calls: info.render.calls, tris: info.render.triangles, ...info.memory };
	}
	const tick = () => new Promise((resolve) => requestAnimationFrame(resolve));
	window.audit = async ({ name, measureFrames, idle, edit, layers, geometryOnly }) => {
		times = {};
		peak = heap();
		start = now();
		preview = null;
		const timer = setInterval(sample, 10);
		await v.load("schematics/" + name + ".litematic");
		const loaded = now() - start;
		const so = sm.getAllSchematics()[0];
		if (!so?.hasBuiltMeshes || sm.schematics.size !== 1) throw Error("load failed");
		const loadTimes = times;
		times = {};
		r.suspend();
		aim();
		const stats = draw();
		const submitted = now() - start;
		const cv = r.canvas;
		// Force a presentation fence with a one-pixel read, using the original reference setup.
		const ctx = document.createElement("canvas").getContext("2d");
		ctx.drawImage(cv, 0, 0);
		ctx.getImageData(0, 0, 1, 1);
		const row = {
			animated: !!r.enableAnimatedTextures,
			loaded,
			preview,
			submitted,
			complete: now() - start,
			...loadTimes,
			...stats,
			gpu: so.gpuBuilt,
			wasmPool: r.worldMeshBuilder.isUsingWasmMeshBuilder(),
			workers: r.worldMeshBuilder.workers.length,
			regions: so.schematicWrapper.get_region_names().length,
		};
		let opaqueSortBytes = 0;
		let meshes = 0,
			records = 0,
			bytes = 0;
		const arrays = new Set();
		so.group.traverseVisible((o) => {
			if (!o.isMesh && !o.isPoints) return;
			meshes++;
			if (o.userData.surfaceMesh && !o.material.transparent && o.geometry.index) {
				const index = o.geometry.index;
				// Old always-resident sort state: base indices, order, scratch and float depths.
				opaqueSortBytes += index.array.byteLength + (index.count / 6) * 12;
			}
			records += o.userData.recordDrawn || 0;
			for (const attr of [
				...Object.values(o.geometry.attributes),
				o.geometry.index,
				o.instanceMatrix,
			])
				if (attr?.array) arrays.add(attr.array);
			for (const m of [o.material].flat())
				for (const u of Object.values(m.uniforms || {}))
					if (u.value?.isTexture && u.value.image?.data?.byteLength) arrays.add(u.value.image.data);
		});
		for (const a of arrays) bytes += a.byteLength;
		if (name === "bubbles" && !so.bubbleMesh) throw Error("missing bubbles");
		if (!meshes) throw Error("empty " + name);
		const backing = [...new Set([...arrays].map((a) => a.buffer))].reduce(
			(total, b) => total + b.byteLength,
			0
		);
		Object.assign(row, { meshes, records, bytes, backing, opaqueSortBytes });
		sample();
		clearInterval(timer);
		row.peak = peak;
		if (measureFrames) {
			const samples = [],
				cpu = [];
			let last;
			for (let i = -8; i <= 48; i++) {
				const t = await tick();
				if (i > 0) samples.push(t - last);
				last = t;
				aim(i / 48);
				const t0 = now();
				rm.render();
				if (i > 0) cpu.push(now() - t0);
			}
			row.fps = 48000 / samples.reduce((a, b) => a + b);
			samples.sort((a, b) => a - b);
			cpu.sort((a, b) => a - b);
			Object.assign(row, {
				p50: samples[23],
				p95: samples[45],
				p99: samples[47],
				submit50: cpu[23],
			});
		}
		aim();
		const t0 = now();
		let picked;
		if (!geometryOnly)
			for (let i = 0; i < 16; i++)
				picked = v.pickBlock(cv.clientWidth / 2 + i, cv.clientHeight / 2) || picked;
		row.pick16 = now() - t0;
		if (edit && !picked) throw Error("Expected editable block in " + name);
		if (edit && picked) {
			let t = now();
			await v.replaceBlockAt(picked.position, "minecraft:gold_block");
			draw();
			row.edit = now() - t;
			row.editGpu = !!v.displayedSchematic.gpuBuilt;
			t = now();
			await v.undoReplace();
			draw();
			row.undo = now() - t;
			row.undoGpu = !!v.displayedSchematic.gpuBuilt;
		}
		if (layers) {
			const { min, max } = v.getLayerRange();
			const top = Math.floor((min + max) / 2);
			for (const [key, view] of [
				["layer", { top }],
				["next", { top: top + 1 }],
				["single", { top, single: true }],
				["reset", null],
			]) {
				const t = now();
				await v.setLayerView(view);
				draw();
				row[key] = now() - t;
				row[key + "Gpu"] = !!v.displayedSchematic.gpuBuilt;
			}
		}
		r.resume();
		if (idle) {
			await new Promise((done) => setTimeout(done, 1250));
			frames = 0;
			await new Promise((done) => setTimeout(done, 1000));
			row.idle = frames;
			row.animations = [
				...r.cubane.getAssetLoader().animatedTextureManager.animatedTextures.keys(),
			];
		}
		row.heap = heap();
		if (normals) {
			let total = 0,
				cardinal = 0;
			so.group.traverseVisible((o) => {
				if (!o.name.startsWith("batched_")) return;
				const n = o.geometry.attributes.normal?.array;
				if (!n) return;
				total += n.byteLength;
				if (n.every((x) => x === 0 || Math.abs(x) === 1)) cardinal += n.byteLength;
			});
			Object.assign(row, { normalBytes: total, cardinalBytes: cardinal });
		}
		return row;
	};
	// Optional geometry diagnostic outside all measured windows. Compare expanded
	// template corners in cell order, independent of GPU atomic record order.
	window.geometryDigest = async () => {
		const entries = [];
		v.displayedSchematic.group.traverseVisible((o) => {
			if (!o.isMesh) return;
			const raw = o.material?.uniforms;
			const n = o.userData.recordDrawn;
			let arrays;
			if (n) {
				const rec = raw.uRecords.value.image.data,
					corners = raw.uRows.value.image.data;
				const order = new Uint32Array(n);
				for (let i = 0; i < n; i++) order[i] = i;
				order.sort((a, b) => rec[2 * a] - rec[2 * b]);
				const decoded = new Uint32Array(n * 5);
				for (let i = 0; i < n; i++) {
					const j = order[i] * 2,
						off = rec[j + 1] * 4;
					decoded[5 * i] = rec[j];
					for (let k = 0; k < 4; k++) decoded[5 * i + 1 + k] = corners[off + k];
				}
				arrays = [
					decoded,
					raw.uPos.value.image.data,
					raw.uUv.value.image.data,
					raw.uNrm.value.image.data,
				];
			} else {
				arrays = [...Object.values(o.geometry.attributes), o.geometry.index, o.instanceMatrix]
					.filter(Boolean)
					.map((a) => {
						// Compare decoded vertex data, allowing lossless storage changes.
						if (a === o.geometry.attributes.normal && a.normalized && a.array instanceof Int8Array)
							return Float32Array.from(a.array, (x) => Math.max(-1, x / 127));
						return a.array;
					});
			}
			entries.push({ type: n ? "record" : o.userData.surfaceMesh ? "surface" : "other", arrays });
		});
		const hash = async (bytes) =>
			Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)), (b) =>
				b.toString(16).padStart(2, "0")
			).join("");
		const result = {};
		for (const type of ["record", "surface", "other"]) {
			const digests = [];
			for (const e of entries)
				if (e.type === type) digests.push(...(await Promise.all(e.arrays.map(hash))));
			result[type + "Parts"] = digests;
			result[type] = await hash(new TextEncoder().encode(digests.join("")));
		}
		return result;
	};
	window.capture = async (kind) => {
		r.suspend();
		if (kind === "slice") {
			const { min, max } = v.getLayerRange();
			await v.setLayerView({ top: Math.floor((min + max) / 2) });
		}
		const ms = kind === "later" ? 1750 : 500;
		const original = performance.now,
			date = Date.now;
		try {
			performance.now = () => ms;
			Date.now = () => 100000 + ms;
			for (const t of r.cubane.getAssetLoader().animatedTextureManager.animatedTextures.values())
				t.startedAt = 100000;
			r.cubane.updateAnimations();
			aim(kind === "near" ? 1.5 : 0, kind === "far" ? 1.9 : kind === "near" ? 0.62 : 1);
			// The interactive grid normally follows controls on the next animation frame.
			// Synchronize it explicitly while suspended. The first draw also settles dynamic
			// index uploads before reading pixels from the second draw.
			v.grid?.update(camera, v.worldBounds(false).getCenter(new THREE.Vector3()));
			draw();
			const stats = draw();
			if (kind === "export") {
				const blob = await v.screenshot({ width: 800, height: 600, transparent: true });
				const reader = new FileReader();
				reader.readAsDataURL(blob);
				await new Promise((done) => (reader.onload = done));
				return { png: reader.result, stats };
			}
			return { png: r.canvas.toDataURL(), stats };
		} finally {
			performance.now = original;
			Date.now = date;
		}
	};
	return {
		mode: v.activeMode,
		webgpu: rm.isWebGPU,
		width: r.canvas.width,
		height: r.canvas.height,
	};
}
async function main() {
	if (fixtures.includes("bubbles")) {
		const { default: init, SchematicWrapper } = await import("nucleation");
		await init();
		const wrapper = new SchematicWrapper();
		for (let x = 0; x < 6; x++) {
			wrapper.set_block_from_string(
				x,
				0,
				0,
				x < 3 ? "minecraft:soul_sand" : "minecraft:magma_block"
			);
			for (let y = 1; y <= 4; y++)
				wrapper.set_block_from_string(x, y, 0, "minecraft:bubble_column[drag=" + (x >= 3) + "]");
		}
		const data = Buffer.from(wrapper.to_litematic());
		wrapper.free();
		app.get("/schematics/bubbles.litematic", (_, res) => res.send(data));
	}
	const browser = await chromium.launch({
		channel: "chrome",
		args: ["--enable-gpu", "--enable-precise-memory-info"],
	});
	try {
		for (const mode of (process.env.MODES || "gpu,cpu").split(",")) {
			for (let cycle = 0; cycle < Number(process.env.CYCLES || 1); cycle++) {
				const context = await browser.newContext({
					viewport: { width: 800, height: 600 },
					deviceScaleFactor: 1,
				});
				const page = await context.newPage();
				const cdp = await context.newCDPSession(page);
				page.on("pageerror", (e) => {
					console.error(e);
					process.exitCode = 1;
				});
				page.on("console", (msg) => {
					if (
						msg.type() === "error" ||
						/falling back|failed|PhaseTiming|GpuMeshBuilder|FluidMesh|WASM Worker|atlas.*ms|textures in|walked models|cache with|initialization failed/i.test(
							msg.text()
						)
					)
						fs.appendFileSync(path.join(out, "browser.log"), msg.text() + "\n");
				});
				if (mode === "cpu")
					await page.addInitScript(() => {
						delete Navigator.prototype.gpu;
					});
				for (let pass = 0; pass < Number(process.env.BOOTS || 2); pass++) {
					await page.goto(
						"http://127.0.0.1:" +
							server.address().port +
							"/viewer.html?url=schematics/best_earlygame_carpet_duper.litematic"
					);
					await page.waitForFunction(
						() => window.__viewer?.source?.hasBuiltMeshes,
						{},
						{ timeout: 60000 }
					);
					record({
						mode,
						pass,
						chrome: browser.version(),
						...(await page.evaluate(() => {
							const gl = __viewer.raw.renderManager.renderer.getContext();
							const ext = gl.getExtension("WEBGL_debug_renderer_info");
							return {
								startup: performance.now(),
								workers: __viewer.raw.worldMeshBuilder.workers.length,
								transfer: performance
									.getEntriesByType("resource")
									.reduce((a, b) => a + b.transferSize, 0),
								device: gl.getParameter(ext?.UNMASKED_RENDERER_WEBGL ?? gl.RENDERER),
							};
						})),
					});
				}
				record({
					requested: mode,
					...(await page.evaluate(install, {
						probePalette: !!process.env.PALETTE,
						normals: !!process.env.NORMALS,
						animate: !!process.env.ANIMATE,
					})),
				});
				if (process.env.MIPS) {
					const mips = await page.evaluate(async () => {
						const al = __viewer.raw.cubane.getAssetLoader(),
							atlas = al.textureAtlas.image;
						const measure = [],
							hashes = [];
						for (let i = 0; i < 8; i++) {
							const texture = new THREE.CanvasTexture(atlas);
							const t = performance.now();
							al.configureAtlasMips(texture, atlas, al.textureUVMap);
							if (i > 0) measure.push(performance.now() - t);
							if (i === 7) {
								for (const c of texture.mipmaps) {
									const rgba = c.getContext("2d").getImageData(0, 0, c.width, c.height).data;
									const digest = await crypto.subtle.digest("SHA-256", rgba);
									hashes.push(
										Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join(
											""
										)
									);
								}
							}
							for (const c of texture.mipmaps.slice(1)) c.width = 0;
							texture.dispose();
						}
						return { measure, hashes, tiles: al.textureUVMap.size };
					});
					record({ mode, mips });
					if (base) {
						const other = referenceRows.find((r) => r.mode === mode && r.mips);
						if (!other || JSON.stringify(other.mips.hashes) !== JSON.stringify(mips.hashes))
							throw Error("mip mismatch");
					}
				}
				for (const name of fixtures) {
					const large = name.startsWith("stress_256") || name === "256x";
					for (let i = 0; i <= runs; i++) {
						if (process.env.PROFILE && i === runs) {
							await cdp.send("Profiler.enable");
							await cdp.send("Profiler.start");
						}
						if (process.env.LOSS && i === 0 && mode === "gpu")
							await page.evaluate(() => {
								// Lose the real compute device on the first staging map after navigation.
								const create = GPUDevice.prototype.createBuffer;
								const map = GPUBuffer.prototype.mapAsync;
								const owners = new WeakMap();
								GPUDevice.prototype.createBuffer = function (...args) {
									const buffer = create.apply(this, args);
									owners.set(buffer, this);
									return buffer;
								};
								GPUBuffer.prototype.mapAsync = function (...args) {
									const owner = owners.get(this);
									if (owner) {
										GPUDevice.prototype.createBuffer = create;
										GPUBuffer.prototype.mapAsync = map;
										owner.destroy();
										window.auditDeviceDestroyed = true;
									}
									return map.apply(this, args);
								};
							});
						const row = await page.evaluate((options) => audit(options), {
							name,
							geometryOnly: !!process.env.GEOMETRY_ONLY,
							measureFrames: i > 0 && !process.env.FAST,
							idle: i === runs && (!process.env.FAST || !!process.env.IDLE) && !large,
							edit: name === "best_earlygame_carpet_duper",
							layers: !large && /stress|cubes|glass|reserved|carpet|water|entity/.test(name),
						});
						if (process.env.PROFILE && i === runs) {
							const { profile } = await cdp.send("Profiler.stop");
							fs.writeFileSync(
								path.join(out, mode + "-" + name + ".cpuprofile"),
								JSON.stringify(profile)
							);
						}
						if (
							process.env.LOSS &&
							mode === "gpu" &&
							!(await page.evaluate(() => window.auditDeviceDestroyed))
						)
							throw Error("loss hook was not reached");
						record({ mode, name, i, ...row });
						const prior = referenceRows.find(
							(ref) => ref.mode === mode && ref.name === name && ref.i === i
						);
						if (prior && (prior.records !== row.records || prior.tris !== row.tris)) {
							record({
								submissionMismatch: name,
								mode,
								i,
								old: { records: prior.records, tris: prior.tris },
								current: { records: row.records, tris: row.tris },
							});
							process.exitCode = 1;
						}
						const sparse = name === "reserved-region-layer-gap";
						for (const [field, value] of Object.entries(row)) {
							if (
								field.endsWith("Gpu") &&
								value !== (mode === "gpu" && (!sparse || field === "singleGpu"))
							)
								throw Error("unexpected backend " + name + " " + field);
						}
						if ((mode === "gpu" && !sparse && !(process.env.LOSS && i === 0)) !== !!row.gpu)
							throw Error("unexpected meshing backend " + name);
					}
					if (!process.env.NO_PIXELS && name !== "reserved-region-layer-gap") {
						for (const kind of [
							"full",
							"near",
							"far",
							...(/glass|water|bubbles|26.3/.test(name) ? ["later"] : []),
							...(/carpet|glass|entity/.test(name) ? ["export"] : []),
							...(!large && /stress|cubes|reserved|glass|water|entity/.test(name) ? ["slice"] : []),
						]) {
							const { png, stats } = await page.evaluate((kind) => capture(kind), kind);
							const key = mode + "-" + name + "-" + kind;
							if (process.env.DIGEST && ["full", "slice"].includes(kind)) {
								const { surfaceParts, otherParts, recordParts, ...sums } = await page.evaluate(() =>
									geometryDigest()
								);
								fs.writeFileSync(
									path.join(out, key + ".parts.json"),
									JSON.stringify({ surfaceParts, otherParts, recordParts })
								);
								record({ digest: key, ...sums });
								if (base) {
									const expected = referenceRows.find((row) => row.digest === key);
									if (!expected || Object.keys(sums).some((k) => sums[k] !== expected[k])) {
										record({ geometryMismatch: key });
										process.exitCode = 1;
									}
								}
							}
							const data = Buffer.from(png.split(",")[1], "base64");
							fs.writeFileSync(path.join(out, key + ".png"), data);
							const img = PNG.sync.read(data);
							if (new Set(img.data).size < 12) throw Error("blank " + key);
							fs.writeFileSync(path.join(out, key + ".json"), JSON.stringify(stats));
							if (base) {
								const ref = PNG.sync.read(fs.readFileSync(path.join(base, key + ".png")));
								if (ref.width !== img.width || ref.height !== img.height)
									throw Error("dimensions changed");
								let changed = 0,
									max = 0;
								for (let p = 0; p < img.data.length; p += 4) {
									let d = 0;
									for (let k = 0; k < 4; k++)
										d = Math.max(d, Math.abs(ref.data[p + k] - img.data[p + k]));
									if (d) changed++;
									max = Math.max(d, max);
								}
								const old = JSON.parse(fs.readFileSync(path.join(base, key + ".json")));
								if (changed || stats.calls !== old.calls || stats.tris !== old.tris) {
									record({ key, changed, max, stats, old });
									process.exitCode = 1;
								}
							}
						}
					}
					await page.evaluate(async () => {
						const v = __viewer;
						await v.unload();
						v.raw.renderManager.render();
						v.raw.resume();
						if (v.raw.schematicManager.schematics.size) throw Error("unload");
					});
					await cdp.send("HeapProfiler.collectGarbage");
					record({
						mode,
						unloaded: name,
						...(await page.evaluate(() => ({
							heap: performance.memory.usedJSHeapSize / 1048576,
							...__viewer.raw.renderManager.renderer.info.memory,
						}))),
					});
				}
				await context.close();
			}
		}
	} finally {
		await browser.close();
	}
}
function writeSummary() {
	const rows = fs
		.readFileSync(path.join(out, "results.jsonl"), "utf8")
		.trim()
		.split("\n")
		.map(JSON.parse);
	const summary = {};
	for (const row of rows) {
		if (!(row.i > 0)) continue;
		const stats = (summary[row.mode + " " + row.name] ??= {});
		for (const [key, value] of Object.entries(row)) {
			if (typeof value === "number" && key !== "i") (stats[key] ??= []).push(value);
		}
	}
	for (const stats of Object.values(summary))
		for (const [key, values] of Object.entries(stats)) {
			values.sort((a, b) => a - b);
			const n = values.length;
			stats[key] = {
				n,
				median: (values[Math.floor((n - 1) / 2)] + values[Math.floor(n / 2)]) / 2,
				min: values[0],
				max: values[n - 1],
			};
		}
	fs.writeFileSync(path.join(out, "summary.json"), JSON.stringify(summary, null, 2) + "\n");
}
main()
	.then(writeSummary)
	.finally(() => server.close());
