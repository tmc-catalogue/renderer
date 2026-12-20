import * as THREE from "three";
export interface EntityRecord {
    id: string;
    position: number[];
    nbt?: string | Record<string, unknown>;
}
export declare function decodeEntityNbt(raw: EntityRecord["nbt"]): Record<string, any>;
export declare function vanillaId(id: unknown): string;
export declare function modelName(id: string, data: Record<string, any>): string;
export declare function vector(value: unknown, length: number): value is number[];
export declare function applyDisplayTransform(root: THREE.Object3D, t: any): void;
//# sourceMappingURL=EntityData.d.ts.map