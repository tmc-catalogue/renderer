import * as THREE from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import models from "./models.json";

export function hasEntityModel(name: string): boolean {
	return Object.prototype.hasOwnProperty.call(models, name);
}

/** Raw models use block units and a feet origin. Block attachments add their own offset. */
export async function loadEntityModel(name: string, loader = new GLTFLoader()) {
	if (!hasEntityModel(name)) return null;
	const binary = atob((models as Record<string, string>)[name]);
	const bytes = Uint8Array.from(binary, (c) => c.charCodeAt(0));
	return (await loader.parseAsync(bytes.buffer, "")).scene;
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
