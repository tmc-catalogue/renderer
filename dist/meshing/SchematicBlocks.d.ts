import type { SchematicWrapper } from "../nucleationExports";
export type BlockPosition = [number, number, number];
export type IndexedBlock = [number, number, number, number];
export type IndexedBlocks = Int32Array | Uint32Array | IndexedBlock[];
export type BlockBounds = {
    min: BlockPosition;
    max: BlockPosition;
};
export interface PaletteEntry {
    name?: string;
    Name?: string;
    properties?: Record<string, string>;
    Properties?: Record<string, string>;
}
export declare function fluidPaletteStates(palette: readonly PaletteEntry[]): string[];
/** A dense grid is fast for compact builds. Bound its memory and the work spent scanning air. */
export declare function canMeshDenseVolume([x, y, z]: BlockPosition, occupied: number): boolean;
type ReadBlock = (x: number, y: number, z: number, index: number) => void;
export declare const isAirBlock: (name: string) => boolean;
export declare function forEachIndexedBlock(blocks: IndexedBlocks, read: ReadBlock): void;
/** Indexed WASM reads carry region-local indices. Translate entire chunks with
 * palette translations and only request full states for ambiguous cells. */
export declare class SchematicBlocks {
    private readonly schematic;
    readonly palette: PaletteEntry[];
    private readonly regions?;
    private readonly indices?;
    private readonly hasOtherAir;
    constructor(schematic: SchematicWrapper);
    readChunk(origin: BlockPosition, size: BlockPosition, indexed?: IndexedBlocks): Int32Array | IndexedBlock[];
    private readMixedChunk;
    private readPointIndex;
    private matchIndex;
    create_lazy_chunk_iterator(...args: Parameters<SchematicWrapper["create_lazy_chunk_iterator"]>): import("nucleation").LazyChunkIterator | {
        has_next: () => boolean;
        total_chunks: () => number;
        next: () => any;
        free: () => void;
    };
    forEachBlock(read: ReadBlock, source?: Pick<SchematicBlocks, "create_lazy_chunk_iterator">): void;
    readBounds(): (BlockBounds & {
        blockCount: number;
    }) | null;
}
export {};
//# sourceMappingURL=SchematicBlocks.d.ts.map