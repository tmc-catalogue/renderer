import type { SchematicWrapper } from "../nucleationExports";
import { type BlockBounds, type BlockPosition, type PaletteEntry } from "./BlockStates";
import { NucleationSnapshot } from "./NucleationSnapshot";
import type { FluidStateFilter } from "./FluidStateLookup";
export { isAirBlock, paletteState, type BlockBounds, type BlockPosition, type PaletteEntry, } from "./BlockStates";
export type IndexedBlock = [number, number, number, number];
export type IndexedBlocks = Int32Array | Uint32Array | IndexedBlock[];
type ChunkIterator<Chunk> = {
    has_next(): boolean;
    next(): Chunk | undefined | null;
    free?(): void;
};
export declare function readChunks<Chunk>(iterator: ChunkIterator<Chunk>): Generator<Chunk>;
export declare function fluidPaletteStates(palette: readonly PaletteEntry[]): string[];
/** A dense grid is fast for compact builds. Bound its memory and the work spent scanning air. */
export declare function canMeshDenseVolume([x, y, z]: BlockPosition, occupied: number): boolean;
type ReadBlock = (x: number, y: number, z: number, index: number) => void;
type MemoizeState = (position: BlockPosition, read: () => string | undefined) => string | undefined;
export declare function forEachIndexedBlock(blocks: IndexedBlocks, read: ReadBlock): void;
/** Indexed WASM reads carry region-local indices. Translate entire chunks with
 * palette translations and only request full states for ambiguous cells. */
export declare class SchematicBlocks {
    private readonly schematic;
    readonly palette: PaletteEntry[];
    private readonly regions?;
    private readonly indices?;
    private readonly hasOtherAir;
    private readonly hasOccupiedZero;
    private readonly defaultAirSlots;
    private readonly priorities?;
    private pointSnapshot?;
    private pointRegions?;
    constructor(schematic: SchematicWrapper);
    readState(x: number, y: number, z: number, memoize?: MemoizeState): string | undefined;
    private coveringPointRegions;
    readBlockEntity(x: number, y: number, z: number, matches?: (id: string) => boolean, readOwner?: ReturnType<NucleationSnapshot["createBlockEntityReader"]>): any;
    createBlockEntityReader(): (position: BlockPosition) => {
        id: string;
        position: BlockPosition;
        nbt: Record<string, unknown>;
    } | undefined;
    private resolvePriority;
    private readSnapshotState;
    readChunk(origin: BlockPosition, size: BlockPosition, indexed?: IndexedBlocks): Int32Array | IndexedBlock[];
    private readMixedChunk;
    private readPointIndex;
    private matchIndex;
    create_lazy_chunk_iterator(...args: [
        ...Parameters<SchematicWrapper["create_lazy_chunk_iterator"]>,
        FluidStateFilter["bounds"]?
    ]): import("nucleation").LazyChunkIterator | {
        has_next: () => boolean;
        total_chunks: () => number;
        next: () => {
            chunk_x: any;
            chunk_y: any;
            chunk_z: any;
            blocks: any;
        } | undefined;
        free: () => void;
    };
    private clippedChunks;
    forEachBlock(read: ReadBlock, source?: Pick<SchematicBlocks, "create_lazy_chunk_iterator">, bounds?: FluidStateFilter["bounds"]): void;
    readBounds(bounds?: FluidStateFilter["bounds"]): (BlockBounds & {
        blockCount: number;
    }) | null;
}
//# sourceMappingURL=SchematicBlocks.d.ts.map