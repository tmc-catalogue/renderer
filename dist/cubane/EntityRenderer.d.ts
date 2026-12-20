import * as THREE from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
export declare function hasEntityModel(name: string): boolean;
/** Every model name in the bundle, without loading any model data. */
export declare function entityModelNames(): readonly string[];
/** The model's GLB bytes, fetched once and shared by every caller. */
export declare function loadEntityModelData(name: string): Promise<ArrayBuffer> | null;
/** Raw models use block units and a feet origin. Block attachments add their own offset. */
export declare function loadEntityModel(name: string, loader?: GLTFLoader): Promise<THREE.Group<THREE.Object3DEventMap> | null>;
export declare class EntityRenderer {
    private debug;
    private loader;
    private modelCache;
    constructor();
    /**
     * Create a THREE.js mesh for the given entity
     */
    createEntityMesh(entityName: string): Promise<THREE.Object3D | null>;
    /**
     * Preload specific models for better performance
     */
    preloadModels(entityNames: string[]): Promise<void>;
    /**
     * Set debug mode
     */
    setDebug(debug: boolean): void;
}
//# sourceMappingURL=EntityRenderer.d.ts.map