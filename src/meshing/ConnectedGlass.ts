import * as THREE from "three";
import type { ProcessedBlockGeometry } from "../types";
import type { GetBlock } from "./WaterMesher";
import type { SurfaceCell } from "./SurfaceIndex";
import { installSurfaceSorting } from "./SurfaceSorting";

const EPS = 1e-4;
const baseName = (state: string) => state.split("[")[0].replace(/^minecraft:/, "");
const glassName = /^(glass|glass_pane|tinted_glass|[a-z_]+_stained_glass(?:_pane)?)$/;
/** Blended full blocks that, like glass, hide their faces against the same block. */
const halfTransparentName = /^(slime_block|honey_block|ice|frosted_ice)$/;

export function isGlass(state: string): boolean {
	return glassName.test(baseName(state));
}

/**
 * Blended blocks share one depth-sorted pass: separate meshes can only be ordered
 * as a whole, so slime behind a portal painted over it from every angle.
 */
export function isSurfaceBlock(state: string): boolean {
	const name = baseName(state);
	return (
		glassName.test(name) ||
		halfTransparentName.test(name) ||
		/^(nether_portal|end_portal|end_gateway)$/.test(name)
	);
}

export interface SurfaceFace {
	positions: THREE.Vector3[];
	uvs: THREE.Vector2[];
	normal: THREE.Vector3;
	box: THREE.Box3;
	texture: string;
}

/** Keep the resource pack's geometry, rotations, pane arms, and face UVs. */
export function surfaceFaces(parts: ProcessedBlockGeometry[]): SurfaceFace[] {
	const faces: SurfaceFace[] = [];
	for (const { geometry, material } of parts) {
		if (material.userData.isWater || material.userData.isLava) continue;
		const p = geometry.getAttribute("position");
		const uv = geometry.getAttribute("uv");
		if (!p || !uv) continue;
		const rect = material.userData.atlasUV;
		const count = geometry.index?.count ?? p.count;
		for (let start = 0; start + 5 < count; start += 6) {
			const positions: THREE.Vector3[] = [];
			const uvs: THREE.Vector2[] = [];
			for (let k = 0; k < 6; k++) {
				const i = geometry.index?.getX(start + k) ?? start + k;
				positions.push(new THREE.Vector3().fromBufferAttribute(p, i));
				const tex = new THREE.Vector2(uv.getX(i), uv.getY(i));
				if (rect)
					tex.set(
						(tex.x - rect.u) / rect.width,
						(tex.y - (1 - rect.v - rect.height)) / rect.height
					);
				uvs.push(tex);
			}
			const normal = positions[1]
				.clone()
				.sub(positions[0])
				.cross(positions[2].clone().sub(positions[0]))
				.normalize();
			faces.push({
				positions,
				uvs,
				normal,
				box: new THREE.Box3().setFromPoints(positions),
				texture: material.userData.texturePath,
			});
		}
	}
	return faces;
}

function contains(face: SurfaceFace, point: THREE.Vector3): boolean {
	return (
		point.x >= face.box.min.x - EPS &&
		point.x <= face.box.max.x + EPS &&
		point.y >= face.box.min.y - EPS &&
		point.y <= face.box.max.y + EPS &&
		point.z >= face.box.min.z - EPS &&
		point.z <= face.box.max.z + EPS
	);
}

interface Probe {
	offset: THREE.Vector3;
	slot: number;
	step: number;
}

// The same offset indexes a cell's 3³ cache or a section padded by one cell on all sides.
function prepareProbe(offset: THREE.Vector3): Probe {
	const { x, y, z } = offset;
	const local = Math.abs(x) <= 1 && Math.abs(y) <= 1 && Math.abs(z) <= 1;
	return {
		offset,
		slot: local ? 13 + x + 3 * (z + 3 * y) : -1,
		step: x + 18 * (z + 18 * y),
	};
}

interface FaceInfo {
	face: SurfaceFace;
	center: THREE.Vector3;
	neighbor: Probe;
	probes: Array<{ point: THREE.Vector3; probe: Probe }>;
	hidden: WeakMap<SurfaceFace[], boolean>;
	connected: WeakMap<SurfaceFace[], number>;
	vertices: number[];
	indices: number[];
}
const faceInfo = new WeakMap<SurfaceFace, FaceInfo>();

/** Geometry-dependent work is done once per template, never per placed block. */
function prepareFace(face: SurfaceFace): FaceInfo {
	const cached = faceInfo.get(face);
	if (cached) return cached;
	const center = face.box.getCenter(new THREE.Vector3());
	const edgePoint = (axis: "x" | "y", high: boolean) => {
		const values = face.uvs.map((uv) => uv[axis]);
		const target = high ? Math.max(...values) : Math.min(...values);
		return new THREE.Box3()
			.setFromPoints(face.positions.filter((_, i) => Math.abs(values[i] - target) < EPS))
			.getCenter(new THREE.Vector3());
	};
	const edges = [
		edgePoint("x", false),
		edgePoint("x", true),
		edgePoint("y", false),
		edgePoint("y", true),
	];
	const points = [
		...edges,
		...[
			[0, 2],
			[1, 2],
			[0, 3],
			[1, 3],
		].map(([a, b]) => edges[a].clone().add(edges[b]).sub(center)),
	];
	const probes = points.map((point) => {
		const p = point.clone().add(
			point
				.clone()
				.sub(center)
				.normalize()
				.multiplyScalar(EPS * 4)
		);
		const offset = p.clone().addScalar(0.5).floor();
		for (const axis of ["x", "y", "z"] as const)
			if (Math.abs(face.normal[axis]) > 0.999) offset[axis] = 0;
		return { point: p.sub(offset), probe: prepareProbe(offset) };
	});
	const vertices: number[] = [],
		indices: number[] = [];
	for (let k = 0; k < 6; k++) {
		let i = vertices.findIndex(
			(v) => face.positions[v].equals(face.positions[k]) && face.uvs[v].equals(face.uvs[k])
		);
		if (i < 0) {
			i = vertices.length;
			vertices.push(k);
		}
		indices.push(i);
	}
	const info = {
		face,
		center,
		neighbor: prepareProbe(face.normal.clone().round()),
		probes,
		hidden: new WeakMap<SurfaceFace[], boolean>(),
		connected: new WeakMap<SurfaceFace[], number>(),
		vertices,
		indices,
	};
	faceInfo.set(face, info);
	return info;
}

/** A boundary face is hidden only by the same glass, with matching face coverage. */
export function hiddenGlassFace(face: SurfaceFace, neighbors: SurfaceFace[]): boolean {
	const info = prepareFace(face);
	const cached = info.hidden.get(neighbors);
	if (cached !== undefined) return cached;
	const { offset } = info.neighbor;
	const hidden =
		offset.distanceTo(face.normal) < EPS &&
		neighbors.some(
			(other) =>
				other.normal.dot(face.normal) < -0.999 &&
				face.positions.every((p) => contains(other, p.clone().sub(offset)))
		);
	info.hidden.set(neighbors, hidden);
	return hidden;
}

export function glassConnections(
	face: SurfaceFace,
	state: string,
	x: number,
	y: number,
	z: number,
	getBlock: GetBlock,
	templates: ReadonlyMap<string, SurfaceFace[]>,
	names?: ReadonlyMap<string, string>
): number[] {
	const info = prepareFace(face);
	const name = names?.get(state) ?? baseName(state);
	const mask = connectionMask(info, ({ offset }) => {
		const neighbor = getBlock(x + offset.x, y + offset.y, z + offset.z) || "";
		const faces = templates.get(neighbor);
		return faces && (names?.get(neighbor) ?? baseName(neighbor)) === name ? faces : null;
	});
	return info.probes.map((_, i) => (mask >> i) & 1);
}

function connectionMask(info: FaceInfo, match: (probe: Probe) => SurfaceFace[] | null): number {
	const { face, probes } = info;
	let result = 0;
	for (let i = 0; i < probes.length; i++) {
		const { probe } = probes[i];
		if (probe.slot === 13) continue;
		const faces = match(probe);
		if (!faces) continue;
		let mask = info.connected.get(faces);
		if (mask === undefined) {
			mask = 0;
			info.probes.forEach(({ point }, bit) => {
				if (
					faces.some(
						(f) =>
							f.texture === face.texture && f.normal.dot(face.normal) > 0.999 && contains(f, point)
					)
				)
					mask! |= 1 << bit;
			});
			info.connected.set(faces, mask);
		}
		result |= mask & (1 << i);
	}
	return result;
}

const opaqueHighlights = new WeakMap<THREE.Material, THREE.Material>();
type GlassPass = "all" | "opaque" | "translucent";

export function makeGlassMaterial(
	map: THREE.Texture,
	connected: boolean,
	clip = { value: new THREE.Vector2(0, 1e9) },
	source?: THREE.Material
): THREE.MeshBasicMaterial {
	// Binary glass windows are cutouts, so the opaque borders/highlights must
	// occlude water and other glass behind them. Stained/resource-pack alpha
	// stays blended rather than discarding legitimate translucent texels.
	const transparent = source?.transparent ?? true;
	const split =
		transparent &&
		source?.opacity === 1 &&
		source.userData.alphaClass === "blend" &&
		source.userData.hasOpaquePixels;
	const material = createGlassPass(
		map,
		connected,
		clip,
		transparent,
		source?.alphaTest ?? 0.01,
		source?.opacity ?? 1,
		split ? "translucent" : "all"
	);
	if (material.transparent) material.userData.surfaceLayer = { map, connected, split, clip };
	if (split) {
		const highlight = createGlassPass(map, connected, clip, false, 0, 1, "opaque");
		highlight.userData.surfaceCacheOwned = true;
		opaqueHighlights.set(material, highlight);
		material.addEventListener("dispose", () => highlight.dispose());
	}
	return material;
}

const SURFACE_VERTEX_HEAD = `
attribute vec4 aEdges;
attribute vec4 aCorners;
attribute float aCellY;
attribute float aDarken;
varying vec4 vEdges;
varying vec4 vCorners;
varying float vCellY;
varying float vShade;`;
const SURFACE_VERTEX_BODY = `
vEdges = aEdges; vCorners = aCorners; vCellY = aCellY; vShade = 1.0 - aDarken;`;
const SURFACE_FRAGMENT_HEAD = `
uniform vec2 uLayerClip;
varying vec4 vEdges;
varying vec4 vCorners;
varying float vCellY;
varying float vShade;
// Remove only shared borders; keep tint, highlights, outside edges, and the
// corner of an L-shaped opening when its diagonal neighbor is missing.
vec2 connectGlass(vec2 glassUv) {
  bvec4 edge = bvec4(glassUv.x < 0.0625, glassUv.x > 0.9375, glassUv.y < 0.0625, glassUv.y > 0.9375);
  bool corner = (edge.x && edge.z && vCorners.x < 0.5) || (edge.y && edge.z && vCorners.y < 0.5) || (edge.x && edge.w && vCorners.z < 0.5) || (edge.y && edge.w && vCorners.w < 0.5);
  if (!corner) {
    if (edge.x && vEdges.x > 0.5) glassUv.x = 0.09375;
    if (edge.y && vEdges.y > 0.5) glassUv.x = 0.90625;
    if (edge.z && vEdges.z > 0.5) glassUv.y = 0.09375;
    if (edge.w && vEdges.w > 0.5) glassUv.y = 0.90625;
  }
  return glassUv;
}`;
const LAYER_CLIP = `#include <clipping_planes_fragment>
if (uLayerClip.x > 0.5 && vCellY > uLayerClip.y) discard;`;

function createGlassPass(
	map: THREE.Texture,
	connected: boolean,
	clip: { value: THREE.Vector2 },
	transparent: boolean,
	alphaTest: number,
	opacity: number,
	part: GlassPass
): THREE.MeshBasicMaterial {
	const material = new THREE.MeshBasicMaterial({
		map,
		transparent,
		alphaTest,
		opacity,
		depthWrite: !transparent,
		side: THREE.FrontSide,
	});
	material.userData.surfaceTransparent = transparent;
	const uLayerClip = clip;
	// The viewer's layer control uses the same uniform on conventional and pulling meshes.
	Object.assign(material, { uniforms: { uLayerClip } });
	material.onBeforeCompile = (shader) => {
		shader.uniforms.uLayerClip = uLayerClip;
		shader.vertexShader = shader.vertexShader
			.replace("#include <common>", `#include <common>${SURFACE_VERTEX_HEAD}`)
			.replace("#include <begin_vertex>", `#include <begin_vertex>${SURFACE_VERTEX_BODY}`);
		shader.fragmentShader = shader.fragmentShader
			.replace("#include <common>", `#include <common>${SURFACE_FRAGMENT_HEAD}`)
			.replace("#include <clipping_planes_fragment>", LAYER_CLIP)
			.replace(
				"#include <map_fragment>",
				connected
					? "diffuseColor *= texture2D(map, connectGlass(vMapUv));\ndiffuseColor.rgb *= vShade;"
					: "#include <map_fragment>\ndiffuseColor.rgb *= vShade;"
			);
		if (part !== "all") {
			// The map (including connected-edge UV remapping) has already been sampled.
			// Select source alpha, not schematic opacity, so the two passes stay
			// mutually exclusive even while the whole schematic fades.
			shader.fragmentShader = shader.fragmentShader.replace(
				"#include <color_fragment>",
				`#include <color_fragment>
if (opacity <= 0.0) discard;
float glassSourceAlpha = diffuseColor.a / opacity;
if (glassSourceAlpha ${part === "opaque" ? "<" : ">="} 0.999) discard;`
			);
		}
	};
	material.customProgramCacheKey = () => `connected-glass-${connected}-${part}`;
	return material;
}

/** Texture units a section's blended surfaces may share (WebGL2 guarantees 16). */
export const MAX_SURFACE_LAYERS = 15;
/** Water takes three units (still, flow, overlay) and these layer ids. */
const FLUID_UNITS = 3;
const FLUID_LAYER = 32;

export interface SurfaceFluid {
	material: THREE.ShaderMaterial;
	clip: { value: THREE.Vector2 };
	batch: Batch;
}
const sortedMaterials = new Map<string, THREE.MeshBasicMaterial>();

/**
 * One material sampling every blended surface texture of a section, so all of
 * its translucent faces (portal, slime, honey, stained glass) are drawn as one
 * depth-sorted mesh instead of mesh-ordered layers.
 */
export function sortedSurfaceMaterial(
	layers: THREE.Material[],
	fluid?: Omit<SurfaceFluid, "batch">
): THREE.MeshBasicMaterial {
	const sources = fluid ? [...layers, fluid.material] : layers;
	const key = sources.map((layer) => layer.uuid).join(",");
	const cached = sortedMaterials.get(key);
	if (cached) return cached;
	const info = layers.map((layer) => layer.userData.surfaceLayer);
	const material = new THREE.MeshBasicMaterial({
		transparent: true,
		depthWrite: false,
		alphaTest: layers.length ? Math.min(...layers.map((layer) => layer.alphaTest)) : 0.01,
		side: THREE.FrontSide,
		// Hosts of waterlogged faces win coplanar ties, as in the fluid pass.
		polygonOffset: !!fluid,
		polygonOffsetFactor: fluid ? 1 : 0,
		polygonOffsetUnits: fluid ? 1 : 0,
	});
	material.userData.surfaceTransparent = true;
	material.userData.surfaceCacheOwned = true;
	const maps: THREE.Texture[] = info.map((layer) => layer.map);
	const fluidUniforms = fluid?.material.uniforms;
	const uniforms = {
		uLayerClip: info[0]?.clip ?? fluid!.clip,
		uSurfaceMaps: { value: maps },
		uSurfaceTransforms: { value: maps.map(() => new THREE.Matrix3()) },
		uSurfaceFlags: {
			value: info.map((layer) => (layer.connected ? 1 : 0) + (layer.split ? 2 : 0)),
		},
		uSurfaceOpacity: { value: layers.map((layer) => layer.opacity) },
		...(fluidUniforms && {
			uFluidTex: fluidUniforms.uTex,
			uFluidFlowTex: fluidUniforms.uFlowTex,
			uFluidOverlayTex: fluidUniforms.uOverlayTex,
			uFluidStillFrame: fluidUniforms.uStillFrame,
			uFluidFlowFrame: fluidUniforms.uFlowFrame,
			uFluidOverlayFrame: fluidUniforms.uOverlayFrame,
			uFluidHasTex: fluidUniforms.uHasTex,
			uFluidTint: fluidUniforms.uTint,
			uFluidAlpha: { value: fluid!.material.userData.fluidAlpha as number },
		}),
	};
	Object.assign(material, { uniforms });
	// Animated sprites advance through their texture transforms.
	material.onBeforeRender = () => {
		maps.forEach((map, i) => {
			if (map.matrixAutoUpdate) map.updateMatrix();
			uniforms.uSurfaceTransforms.value[i].copy(map.matrix);
		});
		fluid?.material.userData.updateFrames();
	};
	const n = layers.length;
	const surfaceHead = n
		? `uniform sampler2D uSurfaceMaps[${n}];
uniform mat3 uSurfaceTransforms[${n}];
uniform float uSurfaceFlags[${n}];
uniform float uSurfaceOpacity[${n}];`
		: "";
	const fluidHead = fluid
		? `precision highp sampler2DArray;
uniform sampler2DArray uFluidTex;
uniform sampler2DArray uFluidFlowTex;
uniform sampler2DArray uFluidOverlayTex;
uniform vec3 uFluidStillFrame;
uniform vec3 uFluidFlowFrame;
uniform vec3 uFluidOverlayFrame;
uniform float uFluidHasTex;
uniform vec3 uFluidTint;
uniform float uFluidAlpha;
vec4 sampleFluidFrame(sampler2DArray tex, vec3 frame, vec2 uv, vec2 dx, vec2 dy) {
  vec4 color = textureGrad(tex, vec3(uv, frame.x), dx, dy);
  if (frame.z > 0.0) color.rgb = mix(color.rgb, textureGrad(tex, vec3(uv, frame.y), dx, dy).rgb, frame.z);
  return color;
}
vec4 sampleFluid(int texture, vec2 uv, vec2 dx, vec2 dy) {
  if (uFluidHasTex < 0.5) return vec4(uFluidTint * 0.6, 0.706);
  if (texture == 2) return sampleFluidFrame(uFluidOverlayTex, uFluidOverlayFrame, uv, dx, dy);
  if (texture == 1) return sampleFluidFrame(uFluidFlowTex, uFluidFlowFrame, uv, dx, dy);
  return sampleFluidFrame(uFluidTex, uFluidStillFrame, uv, dx, dy);
}`
		: "";
	material.onBeforeCompile = (shader) => {
		Object.assign(shader.uniforms, uniforms);
		shader.vertexShader = shader.vertexShader
			.replace(
				"#include <common>",
				`#include <common>${SURFACE_VERTEX_HEAD}
attribute float aSurfaceLayer;
flat varying int vSurfaceLayer;
varying vec2 vSurfaceUv;`
			)
			.replace(
				"#include <begin_vertex>",
				`#include <begin_vertex>${SURFACE_VERTEX_BODY}
vSurfaceLayer = int(aSurfaceLayer + 0.5); vSurfaceUv = uv;`
			);
		const taps = Array.from(
			{ length: n },
			(_, i) => `  if (i == ${i}) return textureGrad(uSurfaceMaps[${i}], uv, dx, dy);`
		).join("\n");
		shader.fragmentShader = shader.fragmentShader
			.replace(
				"#include <common>",
				`#include <common>${SURFACE_FRAGMENT_HEAD}
${surfaceHead}
${fluidHead}
flat varying int vSurfaceLayer;
varying vec2 vSurfaceUv;
// Sampler arrays need constant indices; gradients come from uniform control flow.
vec4 sampleSurface(int i, vec2 uv, vec2 dx, vec2 dy) {
${taps}
  return vec4(0.0);
}`
			)
			.replace("#include <clipping_planes_fragment>", LAYER_CLIP)
			.replace(
				"#include <map_fragment>",
				`vec2 rawDx = dFdx(vSurfaceUv), rawDy = dFdy(vSurfaceUv);
vec4 surfaceTexel;
${
	fluid
		? `if (vSurfaceLayer >= ${FLUID_LAYER}) {
  surfaceTexel = sampleFluid(vSurfaceLayer - ${FLUID_LAYER}, vSurfaceUv, rawDx, rawDy);
  surfaceTexel.a *= uFluidAlpha;
} else {`
		: "{"
}
${
	n
		? `mat3 surfaceTransform = uSurfaceTransforms[vSurfaceLayer];
float surfaceFlags = uSurfaceFlags[vSurfaceLayer];
vec2 surfaceUv = mod(surfaceFlags, 2.0) > 0.5 ? connectGlass(vSurfaceUv) : vSurfaceUv;
surfaceTexel = sampleSurface(vSurfaceLayer, (surfaceTransform * vec3(surfaceUv, 1.0)).xy, mat2(surfaceTransform) * rawDx, mat2(surfaceTransform) * rawDy);
// Opaque texels of mixed-alpha glass belong to its depth-writing highlight pass.
if (surfaceFlags > 1.5 && surfaceTexel.a >= 0.999) discard;
surfaceTexel.a *= uSurfaceOpacity[vSurfaceLayer];`
		: ""
}
}
if (opacity <= 0.0) discard;
diffuseColor *= surfaceTexel;
diffuseColor.rgb *= vShade;`
			);
		if (fluid)
			// The fluid pass writes its texels unconverted; keep it identical here.
			shader.fragmentShader = shader.fragmentShader
				.replace(
					"#include <tonemapping_fragment>",
					`if (vSurfaceLayer < ${FLUID_LAYER}) {
#include <tonemapping_fragment>
}`
				)
				.replace(
					"#include <colorspace_fragment>",
					`if (vSurfaceLayer < ${FLUID_LAYER}) {
#include <colorspace_fragment>
}`
				);
	};
	material.customProgramCacheKey = () => `sorted-surfaces-${n}${fluid ? "-fluid" : ""}`;
	sortedMaterials.set(key, material);
	const release = () => {
		sortedMaterials.delete(key);
		material.dispose();
	};
	for (const layer of sources) layer.addEventListener("dispose", release);
	material.addEventListener("dispose", () => {
		sortedMaterials.delete(key);
		for (const layer of sources) layer.removeEventListener("dispose", release);
	});
	return material;
}

/** Water faces join the section's sorted surfaces, keyed like glass by their cell. */
export function fluidSurfaceBatches(meshes: THREE.Mesh[]): Map<string, Batch> {
	const batches = new Map<string, Batch>();
	const shade = [0, 0.5, 0.2, 0.2, 0.4, 0.4];
	for (const mesh of meshes) {
		const geometry = mesh.geometry;
		const pos = geometry.getAttribute("position").array;
		const uv = geometry.getAttribute("uv").array;
		const face = geometry.getAttribute("aFace").array;
		const texture = geometry.getAttribute("aTexture").array;
		const index = geometry.index!.array;
		const { x: ox, y: oy, z: oz } = mesh.position;
		for (let q = 0; q < index.length; q += 6) {
			const a = index[q],
				b = index[q + 1],
				c = index[q + 2],
				d = index[q + 5];
			const corners = [a, b, c, d];
			let cx = 0,
				cy = 0,
				cz = 0;
			for (const v of corners) {
				cx += pos[v * 3] / 4;
				cy += pos[v * 3 + 1] / 4;
				cz += pos[v * 3 + 2] / 4;
			}
			// Faces are inset into their own cell, so the center rounds to it.
			const x = Math.round(cx + ox),
				y = Math.round(cy + oy),
				z = Math.round(cz + oz);
			const section = `${x >> 4},${y >> 4},${z >> 4}`;
			let batch = batches.get(section);
			if (!batch) {
				batch = {
					material: mesh.material as THREE.Material,
					section,
					positions: [],
					uvs: [],
					edges: [],
					corners: [],
					cellY: [],
					darken: [],
					indices: [],
					centers: [],
					cells: [],
					layers: [],
				};
				batches.set(section, batch);
			}
			const kind = texture[a];
			// Like the fluid pass, only top faces get a reverse.
			for (const reverse of face[a] === 0 ? [false, true] : [false]) {
				const base = batch.cellY.length;
				for (const v of corners) {
					batch.positions.push(pos[v * 3] + ox, pos[v * 3 + 1] + oy, pos[v * 3 + 2] + oz);
					batch.uvs.push(uv[v * 2], uv[v * 2 + 1]);
					batch.edges.push(0, 0, 0, 0);
					batch.corners.push(0, 0, 0, 0);
					batch.cellY.push(y);
					batch.darken.push(shade[face[v]]);
					batch.layers!.push(FLUID_LAYER + kind);
				}
				batch.indices.push(
					...(reverse ? [0, 2, 1, 0, 3, 2] : [0, 1, 2, 0, 2, 3]).map((i) => base + i)
				);
				batch.centers.push(cx + ox, cy + oy, cz + oz);
				batch.cells.push(x, y, z);
			}
		}
	}
	return batches;
}

/** Vanilla directional face shading for blended full blocks (glass stays unshaded). */
function faceDarkening(normal: THREE.Vector3): number {
	const ax = Math.abs(normal.x),
		ay = Math.abs(normal.y),
		az = Math.abs(normal.z);
	const shade = ay >= ax && ay >= az ? (normal.y > 0 ? 1 : 0.5) : az >= ax ? 0.8 : 0.6;
	return 1 - shade;
}

interface Batch {
	material: THREE.Material;
	section: string;
	positions: number[];
	uvs: number[];
	edges: number[];
	corners: number[];
	cellY: number[];
	darken: number[];
	indices: number[];
	centers: number[];
	/** Each face's block, for exact back-to-front order between blocks. */
	cells: number[];
	/** Per-vertex layer ids, for faces outside the material's sampler list. */
	layers?: number[];
}

/** Keep one reference per visible face until material grouping determines the final buffer sizes. */
interface FaceBatch {
	material: THREE.Material;
	section: string;
	vertexCount: number;
	faces: Array<{ info: FaceInfo; x: number; y: number; z: number; mask: number; darken: number }>;
}

function batchGeometry(batches: FaceBatch[], water?: Batch) {
	let vertices = water?.cellY.length ?? 0;
	let faces = (water?.indices.length ?? 0) / 6;
	for (const batch of batches) {
		vertices += batch.vertexCount;
		faces += batch.faces.length;
	}
	const geometry = new THREE.BufferGeometry();
	const position = new THREE.Float32BufferAttribute(vertices * 3, 3);
	const uv = new THREE.Float32BufferAttribute(vertices * 2, 2);
	const edges = new THREE.Uint8BufferAttribute(vertices * 4, 4);
	const corners = new THREE.Uint8BufferAttribute(vertices * 4, 4);
	const cellY = new THREE.Float32BufferAttribute(vertices, 1);
	const shade = new THREE.Float32BufferAttribute(vertices, 1);
	const needsLayers = water ? batches.length > 0 || water.layers : batches.length > 1;
	const layers = needsLayers ? new THREE.Float32BufferAttribute(vertices, 1) : undefined;
	// All vertices are referenced. As in BufferGeometry.setIndex, 0xffff is reserved.
	const Index = vertices > 0xffff ? THREE.Uint32BufferAttribute : THREE.Uint16BufferAttribute;
	const indices = new Index(faces * 6, 1);
	const centers = new Float32Array(faces * 3);
	const cells = new Int32Array(faces * 3);
	let v = 0,
		index = 0,
		coord = 0;
	for (let layer = 0; layer < batches.length; layer++) {
		const batch = batches[layer];
		layers?.array.fill(layer, v, v + batch.vertexCount);
		for (const { info, x, y, z, mask, darken } of batch.faces) {
			const { face, center } = info;
			for (const i of info.indices) indices.array[index++] = v + i;
			for (const k of info.vertices) {
				const p = face.positions[k],
					tex = face.uvs[k];
				position.setXYZ(v, p.x + x, p.y + y, p.z + z);
				uv.setXY(v, tex.x, tex.y);
				if (mask) {
					edges.setXYZW(v, mask & 1, (mask >> 1) & 1, (mask >> 2) & 1, (mask >> 3) & 1);
					corners.setXYZW(v, (mask >> 4) & 1, (mask >> 5) & 1, (mask >> 6) & 1, (mask >> 7) & 1);
				}
				cellY.array[v] = y;
				shade.array[v++] = darken;
			}
			centers[coord] = center.x + x;
			centers[coord + 1] = center.y + y;
			centers[coord + 2] = center.z + z;
			cells[coord] = x;
			cells[coord + 1] = y;
			cells[coord + 2] = z;
			coord += 3;
		}
	}
	// Fluid vertices are already expanded, and always follow the material layers.
	if (water) {
		position.array.set(water.positions, v * 3);
		uv.array.set(water.uvs, v * 2);
		edges.array.set(water.edges, v * 4);
		corners.array.set(water.corners, v * 4);
		cellY.array.set(water.cellY, v);
		shade.array.set(water.darken, v);
		if (water.layers) layers?.array.set(water.layers, v);
		else layers?.array.fill(batches.length, v);
		for (const i of water.indices) indices.array[index++] = v + i;
		centers.set(water.centers, coord);
		cells.set(water.cells, coord);
	}
	geometry.setAttribute("position", position);
	geometry.setAttribute("uv", uv);
	geometry.setAttribute("aEdges", edges);
	geometry.setAttribute("aCorners", corners);
	geometry.setAttribute("aCellY", cellY);
	geometry.setAttribute("aDarken", shade);
	if (layers) geometry.setAttribute("aSurfaceLayer", layers);
	geometry.setIndex(indices);
	geometry.computeBoundingBox();
	geometry.computeBoundingSphere();
	return { geometry, centers, cells };
}

interface SurfaceTemplate {
	name: string;
	faces: SurfaceFace[];
	glass: boolean;
	shaded: boolean;
}

/** A map is one complete SurfaceIndex section. Generic iterables may span sections. */
export function buildGlassMeshes(
	getBlock: GetBlock,
	cells: Iterable<SurfaceCell> | Map<number, SurfaceCell>,
	templates: ReadonlyMap<string, SurfaceFace[]>,
	materials: ReadonlyMap<string, THREE.Material>,
	fluid?: SurfaceFluid
): THREE.Mesh[] {
	const batches = new Map<string, FaceBatch>();
	const models = new Map<string, SurfaceTemplate>();
	for (const [state, faces] of templates) {
		const name = baseName(state);
		models.set(state, {
			name,
			faces,
			glass: glassName.test(name),
			shaded: halfTransparentName.test(name),
		});
	}
	// Amortize a single padded grid over busy sections. Resolve only probed cells, caching
	// misses as null. Store the actual template since adjacent blocks can be different colors.
	const dense = cells instanceof Map && cells.size >= 128;
	const neighbors = new Array<SurfaceTemplate | null | undefined>(dense ? 18 ** 3 : 27);
	let batch: FaceBatch | undefined;
	for (const { x, y, z, state } of cells instanceof Map ? cells.values() : cells) {
		const model = models.get(state);
		if (!model) continue;
		const { name, faces, glass, shaded } = model;
		const section = `${x >> 4},${y >> 4},${z >> 4}`;
		const center = (x & 15) + 1 + 18 * ((z & 15) + 1 + 18 * ((y & 15) + 1));
		if (dense) neighbors[center] = model;
		else neighbors.fill(undefined);
		const match = (probe: Probe) => {
			// Custom models can extend beyond the padding. Never fold those offsets into a row.
			const slot = probe.slot < 0 ? -1 : dense ? center + probe.step : probe.slot;
			let neighbor = slot < 0 ? undefined : neighbors[slot];
			if (neighbor === undefined) {
				const offset = probe.offset;
				neighbor = models.get(getBlock(x + offset.x, y + offset.y, z + offset.z) || "") ?? null;
				if (slot >= 0) neighbors[slot] = neighbor;
			}
			return neighbor?.name === name ? neighbor.faces : null;
		};
		for (const face of faces) {
			const material = materials.get(face.texture);
			if (!material) continue;
			const info = prepareFace(face);
			if (glass || shaded) {
				const neighborFaces = match(info.neighbor);
				if (neighborFaces && hiddenGlassFace(face, neighborFaces)) continue;
			}
			if (batch?.material !== material || batch.section !== section) {
				const key = `${material.uuid}:${section}`;
				batch = batches.get(key);
				if (!batch) {
					batch = { material, section, faces: [], vertexCount: 0 };
					batches.set(key, batch);
				}
			}
			const mask = glass ? connectionMask(info, match) : 0;
			const darken = shaded ? faceDarkening(face.normal) : 0;
			batch.faces.push({ info, x, y, z, mask, darken });
			batch.vertexCount += info.vertices.length;
		}
	}
	const build = (batches: FaceBatch[], material: THREE.Material, name: string, water?: Batch) => {
		const { geometry, centers, cells } = batchGeometry(batches, water);
		const mesh = new THREE.Mesh(geometry, material);
		mesh.name = name;
		mesh.userData.surfaceMesh = true;
		installSurfaceSorting(mesh, centers, true, cells);
		return mesh;
	};
	const meshes: THREE.Mesh[] = [];
	const blended = new Map<string, FaceBatch[]>();
	for (const b of batches.values()) {
		const highlight = opaqueHighlights.get(b.material);
		if (highlight) meshes.push(build([b], highlight, "glass-opaque-highlights"));
		if (b.material.userData.surfaceLayer) {
			const section = blended.get(b.section) ?? [];
			blended.set(b.section, section);
			section.push(b);
		} else {
			// Even cutout glass can be faded by a schematic's opacity control. Sort
			// only once it actually needs blending, keeping the common cutout path fast.
			meshes.push(build([b], b.material, "connected-glass-and-portals"));
		}
	}
	if (fluid && !blended.has(fluid.batch.section)) blended.set(fluid.batch.section, []);
	for (const [key, section] of blended) {
		// Water sorts with the first group, which yields its texture units.
		const water = fluid?.batch.section === key ? fluid : undefined;
		let i = 0;
		do {
			const size = MAX_SURFACE_LAYERS - (i === 0 && water ? FLUID_UNITS : 0);
			const group = section.slice(i, i + size);
			const layers = group.map((b) => b.material);
			const fluidLayer = i === 0 ? water : undefined;
			const mesh = build(
				group,
				sortedSurfaceMaterial(layers, fluidLayer),
				"translucent-surfaces",
				fluidLayer?.batch
			);
			if (fluidLayer) mesh.userData.animatedSurface = fluidLayer.material.userData.animated();
			meshes.push(mesh);
			i += size;
		} while (i < section.length);
	}
	return meshes;
}
