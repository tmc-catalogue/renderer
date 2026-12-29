import { describe, expect, it } from "vitest";
import * as THREE from "three";
import {
	buildGlassMeshes,
	fluidSurfaceBatches,
	glassConnections,
	isSurfaceBlock,
	makeGlassMaterial,
	surfaceFaces,
} from "./ConnectedGlass";
import { buildEndPortalMesh, makeEndPortalMaterial } from "./EndPortal";
import { GpuMeshBuilder } from "./GpuMeshBuilder";
import { SurfaceIndex } from "./SurfaceIndex";
import { createFluidMaterial } from "./WaterMesher";

const colors = [
	"white",
	"orange",
	"magenta",
	"light_blue",
	"yellow",
	"lime",
	"pink",
	"gray",
	"light_gray",
	"cyan",
	"purple",
	"blue",
	"brown",
	"green",
	"red",
	"black",
];
function faces(name: string, pane = false) {
	const material = new THREE.MeshBasicMaterial();
	material.userData.texturePath = `block/${name}`;
	return surfaceFaces([{ geometry: new THREE.BoxGeometry(1, 1, pane ? 0.125 : 1), material }]);
}
function scene(cells: Array<[number, number, number, string]>, pane = false) {
	const blocks = new Map(cells.map(([x, y, z, s]) => [`${x},${y},${z}`, s]));
	const get = (x: number, y: number, z: number) => blocks.get(`${x},${y},${z}`);
	const templates = new Map(cells.map(([, , , s]) => [s, faces(s, pane)]));
	const materials = new Map(
		[...templates.values()]
			.flat()
			.map((f) => [f.texture, makeGlassMaterial(new THREE.Texture(), true)])
	);
	const meshes = buildGlassMeshes(
		get,
		cells.map(([x, y, z, state]) => ({ x, y, z, state })),
		templates,
		materials
	);
	return { get, templates, meshes };
}
const vertices = (meshes: THREE.Mesh[]) => meshes.reduce((n, m) => n + m.geometry.index!.count, 0);

describe("connected glass surfaces", () => {
	it("allows a surface-only schematic without allocating empty GPU buffers", async () => {
		const builder = new GpuMeshBuilder();
		const grid = new Uint32Array([1]);
		expect(await builder.buildMeshes(grid, 1, 1, 1, [], () => [])).toEqual([]);
		expect(await builder.buildRecordMeshes(grid, 1, 1, 1, [], () => [])).toEqual({
			meshes: [],
			stream: null,
		});
	});
	it.each(["glass", "tinted_glass", ...colors.map((c) => `${c}_stained_glass`)])(
		"joins %s across a chunk boundary and removes its internal faces",
		(name) => {
			const { meshes } = scene([
				[15, 0, 0, name],
				[16, 0, 0, name],
			]);
			expect(vertices(meshes)).toBe(10 * 6);
			expect(meshes).toHaveLength(2);
			expect(
				meshes.reduce(
					(n, m) => n + Array.from(m.geometry.getAttribute("aEdges").array).filter(Boolean).length,
					0
				)
			).toBe(8 * 4);
		}
	);
	it.each(["glass_pane", ...colors.map((c) => `${c}_stained_glass_pane`)])(
		"joins %s without turning it into a full cube",
		(name) => {
			const { meshes } = scene(
				[
					[0, 0, 0, name],
					[1, 0, 0, name],
				],
				true
			);
			expect(vertices(meshes)).toBe(60);
			const bounds = new THREE.Box3().setFromObject(meshes[0]);
			expect(bounds.max.z - bounds.min.z).toBe(0.125);
			expect(
				meshes.some((m) => Array.from(m.geometry.getAttribute("aEdges").array).some(Boolean))
			).toBe(true);
		}
	);
	it("keeps a boundary between different colors and between blocks and panes", () => {
		for (const other of ["blue_stained_glass", "red_stained_glass_pane", "glass"]) {
			const { meshes } = scene([
				[0, 0, 0, "red_stained_glass"],
				[1, 0, 0, other],
			]);
			expect(vertices(meshes)).toBe(72);
			expect(
				meshes.every((m) =>
					Array.from(m.geometry.getAttribute("aEdges").array).every((v) => v === 0)
				)
			).toBe(true);
		}
	});
	it("shares hits and misses across a busy section but discards them between edits", () => {
		const index = new SurfaceIndex();
		for (let x = -16; x < 0; x++)
			for (const y of [-16, -15, -1])
				for (const z of [-16, -15, -1])
					index.set(x, y, z, x === -8 ? "blue_stained_glass" : "glass");
		index.set(-17, -16, -16, "glass");
		index.set(0, 0, -1, "glass");
		index.set(-1, -1, 0, "blue_stained_glass");
		index.set(-16, -17, -17, "glass");
		index.set(-13, -15, -15, "glass_pane[east=true]");
		index.set(-12, -15, -15, "glass_pane[west=true]");
		const cells = index.sections.get("-1,-1,-1")!;
		const templates = new Map([
			["glass", faces("glass")],
			["blue_stained_glass", faces("blue_stained_glass")],
			["glass_pane[east=true]", faces("glass_pane", true)],
			["glass_pane[west=true]", faces("glass_pane", true)],
		]);
		const materials = new Map(
			[...templates.values()].map(([face]) => [face.texture, new THREE.MeshBasicMaterial()])
		);
		const check = () => {
			const reads = new Set<string>();
			const actual = buildGlassMeshes(
				(x, y, z) => {
					const key = `${x},${y},${z}`;
					if (reads.has(key)) throw new Error(`Repeated read of ${key}`);
					reads.add(key);
					return index.getBlock(x, y, z);
				},
				cells,
				templates,
				materials
			);
			const expected = buildGlassMeshes(index.getBlock, cells.values(), templates, materials);
			expect(actual).toHaveLength(expected.length);
			for (const [i, { geometry, material }] of actual.entries()) {
				const reference = expected[i].geometry;
				expect(material).toBe(expected[i].material);
				expect(geometry.index?.array).toEqual(reference.index?.array);
				for (const key of Object.keys(reference.attributes)) {
					expect(geometry.getAttribute(key).array).toEqual(reference.getAttribute(key).array);
				}
				geometry.dispose();
				reference.dispose();
			}
		};
		check();
		index.set(-17, -16, -16, "air");
		index.set(-1, -1, 0, "glass");
		index.set(-1, 0, -1, "glass");
		index.set(-16, -16, -16, "blue_stained_glass");
		check();
		materials.forEach((m) => m.dispose());
	});
	it("switches index width when a section needs the reserved 0xffff index", () => {
		const state = "nether_portal";
		const template = faces(state).slice(0, 4);
		const material = new THREE.MeshBasicMaterial();
		// Four quads per cell, exactly 65,536 vertices in a full section.
		const cells = Array.from({ length: 4096 }, (_, i) => ({
			x: i & 15,
			y: i >> 8,
			z: (i >> 4) & 15,
			state,
		}));
		for (const count of [4095, 4096]) {
			const [{ geometry }] = buildGlassMeshes(
				() => undefined,
				cells.slice(0, count),
				new Map([[state, template]]),
				new Map([[template[0].texture, material]])
			);
			expect(geometry.index).toBeInstanceOf(
				count === 4096 ? THREE.Uint32BufferAttribute : THREE.Uint16BufferAttribute
			);
			expect(geometry.index?.count).toBe(count * 4 * 6);
			expect(Math.max(...geometry.index!.array.slice(-6))).toBe(count * 16 - 1);
			expect(geometry.hasAttribute("aSurfaceLayer")).toBe(false);
			geometry.dispose();
		}
		material.dispose();
	});
	it("distinguishes the missing diagonal in an L-shaped window", () => {
		const { get, templates } = scene([
			[0, 0, 0, "glass"],
			[1, 0, 0, "glass"],
			[0, 1, 0, "glass"],
		]);
		const front = templates.get("glass")!.find((f) => f.normal.z > 0.9)!;
		const mask = glassConnections(front, "glass", 0, 0, 0, get, templates);
		expect(mask.slice(0, 4).reduce((a, b) => a + b, 0)).toBe(2);
		expect(mask[7]).toBe(0);
		const full = (x: number, y: number, z: number) =>
			x === 1 && y === 1 && z === 0 ? "glass" : get(x, y, z);
		expect(glassConnections(front, "glass", 0, 0, 0, full, templates)[7]).toBe(1);
	});
	it.each([false, true])(
		"keeps distant custom-model probes distinct from adjacent edges and corners (dense %s)",
		(dense) => {
			const material = new THREE.MeshBasicMaterial();
			material.userData.texturePath = "block/glass";
			const parts = [1, 4].map((height) => ({
				geometry: new THREE.PlaneGeometry(1, height),
				material,
			}));
			const index = new SurfaceIndex();
			for (let i = 0; i < (dense ? 128 : 0); i++) index.set(i & 15, i >> 4, 0, "ice");
			index.set(0, 15, 0, "glass");
			index.set(0, 17, 0, "glass");
			index.set(1, 17, 0, "glass");
			const [{ geometry }] = buildGlassMeshes(
				index.getBlock,
				index.sections.get("0,0,0")!,
				new Map([["glass", surfaceFaces(parts)]]),
				new Map([["block/glass", material]])
			);
			// Only the tall face meets the glass two cells above it.
			const expected = new Uint8Array(32);
			for (let v = 4; v < 8; v++) expected[v * 4 + 3] = 1;
			expect(geometry.getAttribute("aEdges").array).toEqual(expected);
			expect(geometry.getAttribute("aCorners").array).toEqual(expected);
			parts.forEach((part) => part.geometry.dispose());
			geometry.dispose();
			material.dispose();
		}
	);
	it("preserves stained alpha below 50% and restores texture UVs from the atlas", () => {
		const material = makeGlassMaterial(new THREE.Texture(), true);
		expect(material.transparent).toBe(true);
		expect(material.alphaTest).toBeLessThan(0.1);
		expect(material.depthWrite).toBe(false);
		const geometry = new THREE.PlaneGeometry();
		const uv = geometry.getAttribute("uv");
		for (let i = 0; i < uv.count; i++) uv.setXY(i, 0.25 + uv.getX(i) / 8, 0.5 + uv.getY(i) / 8);
		material.userData.atlasUV = { u: 0.25, v: 0.375, width: 0.125, height: 0.125 };
		expect(
			surfaceFaces([{ geometry, material }])[0].uvs.every(
				(p) => [0, 1].includes(p.x) && [0, 1].includes(p.y)
			)
		).toBe(true);
	});
	it("writes depth for binary glass borders but blends partially transparent glass", () => {
		const map = new THREE.Texture();
		const cutout = makeGlassMaterial(
			map,
			true,
			undefined,
			new THREE.MeshStandardMaterial({ alphaTest: 0.5 })
		);
		expect(cutout.transparent).toBe(false);
		expect(cutout.depthWrite).toBe(true);
		expect(cutout.alphaTest).toBe(0.5);
		const stained = makeGlassMaterial(
			map,
			true,
			undefined,
			new THREE.MeshStandardMaterial({ transparent: true, alphaTest: 0.01, depthWrite: false })
		);
		expect(stained.transparent).toBe(true);
		expect(stained.depthWrite).toBe(false);
		cutout.dispose();
		stained.dispose();
		map.dispose();
	});
	it("partitions mixed alpha glass into mutually exclusive depth-writing and blended passes", () => {
		const source = new THREE.MeshStandardMaterial({
			transparent: true,
			alphaTest: 0.01,
			depthWrite: false,
		});
		source.userData.alphaClass = "blend";
		source.userData.hasOpaquePixels = true;
		const texture = new THREE.Texture();
		const material = makeGlassMaterial(texture, true, undefined, source);
		const meshes = buildGlassMeshes(
			() => "red_stained_glass",
			[{ x: 0, y: 0, z: 0, state: "red_stained_glass" }],
			new Map([["red_stained_glass", faces("red_stained_glass")]]),
			new Map([["block/red_stained_glass", material]])
		);
		// Return air for actual neighbours to expose both passes' geometry.
		const isolated = buildGlassMeshes(
			(x, y, z) => (x === 0 && y === 0 && z === 0 ? "red_stained_glass" : undefined),
			[{ x: 0, y: 0, z: 0, state: "red_stained_glass" }],
			new Map([["red_stained_glass", faces("red_stained_glass")]]),
			new Map([["block/red_stained_glass", material]])
		);
		expect(meshes).toHaveLength(0);
		expect(isolated).toHaveLength(2);
		const [opaque, blend] = isolated.map((mesh) => mesh.material as THREE.Material);
		expect(opaque).toMatchObject({ transparent: false, depthWrite: true });
		expect(blend).toMatchObject({ transparent: true, depthWrite: false });
		const compile = (pass: THREE.Material) => {
			const shader = {
				uniforms: {},
				vertexShader: "#include <common>\n#include <begin_vertex>",
				fragmentShader:
					"#include <common>\n#include <clipping_planes_fragment>\n#include <map_fragment>\n#include <color_fragment>",
			};
			pass.onBeforeCompile(shader as any, null as any);
			return shader.fragmentShader;
		};
		expect(compile(opaque)).toContain("if (glassSourceAlpha < 0.999) discard;");
		expect(compile(blend)).toContain("if (surfaceFlags > 1.5 && surfaceTexel.a >= 0.999) discard;");
		material.dispose();
		texture.dispose();
		isolated.forEach((mesh) => mesh.geometry.dispose());
	});
	it("only takes ownership of glass, blended full blocks and actual portal blocks", () => {
		expect(isSurfaceBlock("minecraft:nether_portal[axis=z]")).toBe(true);
		expect(isSurfaceBlock("minecraft:end_portal")).toBe(true);
		expect(isSurfaceBlock("minecraft:end_gateway")).toBe(true);
		expect(isSurfaceBlock("minecraft:slime_block")).toBe(true);
		expect(isSurfaceBlock("minecraft:honey_block")).toBe(true);
		expect(isSurfaceBlock("minecraft:end_portal_frame[eye=true]")).toBe(false);
		expect(isSurfaceBlock("minecraft:packed_ice")).toBe(false);
	});
	it("depth-sorts a section's portal, slime and honey faces as one mesh", () => {
		const blended = () =>
			makeGlassMaterial(
				new THREE.Texture(),
				false,
				undefined,
				new THREE.MeshStandardMaterial({ transparent: true, alphaTest: 0.01, depthWrite: false })
			);
		const cells: Array<[number, number, number, string]> = [
			[0, 0, 0, "minecraft:nether_portal[axis=x]"],
			[0, 0, 1, "minecraft:slime_block"],
			[0, 0, 2, "minecraft:slime_block"],
			[1, 0, 1, "minecraft:honey_block"],
		];
		const blocks = new Map(cells.map(([x, y, z, s]) => [`${x},${y},${z}`, s]));
		const templates = new Map(cells.map(([, , , s]) => [s, faces(s.replace("minecraft:", ""))]));
		const materials = new Map(
			[...templates.values()].flat().map((f) => [f.texture, blended()] as const)
		);
		const meshes = buildGlassMeshes(
			(x, y, z) => blocks.get(`${x},${y},${z}`),
			cells.map(([x, y, z, state]) => ({ x, y, z, state })),
			templates,
			materials
		);
		expect(meshes.map((m) => m.name)).toEqual(["translucent-surfaces"]);
		const [mesh] = meshes;
		// Six portal faces, two slime cubes sharing one hidden face pair, one honey cube.
		expect(mesh.geometry.index!.count / 6).toBe(6 + 10 + 6);
		const layers = new Set(mesh.geometry.getAttribute("aSurfaceLayer").array);
		expect(layers).toEqual(new Set([0, 1, 2]));
		const darken = mesh.geometry.getAttribute("aDarken").array;
		expect(Math.max(...darken)).toBeCloseTo(0.5);
		expect(mesh.material).toMatchObject({ transparent: true, depthWrite: false });
		materials.forEach((m) => m.dispose());
		mesh.geometry.dispose();
	});

	it("sorts water faces into the mesh of the section that owns their cell", () => {
		const fluid = createFluidMaterial("water");
		// One top face (still) of cell (16, 0, 0) and one flowing side face of cell (15, 0, 0).
		const geometry = new THREE.BufferGeometry();
		geometry.setAttribute(
			"position",
			new THREE.Float32BufferAttribute(
				[
					15.5, 0.4, -0.5, 15.5, 0.4, 0.5, 16.5, 0.4, 0.5, 16.5, 0.4, -0.5, 15.499, -0.5, 0.5,
					15.499, -0.5, -0.5, 15.499, 0.4, -0.5, 15.499, 0.4, 0.5,
				],
				3
			)
		);
		geometry.setAttribute("uv", new THREE.Float32BufferAttribute(new Array(16).fill(0), 2));
		geometry.setAttribute("aFace", new THREE.Uint8BufferAttribute([0, 0, 0, 0, 5, 5, 5, 5], 1));
		geometry.setAttribute("aTexture", new THREE.Uint8BufferAttribute([0, 0, 0, 0, 1, 1, 1, 1], 1));
		geometry.setIndex([0, 1, 2, 0, 2, 3, 4, 5, 6, 4, 6, 7]);
		const water = new THREE.Mesh(geometry, fluid);
		const sections = fluidSurfaceBatches([water]);
		expect([...sections.keys()].sort()).toEqual(["0,0,0", "1,0,0"]);
		// Only the top gains a reversed copy (seen from underwater); a reversed side or bottom
		// would z-fight the block it touches.
		expect(sections.get("1,0,0")!.indices).toHaveLength(12);
		expect(sections.get("0,0,0")!.indices).toHaveLength(6);

		const glass = makeGlassMaterial(
			new THREE.Texture(),
			false,
			undefined,
			new THREE.MeshStandardMaterial({ transparent: true, alphaTest: 0.01, depthWrite: false })
		);
		const state = "minecraft:light_blue_stained_glass";
		const templates = new Map([[state, faces("light_blue_stained_glass")]]);
		const meshes = buildGlassMeshes(
			() => undefined,
			[{ x: 16, y: 0, z: 1, state }],
			templates,
			new Map([[templates.get(state)![0].texture, glass]]),
			{ material: fluid, clip: { value: new THREE.Vector2() }, batch: sections.get("1,0,0")! }
		);
		expect(meshes.map((m) => m.name)).toEqual(["translucent-surfaces"]);
		const mixed = meshes[0].geometry;
		expect(mixed.boundingBox?.isEmpty()).toBe(false);
		expect(mixed.getAttribute("aEdges")).toBeInstanceOf(THREE.Uint8BufferAttribute);
		expect(mixed.getAttribute("aCorners")).toBeInstanceOf(THREE.Uint8BufferAttribute);
		expect(mixed.getAttribute("aSurfaceLayer").array).toEqual(new Float32Array(32).fill(32, 24));
		expect(mixed.index!.count / 6).toBe(6 + 2);
		expect(Array.from(mixed.index!.array.slice(-12))).toEqual([
			24, 25, 26, 24, 26, 27, 28, 30, 29, 28, 31, 30,
		]);
		expect(meshes[0].material).toMatchObject({ transparent: true, polygonOffset: true });
		mixed.dispose();
		glass.dispose();
		fluid.dispose();
		geometry.dispose();
	});
});

describe("End portals", () => {
	it("renders all six gateway faces and clips them as one cell", () => {
		const mesh = buildEndPortalMesh(
			[{ x: 4, y: 8, z: 2, state: "minecraft:end_gateway" }],
			makeEndPortalMaterial(new THREE.Texture(), new THREE.Texture()),
			false
		)!;
		expect(mesh.geometry.getAttribute("position").count).toBe(36);
		expect([...mesh.geometry.getAttribute("aCellY").array]).toEqual(Array(36).fill(8));
		const bounds = mesh.geometry.boundingBox!;
		expect(bounds.min.toArray()).toEqual([3.5, 7.5, 1.5]);
		expect(bounds.max.toArray()).toEqual([4.5, 8.5, 2.5]);
		expect(mesh.userData.animatedSurface).toBe(false);
	});
	it("creates a continuous, opaque, double-sided surface at the portal height", () => {
		const mesh = buildEndPortalMesh(
			[0, 1].map((x) => ({ x, y: 0, z: 0, state: "minecraft:end_portal" })),
			makeEndPortalMaterial(new THREE.Texture(), new THREE.Texture()),
			true
		)!;
		expect(mesh.geometry.getAttribute("position").count).toBe(12);
		const bounds = new THREE.Box3().setFromObject(mesh);
		expect(bounds.min.y).toBe(0.25);
		expect(bounds.max.y).toBe(0.25);
		const material = mesh.material as THREE.ShaderMaterial;
		expect(material.side).toBe(THREE.DoubleSide);
		expect(material.transparent).toBe(false);
		expect(mesh.userData.animatedSurface).toBe(true);
	});
	it("does not substitute a portal surface for a frame block", () => {
		expect(
			buildEndPortalMesh(
				[{ x: 0, y: 0, z: 0, state: "minecraft:end_portal_frame" }],
				makeEndPortalMaterial(new THREE.Texture(), new THREE.Texture()),
				false
			)
		).toBeNull();
	});
});
