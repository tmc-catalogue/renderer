export type BlockPosition = [number, number, number];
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
export declare const isAirBlock: (name: string) => boolean;
export declare function paletteState(entry: PaletteEntry): string;
export declare function containsCell(bounds: BlockBounds, x: number, y: number, z: number): boolean;
//# sourceMappingURL=BlockStates.d.ts.map