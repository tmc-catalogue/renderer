export declare class UnihexDecoder {
    private workerLoad?;
    private worker?;
    private readonly sentArchives;
    private readonly localArchives;
    private readonly pending;
    private nextId;
    private disposed;
    lookup(archive: string, blob: Blob, codePoint: number): Promise<string | undefined>;
    dispose(): void;
    private startWorker;
    private requestGlyph;
    private stopWorker;
}
//# sourceMappingURL=UnihexDecoder.d.ts.map