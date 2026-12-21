export interface MinecraftDisplay {
    name: string;
    /** URL of a rendered vanilla sprite, when available. */
    iconUrl: string | null;
}
export interface MaterialItemCount extends MinecraftDisplay {
    id: string;
    count: number;
    /** Maximum items per stack, when known. */
    stackSize: number | null;
    /** Compact inventory breakdown, e.g. "1 sh + 20 st + 41". */
    packing: string;
}
/** A setup requirement associated with blocks or entities in the schematic. */
export interface MaterialNote extends MinecraftDisplay {
    id: string;
    count: number;
    message: string;
}
export interface MaterialList {
    items: MaterialItemCount[];
    notes: MaterialNote[];
}
interface MaterialBlockCount {
    id: string;
    count: number;
    properties?: Readonly<Record<string, string>>;
}
export declare function getBlockDisplay(id: string): MinecraftDisplay;
export declare function countMaterialItems(blockCounts: readonly MaterialBlockCount[]): MaterialItemCount[];
export declare function countMaterialList(blockCounts: readonly MaterialBlockCount[], extraItems?: ReadonlyMap<string, number>, extraNotes?: readonly Pick<MaterialNote, "id" | "count" | "message">[]): MaterialList;
/** Every block id the bundled Minecraft metadata knows (air variants left out), by display name. */
export declare function listBlocks(): readonly {
    id: string;
    name: string;
}[];
/** True when the bundled metadata lists the block id. */
export declare function isKnownBlock(id: string): boolean;
export declare function isKnownItem(id: string): boolean;
export {};
//# sourceMappingURL=MaterialItems.d.ts.map