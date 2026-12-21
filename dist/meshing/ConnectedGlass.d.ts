import * as THREE from "three";
import type { ProcessedBlockGeometry } from "../types";
import type { GetBlock } from "./WaterMesher";
import type { SurfaceCell } from "./SurfaceIndex";
export declare function isGlass(state: string): boolean;
/**
 * Blended blocks share one depth-sorted pass: separate meshes can only be ordered
 * as a whole, so slime behind a portal painted over it from every angle.
 */
export declare function isSurfaceBlock(state: string): boolean;
export interface SurfaceFace {
    positions: THREE.Vector3[];
    uvs: THREE.Vector2[];
    normal: THREE.Vector3;
    box: THREE.Box3;
    texture: string;
}
/** Keep the resource pack's geometry, rotations, pane arms, and face UVs. */
export declare function surfaceFaces(parts: ProcessedBlockGeometry[]): SurfaceFace[];
/** A boundary face is hidden only by the same glass, with matching face coverage. */
export declare function hiddenGlassFace(face: SurfaceFace, neighbors: SurfaceFace[]): boolean;
export declare function glassConnections(face: SurfaceFace, state: string, x: number, y: number, z: number, getBlock: GetBlock, templates: ReadonlyMap<string, SurfaceFace[]>, names?: ReadonlyMap<string, string>): number[];
export declare function makeGlassMaterial(map: THREE.Texture, connected: boolean, clip?: {
    value: THREE.Vector2;
}, source?: THREE.Material): THREE.MeshBasicMaterial;
/** Texture units a section's blended surfaces may share (WebGL2 guarantees 16). */
export declare const MAX_SURFACE_LAYERS = 15;
export interface SurfaceFluid {
    material: THREE.ShaderMaterial;
    clip: {
        value: THREE.Vector2;
    };
    batch: Batch;
}
/**
 * One material sampling every blended surface texture of a section, so all of
 * its translucent faces (portal, slime, honey, stained glass) are drawn as one
 * depth-sorted mesh instead of mesh-ordered layers.
 */
export declare function sortedSurfaceMaterial(layers: THREE.Material[], fluid?: Omit<SurfaceFluid, "batch">): THREE.MeshBasicMaterial;
/** Water faces join the section's sorted surfaces, keyed like glass by their cell. */
export declare function fluidSurfaceBatches(meshes: THREE.Mesh[]): Map<string, Batch>;
interface Batch {
    material: THREE.Material;
    section: string;
    positions: number[];
    uvs: number[];
    edges: number[];
    corners: number[];
    cellY: number[];
    darken: number[];
    indices: number[];
    centers: number[];
    /** Each face's block, for exact back-to-front order between blocks. */
    cells: number[];
    /** Per-vertex layer ids, for faces outside the material's sampler list. */
    layers?: number[];
}
/** A map is one complete SurfaceIndex section. Generic iterables may span sections. */
export declare function buildGlassMeshes(getBlock: GetBlock, cells: Iterable<SurfaceCell> | Map<number, SurfaceCell>, templates: ReadonlyMap<string, SurfaceFace[]>, materials: ReadonlyMap<string, THREE.Material>, fluid?: SurfaceFluid): THREE.Mesh[];
export {};
//# sourceMappingURL=ConnectedGlass.d.ts.map