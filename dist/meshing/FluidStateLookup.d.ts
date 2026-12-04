import { type BlockPosition, type IndexedBlocks, type SchematicBlocks } from "./SchematicBlocks";
import type { GetBlock } from "./WaterMesher";
export { fluidPaletteStates } from "./SchematicBlocks";
export interface FluidStateFilter {
    bounds?: {
        enabled?: boolean;
        min: {
            x: number;
            y: number;
            z: number;
        };
        max: {
            x: number;
            y: number;
            z: number;
        };
    };
    hiddenCells?: ReadonlySet<string>;
}
/** Build the fluid scan's lookup with chunk-level WASM calls. */
export declare function createFluidStateLookup(schematic: Pick<SchematicBlocks, "create_lazy_chunk_iterator">, states: readonly string[], sx: number, sy: number, sz: number, filter?: FluidStateFilter, origin?: BlockPosition): GetBlock;
export declare function createFluidTileLookup(blocks: IndexedBlocks, states: readonly string[], size: BlockPosition, filter: FluidStateFilter, origin: BlockPosition): GetBlock;
//# sourceMappingURL=FluidStateLookup.d.ts.map