import { describe, expect, it } from "vitest";
import * as THREE from "three";
import {
	disposeRecordMeshes,
	makeRecordMeshes,
	materializeRecordMeshes,
	quadify,
	splitRecordMaterialRuns,
	type RecordTables,
} from "./RecordRenderer";

const tables: RecordTables = {
	rowCorners: new Uint32Array([0, 1, 2, 0, 0, 2, 3, 0]),
	rows: 2,
	tplPos: new Float32Array(16),
	tplNrm: new Float32Array(16),
	tplUv: new Float32Array(16),
	verts: 4,
};

const cameraAt = (x: number, width = 40) => {
	const camera = new THREE.OrthographicCamera(-width, width, width, -width, 0.1, 100);
	camera.position.set(x, 0, 50);
	camera.lookAt(x, 0, 0);
	camera.updateMatrixWorld();
	return camera;
};

function beforeRender(mesh: THREE.Mesh, camera: THREE.Camera) {
	mesh.onBeforeRender(null!, null!, camera, mesh.geometry, mesh.material as THREE.Material, null!);
}

function submittedItems(mesh: THREE.Mesh, verticesPerItem: number) {
	const material = mesh.material as THREE.ShaderMaterial;
	const pages = (material.uniforms.uPages.value as THREE.DataTexture).image.data as Uint32Array;
	let submitted = 0;
	for (let slot = 0; slot < mesh.geometry.drawRange.count / verticesPerItem; slot++) {
		if (slot % 64 < pages[Math.floor(slot / 64) * 2 + 1]) submitted++;
	}
	return submitted;
}

describe("interleaved triangle pairing", () => {
	it("checks each candidate once and shares identical corners across dense and sparse rows", () => {
		const starts = [0, 2, 0xfffffffe, 0x10000, 0xffff0000];
		const run = starts.flatMap((row, cell) => [cell, row, cell, row + 1]);
		const records = new Uint32Array([...run, ...run]);
		const calls: number[] = [];
		const result = quadify(records, records.length / 2, (row, next) => {
			calls.push(row);
			expect(next).toBe(row + 1);
			if (row === 2) return { quad: false, corners: [1, 2, 3, 4] };
			if (row === 0xffff0000) return { quad: true, corners: null };
			return { quad: true, corners: row === 0x10000 ? [4, 5, 6, 7] : [0, 1, 2, 3] };
		});
		expect(calls).toEqual(starts);
		expect(result.cornerTable).toEqual([0, 1, 2, 3, 4, 5, 6, 7]);
		expect(result.quadRec).toEqual(new Uint32Array([0, 0, 2, 0, 3, 1, 0, 0, 2, 0, 3, 1]));
		const rejected = [1, 2, 1, 3, 4, 0xffff0000, 4, 0xffff0001];
		expect(result.triRec).toEqual(new Uint32Array([...rejected, ...rejected]));
	});

	it.each([
		[41, 42, 43, 44],
		[0, 0xffffffff, 0xfffffffe, 44],
	])("preserves completion order and unmatched order with cells %i, %i, %i, %i", (a, b, c, d) => {
		// prettier-ignore
		const records = new Uint32Array([
			a, 0, b, 4, c, 1, b, 5, c, 2, a, 1, d, 0, c, 3,
			b, 6, a, 2, b, 7, c, 5, a, 3, d, 4, d, 5, d, 6,
			b, 0xfffffffe, b, 0xffffffff, a, 0, a, 1,
		]);
		const before = records.slice();
		const calls: number[] = [];
		const result = quadify(records, records.length / 2, (row, next) => {
			calls.push(row);
			expect(next).toBe(row + 1);
			if (row === 6) return { quad: true, corners: null };
			if (row === 4) return { quad: true, corners: [8, 9, 10, 11] };
			if (row === 0xfffffffe) return { quad: true, corners: [1, 0, 2, 3] };
			return { quad: row === 0 || row === 2, corners: [0, 1, 2, 3] };
		});
		expect(records).toEqual(before);
		expect(calls).toEqual([4, 1, 0, 2, 6, 0xfffffffe]);
		expect(result.cornerTable).toEqual([8, 9, 10, 11, 0, 1, 2, 3, 1, 0, 2, 3]);
		expect(result.quads).toBe(7);
		expect(result.quadRec).toEqual(new Uint32Array([b, 0, a, 1, c, 1, a, 1, d, 0, b, 2, a, 1]));
		expect(result.triTris).toBe(6);
		expect(result.triRec).toEqual(new Uint32Array([c, 1, d, 0, b, 6, b, 7, c, 5, d, 6]));
		expect(result.triRec.buffer.byteLength).toBe(result.triRec.byteLength);
		expect(result.quadRec.buffer.byteLength).toBe(result.quadRec.byteLength);
	});

	it("agrees with a backward scan for arbitrary cell order, gaps, and repeated rows", () => {
		let seed = 12345;
		const random = (limit: number) => {
			seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
			return Math.floor((seed / 2 ** 32) * limit);
		};
		for (const count of [0, 1, 31, 256, 4097]) {
			const records = Uint32Array.from({ length: count * 2 }, (_, i) => random(i % 2 ? 8 : 16));
			const used = new Set<number>();
			const table: number[] = [],
				quads: number[] = [],
				triangles: number[] = [];
			for (let i = 0; i < records.length; i += 2) {
				for (let j = i - 2; j >= 0; j -= 2) {
					if (records[j] !== records[i]) continue;
					const start = records[j + 1];
					if (used.has(j) || records[i + 1] !== start + 1 || start === 3) break;
					if (!table.includes(start)) table.push(start);
					quads.push(records[i], table.indexOf(start));
					used.add(j);
					used.add(i);
					break;
				}
			}
			for (let i = 0; i < records.length; i += 2) {
				if (!used.has(i)) triangles.push(records[i], records[i + 1]);
			}
			expect(
				quadify(records, count, (row) => ({
					quad: row !== 3,
					corners: [row, row + 1, row + 2, row + 3],
				}))
			).toEqual({
				quadRec: new Uint32Array(quads),
				quads: quads.length / 2,
				triRec: new Uint32Array(triangles),
				triTris: triangles.length / 2,
				cornerTable: table.flatMap((row) => [row, row + 1, row + 2, row + 3]),
			});
		}
	});
});

describe("record renderer material and geometry parity", () => {
	it("expands low-binding GPU records into conventional geometry with identical coordinates and material", () => {
		const material = new THREE.MeshBasicMaterial({ color: 0xff0000 });
		const recordTables = {
			...tables,
			tplPos: new Float32Array([
				-0.5, 0, -0.5, 0, 0.5, 0, -0.5, 0, 0.5, 0.5, -0.5, 0, -0.5, 0.5, -0.5, 0,
			]),
			tplNrm: new Float32Array([0, 0, -1, 0, 0, 0, -1, 0, 0, 0, -1, 0, 0, 0, -1, 0]),
			tplUv: new Float32Array([0, 0, 0, 0, 1, 0, 0, 0, 1, 1, 0, 0, 0, 1, 0, 0]),
		};
		const [mesh] = materializeRecordMeshes({
			tables: recordTables,
			sx: 4,
			sy: 2,
			sz: 3,
			perCategory: [{ category: "solid", records: new Uint32Array([19, 0]), tris: 1, material }],
		});
		expect(Array.from(mesh.geometry.getAttribute("position").array)).toEqual([
			2.5, 1, 0.5, 3.5, 1, 0.5, 3.5, 1.5, 0.5,
		]);
		expect(Array.from(mesh.geometry.getAttribute("normal").array)).toEqual([
			0, 0, -1, 0, 0, -1, 0, 0, -1,
		]);
		expect(Array.from(mesh.geometry.getAttribute("uv").array)).toEqual([0, 0, 1, 0, 1, 1]);
		expect(mesh.material).toBe(material);
		mesh.geometry.dispose();
	});
	it("reserves index backing for every section's padded quads regardless of camera order", () => {
		const cells = [
			0,
			...Array.from({ length: 64 }, (_, i) => 16 + (i % 16) + 32 * Math.floor(i / 16)),
		];
		const records = Uint32Array.from(cells.flatMap((cell) => [cell, 0, cell, 1]));
		const [mesh] = makeRecordMeshes(
			{ perCategory: [{ category: "solid", records, tris: 130 }], tables, sx: 32, sy: 4, sz: 4 },
			null,
			(a, b) => ({ quad: a === 0 && b === 1, corners: [0, 1, 2, 3] })
		);
		for (const x of [0, 32]) {
			const camera = cameraAt(x);
			beforeRender(mesh, camera);
			expect(mesh.geometry.index?.count).toBe(128 * 6);
			expect(mesh.geometry.drawRange.count).toBe(128 * 6);
			expect(submittedItems(mesh, 6)).toBe(65);
			const pageTable = (mesh.material as THREE.ShaderMaterial).uniforms.uPages
				.value as THREE.DataTexture;
			const version = pageTable.version;
			beforeRender(mesh, camera);
			expect(pageTable.version).toBe(version);
		}
		disposeRecordMeshes([mesh]);
	});

	it("allocates triangle page tables for many tiny visible sections", () => {
		const n = 1025;
		const records = Uint32Array.from(Array.from({ length: n }, (_, i) => [i * 16, 0]).flat());
		const [mesh] = makeRecordMeshes(
			{ perCategory: [{ category: "solid", records, tris: n }], tables, sx: 16 * n, sy: 1, sz: 1 },
			null
		);
		beforeRender(mesh, cameraAt(8 * n, 16 * n));
		expect(mesh.userData.pagesDrawn).toBe(n);
		expect(submittedItems(mesh, 3)).toBe(n);
		disposeRecordMeshes([mesh]);
	});

	it("shares the padded index pattern within a stream while keeping geometry disposal independent", () => {
		const records = new Uint32Array([17, 0, 2, 0, 17, 1, 2, 1, 1, 0]);
		const stream = {
			perCategory: [
				{ category: "transparent", records: records.subarray(0, 6), tris: 3 },
				{ category: "solid", records, tris: 5 },
			],
			tables,
			sx: 32,
			sy: 1,
			sz: 1,
		};
		const build = () =>
			makeRecordMeshes(stream, null, () => ({ quad: true, corners: [0, 1, 2, 3] }));
		const meshes = build();
		const [tri, small, , large] = meshes;
		const smallIndex = small.geometry.index;
		const largeIndex = large.geometry.index;
		if (!smallIndex || !largeIndex) throw new Error("Missing quad indices");
		expect(smallIndex).not.toBe(largeIndex);
		expect(smallIndex.array.buffer).toBe(largeIndex.array.buffer);
		expect(smallIndex.count).toBe(64 * 6);
		expect(largeIndex.count).toBe(128 * 6);
		const other = build();
		expect(other[1].geometry.index?.array.buffer).not.toBe(smallIndex.array.buffer);
		disposeRecordMeshes(other);
		const texture = (mesh: THREE.Mesh) =>
			(mesh.material as THREE.ShaderMaterial).uniforms.uRecords.value.image.data as Uint32Array;
		expect(texture(tri).subarray(0, 4)).toEqual(new Uint32Array([2, 0, 0, 0]));
		expect(texture(large).length).toBe(8192 * 2);
		expect(texture(large).subarray(0, 4)).toEqual(new Uint32Array([2, 0, 17, 0]));
		expect(
			texture(large)
				.subarray(4)
				.every((v) => v === 0)
		).toBe(true);
		expect(texture(large).buffer).not.toBe(records.buffer);
		disposeRecordMeshes([large]);
		beforeRender(small, cameraAt(16));
		expect(submittedItems(small, 6)).toBe(1);
		expect(Array.from(smallIndex.array.slice(-6))).toEqual([252, 253, 254, 252, 254, 255]);
		disposeRecordMeshes(meshes);
	});

	it("uses actual material runs, retaining atlas batching, cutout depth and independent maps", () => {
		const atlas = new THREE.Texture();
		const animatedMap = new THREE.Texture();
		const solid = new THREE.MeshStandardMaterial({ map: atlas, color: 0x334455 });
		solid.userData.useAtlas = true;
		const cutout = new THREE.MeshStandardMaterial({
			map: atlas,
			alphaTest: 0.5,
			side: THREE.DoubleSide,
		});
		cutout.userData.useAtlas = true;
		const translucent = new THREE.MeshStandardMaterial({
			map: animatedMap,
			emissive: 0x112233,
			emissiveIntensity: 2,
			emissiveMap: animatedMap,
			transparent: true,
			depthWrite: false,
			opacity: 0.4,
		});
		const records = new Uint32Array([0, 0, 0, 1, 1, 0, 1, 1]);
		const runs = splitRecordMaterialRuns(
			records,
			[2, 0, 1, 1],
			[solid, solid, cutout, translucent],
			"transparent"
		);
		expect(runs.map((r) => [r.category, r.tris])).toEqual([
			["solid", 2],
			["cutout", 1],
			["transparent", 1],
		]);
		expect(runs.every((r) => r.records.buffer === records.buffer)).toBe(true);
		const meshes = makeRecordMeshes({ perCategory: runs, tables, sx: 2, sy: 1, sz: 1 }, null);
		const [opaque, tested, blended] = meshes.map((mesh) => mesh.material as THREE.ShaderMaterial);
		expect(opaque.transparent).toBe(false);
		expect(opaque.uniforms.uTint.value).toEqual(solid.color);
		expect(opaque.uniforms.uAtlas.value).toBe(atlas);
		expect(opaque.uniforms.uAtlasMipCap.value).toBe(3);
		expect(tested.transparent).toBe(false);
		expect(tested.depthWrite).toBe(true);
		expect(tested.side).toBe(THREE.DoubleSide);
		expect(tested.fragmentShader).toContain("c.a * uBaseOpacity < uAlphaTest");
		expect(blended.fragmentShader).not.toContain("c.a * uBaseOpacity < uAlphaTest");
		expect(blended.transparent).toBe(true);
		expect(blended.depthWrite).toBe(false);
		expect(blended.uniforms.uAtlas.value).toBe(animatedMap);
		expect(blended.uniforms.uAtlasMipCap.value).toBe(-1);
		expect(blended.uniforms.uEmissive.value).toEqual(
			translucent.emissive.clone().multiplyScalar(2)
		);
		expect(blended.uniforms.uHasEmissiveMap.value).toBe(2);
		expect(blended.uniforms.uOpacity.value).toBe(0.4);
		expect(blended.fragmentShader).not.toContain("uWaterFrames");
		animatedMap.offset.set(0, 0.25);
		blended.opacity = 0.2;
		beforeRender(meshes[2], cameraAt(0));
		expect(blended.uniforms.uMapMatrix.value).toEqual(animatedMap.matrix);
		expect(blended.uniforms.uOpacity.value).toBe(0.2);
		tested.opacity = 0.1;
		beforeRender(meshes[1], cameraAt(0));
		expect(tested.uniforms.uOpacity.value).toBe(0.1);
		expect(tested.uniforms.uBaseOpacity.value).toBe(1);
		disposeRecordMeshes(meshes);
	});

	it("releases generated textures once without destroying live sibling tables or asset maps", () => {
		const map = new THREE.Texture();
		const material = new THREE.MeshBasicMaterial({ map });
		const records = new Uint32Array([0, 0]);
		const run = { category: "solid", records, tris: 1, material };
		const meshes = makeRecordMeshes({ perCategory: [run, run], tables, sx: 1, sy: 1, sz: 1 }, null);
		const [a, b] = meshes.map((mesh) => mesh.material as THREE.ShaderMaterial);
		const shared = a.uniforms.uPos.value as THREE.Texture;
		const disposed: string[] = [];
		for (const [key, texture] of [
			["shared", shared],
			["first", a.uniforms.uRecords.value],
			["last", b.uniforms.uRecords.value],
			["source", map],
		] as [string, THREE.Texture][]) {
			texture.addEventListener("dispose", () => disposed.push(key));
		}
		disposeRecordMeshes([meshes[0]]);
		expect(disposed).toEqual(["first"]);
		disposeRecordMeshes([meshes[1], meshes[0]]);
		expect(disposed).toEqual(["first", "last", "shared"]);
	});
});
