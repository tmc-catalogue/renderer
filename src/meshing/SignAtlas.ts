import * as THREE from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";

const MAX_ATLAS_SIDE = 4096;

type SignPart = {
	root: THREE.Object3D;
	mesh: THREE.Mesh;
	canvas: CanvasImageSource & { width: number; height: number };
};

/** Signs with equal material state and canvas size can share an atlas. */
function atlasKey(mesh: THREE.Mesh, canvas: { width: number; height: number }): string {
	const material = mesh.material as THREE.MeshStandardMaterial;
	const map = material.map!;
	return [
		material.type,
		material.transparent,
		material.alphaTest,
		material.side,
		material.opacity,
		material.emissiveIntensity,
		!!material.emissiveMap,
		material.color?.getHexString(),
		material.emissive?.getHexString(),
		map.magFilter,
		map.minFilter,
		map.generateMipmaps,
		map.colorSpace,
		map.flipY,
		canvas.width,
		canvas.height,
		Object.keys(mesh.geometry.attributes).sort().join(","),
		!!mesh.geometry.index,
	].join("|");
}

function signPart(root: THREE.Object3D): SignPart | null {
	const meshes: THREE.Mesh[] = [];
	root.traverse((child) => {
		if (child instanceof THREE.Mesh) meshes.push(child);
	});
	if (meshes.length !== 1) return null;
	const [mesh] = meshes;
	const material = mesh.material;
	if (
		!(material instanceof THREE.MeshStandardMaterial) ||
		material.onBeforeCompile !== THREE.Material.prototype.onBeforeCompile
	)
		return null;
	const canvas = material.map?.image as SignPart["canvas"] | undefined;
	if (!canvas || !(canvas.width > 0) || !(canvas.height > 0) || material.map!.generateMipmaps)
		return null;
	const uv = mesh.geometry.getAttribute("uv");
	if (!uv) return null;
	for (let i = 0; i < uv.array.length; i++) if (uv.array[i] < 0 || uv.array[i] > 1) return null;
	return { root, mesh, canvas };
}

/**
 * Every sign carries its own text canvas, so each was a separate draw. Pack the
 * canvases of compatible signs into shared atlases and merge their geometry.
 * Signs that do not fit the pattern are returned unchanged.
 */
export function atlasSigns(signs: THREE.Object3D[]): THREE.Object3D[] {
	const out: THREE.Object3D[] = [];
	const groups = new Map<string, SignPart[]>();
	for (const root of signs) {
		const part = signPart(root);
		if (!part) {
			out.push(root);
			continue;
		}
		const key = atlasKey(part.mesh, part.canvas);
		const group = groups.get(key);
		if (group) group.push(part);
		else groups.set(key, [part]);
	}
	for (const parts of groups.values()) {
		if (parts.length === 1) {
			out.push(parts[0].root);
			continue;
		}
		const { width, height } = parts[0].canvas;
		const cols = Math.max(1, Math.floor(MAX_ATLAS_SIDE / width));
		const rows = Math.max(1, Math.floor(MAX_ATLAS_SIDE / height));
		for (let start = 0; start < parts.length; start += cols * rows)
			out.push(buildAtlas(parts.slice(start, start + cols * rows), width, height, cols));
	}
	return out;
}

function buildAtlas(parts: SignPart[], width: number, height: number, maxCols: number): THREE.Mesh {
	const cols = Math.min(maxCols, Math.ceil(Math.sqrt(parts.length)));
	const rows = Math.ceil(parts.length / cols);
	const canvas = document.createElement("canvas");
	canvas.width = cols * width;
	canvas.height = rows * height;
	const context = canvas.getContext("2d")!;
	const source = parts[0].mesh.material as THREE.MeshStandardMaterial;
	const glow = source.emissiveMap ? document.createElement("canvas") : null;
	if (glow) {
		glow.width = canvas.width;
		glow.height = canvas.height;
	}
	const glowContext = glow?.getContext("2d");
	const flipY = source.map!.flipY;
	const geometries = parts.map(({ root, mesh, canvas: sign }, i) => {
		const col = i % cols,
			row = Math.floor(i / cols);
		context.drawImage(sign, col * width, row * height);
		if (glowContext) {
			const emission = (mesh.material as THREE.MeshStandardMaterial).emissiveMap!;
			glowContext.drawImage(emission.image as CanvasImageSource, col * width, row * height);
		}
		root.updateMatrixWorld(true);
		const geometry = mesh.geometry.clone().applyMatrix4(mesh.matrixWorld);
		const uv = geometry.getAttribute("uv") as THREE.BufferAttribute;
		// A flipped texture puts canvas row 0 at v = 1.
		const cellV = flipY ? rows - 1 - row : row;
		for (let k = 0; k < uv.count; k++)
			uv.setXY(k, (col + uv.getX(k)) / cols, (cellV + uv.getY(k)) / rows);
		return geometry;
	});
	const atlasTexture = (image: HTMLCanvasElement) => {
		const texture = new THREE.CanvasTexture(image);
		texture.magFilter = source.map!.magFilter;
		texture.minFilter = source.map!.minFilter;
		texture.generateMipmaps = false;
		texture.colorSpace = source.map!.colorSpace;
		texture.flipY = flipY;
		return texture;
	};
	const material = source.clone();
	material.map = atlasTexture(canvas);
	material.emissiveMap = glow && atlasTexture(glow);
	material.addEventListener("dispose", () => {
		material.map?.dispose();
		material.emissiveMap?.dispose();
	});
	const merged = mergeGeometries(geometries)!;
	geometries.forEach((geometry) => geometry.dispose());
	// The sign renderer caches text textures across signs and loads; the source
	// parts were never drawn, so leaving them to the collector costs no GPU memory.
	merged.computeBoundingSphere();
	const mesh = new THREE.Mesh(merged, material);
	mesh.name = "signs";
	return mesh;
}
