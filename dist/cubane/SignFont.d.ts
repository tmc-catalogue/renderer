import type { AssetLoader } from "./AssetLoader";
export declare const DEFAULT_SIGN_FONT = "minecraft:default";
export type BitmapGlyph = {
    kind: "bitmap";
    image: Pick<ImageData, "data" | "width">;
    x: number;
    y: number;
    width: number;
    height: number;
    scale: number;
    ascent: number;
    advance: number;
    implicit?: boolean;
    vanilla?: boolean;
};
export type OutlineGlyph = {
    kind: "outline";
    family: string;
    size: number;
    shiftX: number;
    shiftY: number;
};
export type SignGlyph = BitmapGlyph | OutlineGlyph | {
    kind: "space";
    advance: number;
};
export declare class SignFont {
    private readonly assets;
    private readonly definitions;
    private readonly providers;
    private readonly readers;
    private readonly textures;
    private readonly outlines;
    private readonly glyphs;
    private readonly hexArchives;
    private readonly unihex;
    private readonly faces;
    private disposed;
    constructor(assets: AssetLoader);
    dispose(): void;
    getGlyph(font: string, codePoint: number): Promise<SignGlyph | undefined>;
    private findGlyph;
    private resolveProviders;
    private readDefinitions;
    private readProvider;
    private getTexture;
    private bitmapProvider;
    private hexProvider;
    private decodeHexGlyph;
    private legacyProvider;
    private outlineProvider;
    private loadOutline;
}
//# sourceMappingURL=SignFont.d.ts.map