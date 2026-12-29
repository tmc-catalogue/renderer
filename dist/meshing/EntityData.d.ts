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
/**
 * Plain text of a text component as `Component.getString()` gives it: a plain string,
 * a JSON or NBT compound with `text`/`translate` and `extra`, or a list of either.
 * NBT lists must hold one tag type, so mixed lists wrap entries as `{"": value}`.
 */
export declare function componentText(value: unknown, depth?: number): string;
/**
 * The entity's custom name as plain text with `§` formatting codes stripped, or "".
 * Handles every stored form: a plain string (before 1.13), a JSON text component
 * string (1.13 to 1.21.4) and an NBT text component (1.21.5 and later).
 */
export declare function customName(data: Record<string, any>): string;
/** Whether vanilla draws this entity upside down: a living mob named Dinnerbone or Grumm. */
export declare function isUpsideDown(id: string, data: Record<string, any>): boolean;
/**
 * Hitbox height in blocks, scaled for babies, slime size, phantom size, puffer state and
 * salmon size as the game does, or null when unknown (the caller measures the model).
 */
export declare function hitboxHeight(id: string, data: Record<string, any>): number | null;
export declare function hitboxScale(id: string, data: Record<string, any>): number;
export declare function mobSize(id: string): [number, number] | null;
export declare function sitsWhenRiding(id: string): boolean;
export declare function passengerOffset(vehicle: string, vehicleData: Record<string, any>, rider: string, riderData: Record<string, any>, index: number, count: number): {
    y: number;
    z: number;
} | null;
//# sourceMappingURL=EntityData.d.ts.map