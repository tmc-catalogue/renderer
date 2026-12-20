import * as THREE from "three";
import { type EntityRecord } from "./EntityData";
interface Assets {
    block(state: string): Promise<THREE.Object3D | null>;
    texture(path: string): Promise<THREE.Texture>;
}
export declare class SchematicEntities {
    private assets;
    private models;
    private sprites;
    private paintings;
    private textures;
    constructor(assets: Assets);
    dispose(): void;
    private model;
    private item;
    private frameParts;
    private framePieces;
    private frame;
    private block;
    private label;
    private packMaps;
    private skin;
    private variants;
    private variant;
    private equipment;
    private nautilus;
    private visual;
    private entity;
    build(records: EntityRecord[], bounds: {
        enabled?: boolean;
        min: THREE.Vector3;
        max: THREE.Vector3;
    }, cancelled: () => boolean): Promise<THREE.Group<THREE.Object3DEventMap>[]>;
}
export {};
//# sourceMappingURL=SchematicEntities.d.ts.map