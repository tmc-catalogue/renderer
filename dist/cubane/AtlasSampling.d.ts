import * as THREE from "three";
/**
 * Atlas layout and sampling limits that keep block textures from bleeding into
 * their atlas neighbours.
 *
 * Tiles sit on a 16px grid with 16px of gutter between them, so every tile stays
 * whole and aligned down to mip level 4 (16px tile -> 1px). Each gutter is filled
 * with the edge texels of the tiles on either side (half each), at every level.
 *
 * Sampling never goes past ATLAS_MIP_CAP: at level 3 a 16px tile is 2x2 texels and
 * still has a 1-texel gutter of its own colour on every side, so bilinear and
 * anisotropic taps near a block edge land on the block's own colours. Past it a
 * tile has no gutter left and edges pick up the neighbouring tile's colour, which
 * showed as coloured lines along every block edge at distance and grazing angles.
 */
export declare const ATLAS_PADDING = 16;
export declare const ATLAS_ALIGN = 16;
export declare const ATLAS_MIP_CAP = 3;
/** Material define that switches the map/emissive sampling to the capped version. */
export declare const ATLAS_SAMPLING_DEFINE = "ATLAS_GRAD_CAP";
/**
 * Teach the built-in map and emissive map chunks the capped sampling, behind a
 * define, so only materials that opt in change. Materials keep the prototype's
 * onBeforeCompile, which keeps them mergeable and shareable like before.
 */
export declare function installAtlasSamplingChunks(): void;
/** Opt a material that samples the block atlas into capped sampling. */
export declare function useCappedAtlasSampling(material: THREE.Material): void;
/** Whether a material was opted into capped atlas sampling. */
export declare function hasCappedAtlasSampling(material: THREE.Material): boolean;
/**
 * MeshStandardMaterial.copy (and so clone) resets `defines`, so a clone of an atlas
 * material drops the opt-in. Call after cloning one.
 */
export declare function carryAtlasSampling(from: THREE.Material, to: THREE.Material): void;
//# sourceMappingURL=AtlasSampling.d.ts.map