import type { SchematicWrapper } from "../nucleationExports";
import type { BlockBounds } from "./BlockStates";
export declare function nativeLoadRevision(schematic: SchematicWrapper): number;
/** Track changes that can resize a named region without increasing native allocated volume. */
export declare function nativeRegionGeometryRevision(schematic: SchematicWrapper): number | undefined;
export declare function rememberRegionOrder(schematic: SchematicWrapper, names: readonly string[]): void;
export declare function prioritizedRegionNames(schematic: SchematicWrapper, names: string[]): string[];
export declare function nativeRegionBounds(schematic: SchematicWrapper, name: string, primary: boolean): BlockBounds | undefined;
//# sourceMappingURL=RegionOrder.d.ts.map