import * as THREE from "three";
import type { SurfaceCell } from "./SurfaceIndex";
export declare function endSurfaceKind(state: string): "end_portal" | "end_gateway" | undefined;
/** End portal and gateway models contain no elements: the block entity supplies the surface. */
export declare function buildEndPortalMesh(cells: Iterable<SurfaceCell>, material: THREE.ShaderMaterial, animate: boolean): THREE.Mesh | null;
export declare function makeEndPortalMaterial(sky: THREE.Texture, portal: THREE.Texture, clip?: {
    value: THREE.Vector2;
}): THREE.ShaderMaterial;
//# sourceMappingURL=EndPortal.d.ts.map