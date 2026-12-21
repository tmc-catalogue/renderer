import type { BlockPosition } from "../meshing/BlockStates";
type Properties = Readonly<Record<string, string>>;
type AddItem = (id: string, quantity?: number) => void;
type AddNote = (message: string) => void;
/** Expected counterpart for a door, bed or two-block plant with an explicit part. */
export declare function materialCompanion(key: string, props: Properties): {
    offset: BlockPosition;
    properties: Record<string, string>;
} | undefined;
/** Returns true for a vanilla block with an explicit rule. Item IDs here are unnamespaced. */
export declare function collectVanillaMaterial(key: string, props: Properties, add: AddItem, note: AddNote): boolean;
export {};
//# sourceMappingURL=MaterialRules.d.ts.map