import { afterEach, describe, expect, it, vi } from "vitest";
import * as THREE from "three";
import { GpuMeshBuilder } from "./GpuMeshBuilder";
import { buildRecordTables } from "./RecordRenderer";

describe("GPU template encoding", () => {
	it("preserves mixed face materials and handles non-indexed geometry", () => {
		const positions = new Float32Array([
			-0.5, -0.5, 0.5, 0.5, -0.5, 0.5, 0.5, 0.5, 0.5, -0.5, 0.5, 0.5,
		]);
		const normals = new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1]);
		const uvs = new Float32Array([0, 0, 1, 0, 1, 1, 0, 1]);
		const builder = new GpuMeshBuilder();
		const result = (builder as any).buildTemplateBuffers([
			{
				index: 1,
				category: "solid",
				occlusionFlags: 63,
				geometries: [
					{
						positions,
						normals,
						uvs,
						indices: new Uint16Array([0, 1, 2, 0, 2, 3]),
						materialIndex: 0,
					},
					{
						positions: positions.slice(0, 9),
						normals: normals.slice(0, 9),
						uvs: uvs.slice(0, 6),
						indices: null,
						materialIndex: 2,
					},
				],
			},
		]);
		expect(result.tplTriMat).toEqual([0, 0, 2]);
		expect(result.tplIdx).toEqual([0, 1, 2, 0, 2, 3, 4, 5, 6]);
		expect(result.tplCull).toEqual([4, 4, 4]);
		expect(result.nSlots).toBe(3);
		expect(result.quadStart.get(0)).toEqual([0, 1, 2, 3]);
		expect(result.quadStart.has(1)).toBe(false);
		const tables = buildRecordTables(
			result.tplPos,
			result.tplNrm,
			result.tplUv,
			result.tplIdx,
			result.desc,
			result.desc2,
			1
		);
		expect(tables.rows).toBe(3);
		expect(Array.from(tables.rowCorners)).toEqual([0, 1, 2, 0, 0, 2, 3, 0, 4, 5, 6, 0]);
	});

	it("keeps opaque neighbor flags distinct from actual pure-fluid identity", () => {
		const builder = new GpuMeshBuilder();
		const result = (builder as any).buildTemplateBuffers([
			{ index: 1, category: "solid", occlusionFlags: 15, geometries: [] },
			{ index: 2, category: "cutout", occlusionFlags: 0, geometries: [] },
			{ index: 3, category: "water", occlusionFlags: 0, fluid: "water", geometries: [] },
			{ index: 4, category: "solid", occlusionFlags: 63, fluid: "lava", geometries: [] },
		]);
		expect([1, 2, 3, 4].map((i) => result.desc[i * 4 + 3])).toEqual([15, 0, 64, 191]);
	});

	it("keeps triangles that extend beyond a neighboring block's face", () => {
		const normals = new Float32Array([1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0]);
		const positions = new Float32Array([0.5, 0, 0, 0.5, 0.5, 0, 0.5, 0, 0.5, 0.5, 0.75, 0.5]);
		const builder = new GpuMeshBuilder();
		const result = (builder as any).buildTemplateBuffers([
			{
				index: 1,
				category: "solid",
				occlusionFlags: 0,
				geometries: [
					{
						positions,
						normals,
						uvs: new Float32Array(8),
						indices: new Uint16Array([0, 1, 2, 0, 2, 3]),
						materialIndex: 0,
					},
				],
			},
		]);
		expect(result.tplCull).toEqual([0, 255]);
	});

	it("does not cull an upper slab's recessed bottom face at the cell center", () => {
		const builder = new GpuMeshBuilder();
		const result = (builder as any).buildTemplateBuffers([
			{
				index: 1,
				category: "solid",
				occlusionFlags: 0,
				geometries: [
					{
						positions: new Float32Array([-0.5, 0, -0.5, 0.5, 0, -0.5, 0.5, 0, 0.5]),
						normals: new Float32Array([0, -1, 0, 0, -1, 0, 0, -1, 0]),
						uvs: new Float32Array(6),
						indices: null,
						materialIndex: 0,
					},
				],
			},
		]);
		expect(result.tplCull).toEqual([255]);
	});

	it.each([8, 10, 16])(
		"uses the available %i-buffer adapter limit and retains GPU emission",
		async (limit) => {
			const compileCodes: string[] = [];
			const device = {
				createShaderModule: vi.fn(({ code }) => {
					compileCodes.push(code);
					return { getCompilationInfo: async () => ({ messages: [] }) };
				}),
				createComputePipelineAsync: vi.fn(async () => ({})),
				destroy: vi.fn(),
				lost: new Promise(() => {}),
			};
			const requestDevice = vi.fn(async () => device);
			vi.stubGlobal("navigator", {
				gpu: {
					requestAdapter: async () => ({
						limits: {
							maxStorageBuffersPerShaderStage: limit,
							maxStorageBufferBindingSize: 1024,
							maxBufferSize: 1024,
						},
						requestDevice,
					}),
				},
			});
			const builder = new GpuMeshBuilder();
			try {
				expect(await builder.init()).toBe(true);
				expect(requestDevice).toHaveBeenCalledWith({
					requiredLimits: {
						maxStorageBuffersPerShaderStage: limit === 16 ? 16 : 8,
						maxStorageBufferBindingSize: 1024,
						maxBufferSize: 1024,
					},
				});
				expect(compileCodes.map((code) => code.match(/var<storage/g)?.length)).toEqual(
					limit === 16 ? [8, 16] : [8]
				);
				if (limit < 16) {
					const material = new THREE.MeshBasicMaterial();
					const stream = {
						sx: 1,
						sy: 1,
						sz: 1,
						tables: {
							rowCorners: new Uint32Array([0, 1, 2, 0]),
							rows: 1,
							tplPos: new Float32Array(12),
							tplNrm: new Float32Array(12),
							tplUv: new Float32Array(12),
							verts: 3,
						},
						perCategory: [
							{ category: "solid", tris: 1, records: new Uint32Array([0, 0]), material },
						],
					};
					const emit = vi
						.spyOn(builder, "buildRecordMeshes")
						.mockResolvedValue({ meshes: [], stream });
					const palette = [{ index: 1, category: "solid", occlusionFlags: 0, geometries: [] }];
					const grid = new Uint32Array([1]);
					const lookup = () => [material];
					const [mesh] = await builder.buildMeshes(grid, 1, 1, 1, palette, lookup);
					expect(emit).toHaveBeenCalledWith(grid, 1, 1, 1, palette, lookup, false);
					expect(mesh.geometry.getAttribute("position").count).toBe(3);
					expect(mesh.material).toBe(material);
					mesh.geometry.dispose();
				}
			} finally {
				builder.dispose();
				vi.unstubAllGlobals();
			}
			expect(device.destroy).toHaveBeenCalledOnce();
		}
	);
});

describe("GPU record readback", () => {
	afterEach(() => {
		vi.unstubAllGlobals();
	});

	const triangle = (materialIndex: number) => ({
		materialIndex,
		positions: [0, 0, 0, 0, 1, 0, 1, 0, 0],
		normals: new Float32Array(9),
		uvs: new Float32Array(6),
		indices: null,
	});
	const palette = [
		{ index: 1, category: "cutout", occlusionFlags: 0, geometries: [triangle(0)] },
		{ index: 2, category: "solid", occlusionFlags: 0, geometries: [triangle(0), triangle(2)] },
	];
	const cutout = new THREE.MeshBasicMaterial({ alphaTest: 0.5 });
	const solid = new THREE.MeshBasicMaterial();
	const other = new THREE.MeshBasicMaterial();

	// Supply shader results in map order. Invalidate each mapped view at unmap so
	// returning records backed by a staging buffer would corrupt the result.
	function recordDevice(reads: (number[] | Error)[]) {
		vi.stubGlobal("GPUBufferUsage", {
			STORAGE: 1,
			COPY_SRC: 2,
			COPY_DST: 4,
			MAP_READ: 8,
			UNIFORM: 16,
		});
		vi.stubGlobal("GPUMapMode", { READ: 1 });
		const scopes: GPUErrorFilter[] = [];
		const getMappedRange = vi.fn();
		const createBuffer = vi.fn(({ size }: GPUBufferDescriptor) => {
			const mapped = new Uint32Array(size / 4);
			return {
				size,
				mapAsync: async () => {
					await Promise.resolve();
					expect(scopes).toEqual([]);
					const next = reads.shift();
					if (next instanceof Error) throw next;
					if (!next) throw new Error("Unexpected GPU read");
					mapped.set(next);
				},
				getMappedRange: () => {
					getMappedRange();
					return mapped.buffer;
				},
				unmap: () => mapped.fill(0),
				destroy: vi.fn(),
			};
		});
		const copy = vi.fn();
		const dispatch = vi.fn();
		const queue = { writeBuffer: vi.fn(), submit: vi.fn() };
		const limits = {
			maxBufferSize: 2048,
			maxStorageBufferBindingSize: 1024,
			maxComputeWorkgroupsPerDimension: 65535,
		};
		const scopeError = vi.fn(
			(_filter: GPUErrorFilter, _submission: number): GPUError | null => null
		);
		const device = {
			limits,
			pushErrorScope: (filter: GPUErrorFilter) => scopes.push(filter),
			popErrorScope: async () => {
				const filter = scopes.pop();
				if (!filter) throw new Error("Unbalanced error scopes");
				return scopeError(filter, queue.submit.mock.calls.length);
			},
			queue,
			createBuffer,
			createBindGroup: vi.fn(),
			createCommandEncoder: () => ({
				clearBuffer: vi.fn(),
				beginComputePass: () => ({
					setPipeline: vi.fn(),
					setBindGroup: vi.fn(),
					dispatchWorkgroups: dispatch,
					end: vi.fn(),
				}),
				copyBufferToBuffer: copy,
				finish: vi.fn(),
			}),
		};
		const builder = new GpuMeshBuilder();
		Object.assign(builder, { device, recordPipeline: { getBindGroupLayout: vi.fn() } });
		const grid = new Uint32Array(33);
		grid[0] = 1;
		grid[1] = grid[32] = 2;
		const build = () =>
			builder.buildRecordMeshes(
				grid,
				1,
				33,
				1,
				palette,
				(name) => (name === "cutout" ? [cutout] : [solid, solid, other]),
				false
			);
		const checkCleanup = () => {
			expect(scopes).toEqual([]);
			for (const buffer of createBuffer.mock.results)
				expect(buffer.value.destroy).toHaveBeenCalledOnce();
		};
		return { build, copy, dispatch, queue, checkCleanup, limits, scopeError, getMappedRange };
	}

	it("uses one count per slab and one owned copy per nonempty category", async () => {
		const { build, copy, dispatch, queue, checkCleanup } = recordDevice([
			[0, 1, 0, 1, 0, 0, 0, 1],
			[0, 0],
			[1, 1, 1, 2],
			[], // empty middle slab
			[0, 0, 0, 1, 0, 0, 0, 1],
			[32, 1, 32, 2],
		]);
		const { stream } = await build();
		expect(stream?.perCategory.map((r) => [r.y0, r.h, r.material, ...r.records])).toEqual([
			[0, 16, cutout, 0, 0],
			[0, 16, solid, 1, 1],
			[0, 16, other, 1, 2],
			[32, 1, solid, 32, 1],
			[32, 1, other, 32, 2],
		]);
		expect(dispatch).toHaveBeenCalledTimes(5);
		expect(queue.submit).toHaveBeenCalledTimes(6);
		expect(copy.mock.calls.map((args) => [args[1], args[4]])).toEqual([
			[0, 256],
			[0, 8],
			[8, 16],
			[0, 256],
			[0, 256],
			[0, 16],
		]);
		checkCleanup();
		expect(queue.writeBuffer).toHaveBeenCalledWith(
			expect.anything(),
			0,
			new Uint32Array([0, 0, 0, 0, 0, 1, 2, 2])
		);
	});

	it.each([
		["validation", 3], // Second slab count would reuse stale counters.
		["out-of-memory", 2], // First slab emission would return zero-filled records.
	] as const)(
		"rejects %s errors even when the staging map succeeds",
		async (filter, submission) => {
			const { build, scopeError, getMappedRange, checkCleanup } = recordDevice([
				[0, 1],
				[0, 0],
				[0, 1],
			]);
			scopeError.mockImplementation((scope, n) =>
				scope === filter && n === submission ? { message: "invalid GPU data" } : null
			);
			await expect(build()).rejects.toThrow("invalid GPU data");
			expect(getMappedRange).toHaveBeenCalledTimes(submission - 1);
			checkCleanup();
		}
	);

	it.each(["maxBufferSize", "maxStorageBufferBindingSize"] as const)(
		"rejects oversized record output before emission for %s",
		async (limit) => {
			const { build, limits, dispatch, checkCleanup } = recordDevice([[0, 33]]);
			limits[limit] = 256;
			await expect(build()).rejects.toThrow("264 bytes");
			expect(dispatch).toHaveBeenCalledOnce();
			checkCleanup();
		}
	);

	it("rejects unsupported dispatch dimensions before uploading", async () => {
		const { build, limits, queue } = recordDevice([]);
		limits.maxComputeWorkgroupsPerDimension = 3;
		await expect(build()).rejects.toThrow("workgroup limit");
		expect(queue.writeBuffer).not.toHaveBeenCalled();
	});

	it("releases all inputs, outputs and staging buffers if mapping records fails", async () => {
		const { build, checkCleanup } = recordDevice([[0, 1], new Error("device lost")]);
		await expect(build()).rejects.toThrow("device lost");
		checkCleanup();
	});

	it("releases partially uploaded inputs on failure", async () => {
		const { build, queue, checkCleanup } = recordDevice([]);
		queue.writeBuffer.mockImplementationOnce(() => {
			throw new Error("upload failed");
		});
		await expect(build()).rejects.toThrow("upload failed");
		checkCleanup();
	});
});
