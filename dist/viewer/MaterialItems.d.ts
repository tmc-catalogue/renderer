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
export declare function getBlockDisplay(id: string): MinecraftDisplay;
export declare function countMaterialItems(blockCounts: readonly {
    id: string;
    count: number;
}[]): MaterialItemCount[];
//# sourceMappingURL=MaterialItems.d.ts.map