export interface BlockStateParts {
    /** Namespaced id, e.g. "minecraft:oak_stairs". */
    id: string;
    properties: Record<string, string>;
}
/** Property names a block's blockstate definition uses, or null when it is unknown. */
export type BlockPropertyKeys = (id: string) => Promise<ReadonlySet<string> | null>;
/** Parse "oak_stairs[facing=east]" or "minecraft:stone" into an id and properties. */
export declare function parseBlockState(text: string): BlockStateParts;
/** "id[key=value,...]" with sorted keys, the form palette states use. */
export declare function formatBlockState({ id, properties }: BlockStateParts): string;
/** True when the state has the pattern's id and every property the pattern names. */
export declare function matchesBlockState(pattern: BlockStateParts, state: BlockStateParts): boolean;
/** Property names used by a resource-pack blockstate definition (variants and multipart). */
export declare function blockStatePropertyKeys(definition: unknown): Set<string>;
/**
 * The state a block becomes. With keepProperties, properties of the old block carry
 * over: all of them when both blocks have the same kind of shape (stairs to stairs,
 * so waterlogged and other non-visual properties stay too), otherwise only the ones
 * the new block's blockstate uses. Properties written in the target always win.
 */
export declare function replacementState(old: BlockStateParts, target: BlockStateParts, keepProperties: boolean, propertyKeys: BlockPropertyKeys): Promise<string>;
//# sourceMappingURL=BlockReplace.d.ts.map