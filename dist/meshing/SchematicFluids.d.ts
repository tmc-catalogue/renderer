import { type FluidStateFilter } from "./FluidStateLookup";
import { type FluidBuildResult, type FluidTextures } from "./WaterMesher";
import { type BlockPosition, type SchematicBlocks } from "./SchematicBlocks";
export declare function buildSchematicFluidMeshes(blocks: SchematicBlocks, origin: BlockPosition, size: BlockPosition, filter: FluidStateFilter, getTextures: () => FluidTextures, occupied?: number): FluidBuildResult;
//# sourceMappingURL=SchematicFluids.d.ts.map