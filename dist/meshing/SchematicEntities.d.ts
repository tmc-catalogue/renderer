import * as THREE from "three";
import { EntityHitboxes } from "./EntityHitboxes";
import { EntityPicking } from "./EntityPicking";
import { type EntityRecord } from "./EntityData";
interface Assets {
    block(state: string): Promise<THREE.Object3D | null>;
    texture(path: string): Promise<THREE.Texture>;
    item?(id: string): Promise<THREE.Object3D | null>;
}
type Data = Record<string, any>;
export declare class SchematicEntities {
    private assets;
    hitboxes?: EntityHitboxes;
    readonly picking: EntityPicking;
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
    private itemModel;
    private ownModel;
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
/** Models an entity will most likely ask for, so they can be fetched together up front. */
export declare function modelsFor(id: string, data: Data, out?: Set<string>, depth?: number): Set<string>;
export {};
//# sourceMappingURL=SchematicEntities.d.ts.map