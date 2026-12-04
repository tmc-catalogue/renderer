import type { SchematicWrapper } from "../nucleationExports";
import { type BlockBounds, type BlockPosition } from "./BlockStates";
export declare function writeRegionalBlocks(wrapper: SchematicWrapper, updates: ReadonlyArray<readonly [BlockPosition, string]>, nbt?: Record<string, string>): void;
export declare function replaceRegionalBlock(wrapper: SchematicWrapper, oldName: string, newBlock: string, bounds: BlockBounds, flattened?: boolean): boolean;
export declare function allocatedCopyBounds(wrapper: SchematicWrapper, clip?: BlockBounds, schematicRevision?: number): BlockBounds | null;
export declare function copySchematicRegion(source: SchematicWrapper, destination: SchematicWrapper, bounds: BlockBounds, target: BlockPosition, excludedBlocks: readonly string[], layerClip?: BlockBounds): void;
//# sourceMappingURL=RegionalEdits.d.ts.map