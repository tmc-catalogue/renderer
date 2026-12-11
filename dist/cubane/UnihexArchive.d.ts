export type UnihexRequest = {
    id: number;
    archive: string;
    codePoint: number;
    blob?: Blob;
};
export type UnihexResponse = {
    id: number;
    glyph: string | undefined;
};
export declare function readUnihexArchive(blob: Blob): Promise<Map<number, string>>;
//# sourceMappingURL=UnihexArchive.d.ts.map