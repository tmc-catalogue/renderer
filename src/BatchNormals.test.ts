import * as THREE from "three";
import { describe, expect, it, vi } from "vitest";
import { SchematicExporter } from "./export/SchematicExporter";
import { WorldMeshBuilder } from "./WorldMeshBuilder";

vi.mock("./workers/MeshBuilder.worker?worker&inline", () => ({ default: class {} }));
vi.mock("./workers/MeshBuilderWasm.worker?worker&inline", () => ({ default: class {} }));

const webgl = { isWebGLRenderer: true };
const axisNormals = () => new Int8Array([127, 0, 0, 0, -127, 0, 0, 0, 127]);
const floatNormals = (bytes: Int8Array) => Float32Array.from(bytes, (v) => v / 127);

function batchMesh(renderer: unknown, normals: Int8Array | Float32Array, materials = [0]) {
	// Exercise the worker result boundary with actual Three.js geometry and materials.
	const builder: WorldMeshBuilder = Object.assign(Object.create(WorldMeshBuilder.prototype), {
		schematicRenderer: { renderManager: { renderer } },
		paletteCache: {
			globalMaterials: [new THREE.MeshBasicMaterial(), new THREE.MeshBasicMaterial()],
		},
	});
	const mesh = {
		category: "solid",
		positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 1]),
		normals,
		indices: new Uint16Array([0, 1, 2, 1, 2, 0, 2, 0, 1, 0, 2, 1].slice(0, materials.length * 3)),
		groups: materials.map((materialIndex, i) => ({ materialIndex, start: i * 3, count: 3 })),
	};
	return builder["createMeshesFromBatchResult"]({ meshes: [mesh] })[0];
}

describe("batched mesh normals", () => {
	it.each([[0], [1, 0], [1, 0, 1, 0]].map((materials) => ({ materials })))(
		"reuses exact WebGL bytes with material groups $materials",
		({ materials }) => {
			const bytes = axisNormals();
			const geometry = batchMesh(webgl, bytes, materials).geometry;
			const reference = batchMesh(webgl, floatNormals(bytes), materials).geometry;
			const normal = geometry.getAttribute("normal");
			expect(normal.array).toBe(bytes);
			expect(normal.normalized).toBe(true);
			expect(normal.array.byteLength * 4).toBe(reference.attributes.normal.array.byteLength);
			for (let i = 0; i < normal.count; i++) {
				expect(new THREE.Vector3().fromBufferAttribute(normal, i)).toEqual(
					new THREE.Vector3().fromBufferAttribute(reference.attributes.normal, i)
				);
			}
			expect(geometry.index?.array).toEqual(reference.index?.array);
			expect(geometry.groups).toEqual(reference.groups);
		}
	);

	it.each([-128, -126, 1, 90])("preserves Float32 decoding for a trailing %i", (value) => {
		const bytes = axisNormals();
		bytes[bytes.length - 1] = value;
		const normal = batchMesh(webgl, bytes).geometry.getAttribute("normal");
		expect(normal.normalized).toBe(false);
		expect(normal.array).toEqual(floatNormals(bytes));
	});

	it.each([undefined, {}, { isWebGPURenderer: true }])(
		"keeps Float32 without confirmed WebGL (%j)",
		(renderer) => {
			const bytes = axisNormals();
			const normal = batchMesh(renderer, bytes).geometry.getAttribute("normal");
			expect(normal.normalized).toBe(false);
			expect(normal.array).toEqual(floatNormals(bytes));
		}
	);

	it.each(["default", "recompute"] as const)(
		"exports identical GLB bytes with %s normals",
		async (normalMode) => {
			const exporter = new SchematicExporter();
			async function exportBytes(mesh: THREE.Mesh) {
				const result = await exporter.export(mesh, { format: "glb", normalMode });
				exporter.revokeUrl(result);
				return new Uint8Array(await (result.data as Blob).arrayBuffer());
			}
			const packed = batchMesh(webgl, axisNormals());
			const reference = batchMesh(webgl, floatNormals(axisNormals()));
			const result = await exportBytes(packed);
			expect(new TextDecoder().decode(result.subarray(0, 4))).toBe("glTF");
			expect(result).toEqual(await exportBytes(reference));
			expect(packed.geometry.attributes.normal.array).toEqual(axisNormals());
			expect(packed.geometry.attributes.normal.normalized).toBe(true);
		}
	);
});
