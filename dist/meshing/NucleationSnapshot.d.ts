import type { SchematicWrapper } from "../nucleationExports";
import { type BlockBounds, type BlockPosition } from "./BlockStates";
export type BlockState = {
    name: string;
    properties: Record<string, string>;
};
type BlockEntity = {
    id: string;
    position: BlockPosition;
    payload: Uint8Array;
};
type Entity = {
    position: BlockPosition;
    payload: Uint8Array;
};
declare class SnapshotReader {
    readonly bytes: Uint8Array;
    offset: number;
    readonly view: DataView;
    constructor(bytes: Uint8Array);
    u32(): number;
    length(): number;
    take(length: number): Uint8Array;
    string(): string;
    point(): BlockPosition;
    skipNbtMap(entity: boolean): void;
    readNbtMap(): Record<string, unknown>;
    private readNbt;
    private readNbtNumber;
    private skipNbt;
}
declare class SnapshotRegion {
    readonly name: string;
    readonly min: BlockPosition;
    private readonly size;
    private readonly blockBytes;
    private readonly palette;
    readonly max: BlockPosition;
    readonly blockEntities: Map<string, BlockEntity>;
    readonly entities: Entity[];
    private readonly blocks;
    private readonly stateIndices;
    private readonly airIndex;
    constructor(name: string, min: BlockPosition, size: BlockPosition, blockBytes: Uint8Array, palette: BlockState[]);
    static read(reader: SnapshotReader): SnapshotRegion;
    static create(name: string, min: BlockPosition, max: BlockPosition): SnapshotRegion;
    expand(min: BlockPosition, max: BlockPosition): SnapshotRegion;
    private indexState;
    private offset;
    get(position: BlockPosition): BlockState;
    set(position: BlockPosition, state: BlockState): void;
    forEachCell(bounds: BlockBounds, visit: (p: BlockPosition, state: BlockState) => void, cells?: "all" | "occupied" | "explicit"): void;
    write(output: Uint8Array[]): void;
}
export declare class NucleationSnapshot {
    readonly regions: SnapshotRegion[];
    private readonly metadata;
    private readonly tail;
    constructor(wrapper: SchematicWrapper);
    covering(position: BlockPosition): SnapshotRegion[];
    readState(position: BlockPosition): BlockState | undefined;
    readBlockEntity(position: BlockPosition, matches: (id: string) => boolean): {
        id: string;
        position: BlockPosition;
        nbt: Record<string, unknown>;
    } | undefined;
    private findBlockEntity;
    createBlockEntityReader(): (position: BlockPosition) => {
        id: string;
        position: BlockPosition;
        nbt: Record<string, unknown>;
    } | undefined;
    addRegion(name: string, min: BlockPosition, max: BlockPosition): SnapshotRegion;
    addEntity({ position, payload }: Entity, offset: BlockPosition): void;
    applyTo(wrapper: SchematicWrapper): void;
}
export {};
//# sourceMappingURL=NucleationSnapshot.d.ts.map