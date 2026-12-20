import * as THREE from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
// Built by scripts/entity-models-plugin.mjs from models.json: the names ship with the
// bundle, each model's data is its own chunk fetched the first time it is needed.
import { names, loaders } from "virtual:entity-models";

const available = new Set<string>(names);
const pending = new Map<string, Promise<ArrayBuffer>>();

export function hasEntityModel(name: string): boolean {
	return available.has(name);
}

/** Every model name in the bundle, without loading any model data. */
export function entityModelNames(): readonly string[] {
	return names;
}

/** The model's GLB bytes, fetched once and shared by every caller. */
export function loadEntityModelData(name: string): Promise<ArrayBuffer> | null {
	if (!hasEntityModel(name)) return null;
	let data = pending.get(name);
	if (!data) {
		data = loaders[name]().then(({ default: base64 }) => {
			const binary = atob(base64);
			const bytes = new Uint8Array(binary.length);
			for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
			return bytes.buffer;
		});
		// A failed fetch (offline, deploy swapped chunks) may succeed on a later try.
		data.catch(() => pending.delete(name));
		pending.set(name, data);
	}
	return data;
}

/** Raw models use block units and a feet origin. Block attachments add their own offset. */
export async function loadEntityModel(name: string, loader = new GLTFLoader()) {
	const data = loadEntityModelData(name);
	if (!data) return null;
	// The parser keeps views into the buffer, so give each parse its own copy.
	return (await loader.parseAsync((await data).slice(0), "")).scene;
}

export class EntityRenderer {
	private debug: boolean = false;
	private loader: GLTFLoader;
	private modelCache: Map<string, THREE.Object3D> = new Map();

	constructor() {
		this.loader = new GLTFLoader();
	}

	/**
	 * Create a THREE.js mesh for the given entity
	 */
	public async createEntityMesh(entityName: string): Promise<THREE.Object3D | null> {
		// Check cache first
		if (this.modelCache.has(entityName)) {
			if (this.debug) console.log(`Using cached model for ${entityName}`);
			return this.modelCache.get(entityName)!.clone();
		}

		try {
			const model = await loadEntityModel(entityName, this.loader);
			if (!model) return null;
			model.traverse((child) => {
				if (!(child instanceof THREE.Mesh)) return;
				const material = child.material as THREE.MeshStandardMaterial;
				if (material.map) material.map.colorSpace = THREE.LinearSRGBColorSpace;
				if (material.emissiveMap) material.emissiveMap.colorSpace = THREE.LinearSRGBColorSpace;
			});
			const group = new THREE.Group();
			model.position.set(0, -0.5, 0);
			group.add(model);
			this.modelCache.set(entityName, group);
			return group.clone();
		} catch (error) {
			console.error(`Failed to create mesh for entity ${entityName}:`, error);
			return null;
		}
	}

	/**
	 * Preload specific models for better performance
	 */
	public async preloadModels(entityNames: string[]): Promise<void> {
		const promises = entityNames.map((name) => this.createEntityMesh(name));
		await Promise.all(promises);
		if (this.debug) console.log(`Preloaded ${entityNames.length} models`);
	}

	/**
	 * Set debug mode
	 */
	public setDebug(debug: boolean): void {
		this.debug = debug;
	}
}
