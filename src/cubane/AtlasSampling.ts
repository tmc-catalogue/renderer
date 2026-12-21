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
export const ATLAS_PADDING = 16;
export const ATLAS_ALIGN = 16;
export const ATLAS_MIP_CAP = 3;

/** Longest sampling footprint, in level-0 texels, that stays inside the cap. */
const GRAD_CAP_TEXELS = (1 << ATLAS_MIP_CAP).toFixed(1);

/** Material define that switches the map/emissive sampling to the capped version. */
export const ATLAS_SAMPLING_DEFINE = "ATLAS_GRAD_CAP";

const MAP_SAMPLE = "vec4 sampledDiffuseColor = texture2D( map, vMapUv );";
const MAP_SAMPLE_CAPPED = /* glsl */ `
	#ifdef ${ATLAS_SAMPLING_DEFINE}
		vec4 sampledDiffuseColor = atlasSampleCapped( map, vMapUv );
	#else
		${MAP_SAMPLE}
	#endif`;

const EMISSIVE_SAMPLE = "vec4 emissiveColor = texture2D( emissiveMap, vEmissiveMapUv );";
const EMISSIVE_SAMPLE_CAPPED = /* glsl */ `
	#ifdef ${ATLAS_SAMPLING_DEFINE}
		vec4 emissiveColor = atlasSampleCapped( emissiveMap, vEmissiveMapUv );
	#else
		${EMISSIVE_SAMPLE}
	#endif`;

/**
 * textureGrad with the screen-space gradients shortened to at most 2^ATLAS_MIP_CAP
 * texels. Both are scaled by the same factor, so the anisotropy ratio (and with it
 * the sharpness at grazing angles) is kept; only the footprint length is capped.
 */
const SAMPLE_FN = /* glsl */ `
#ifdef ${ATLAS_SAMPLING_DEFINE}
vec4 atlasSampleCapped( sampler2D tex, vec2 uv ) {
	vec2 gx = dFdx( uv );
	vec2 gy = dFdy( uv );
	vec2 size = vec2( textureSize( tex, 0 ) );
	float major = max( length( gx * size ), length( gy * size ) );
	float scale = major > ${ATLAS_SAMPLING_DEFINE} ? ${ATLAS_SAMPLING_DEFINE} / major : 1.0;
	return textureGrad( tex, uv, gx * scale, gy * scale );
}
#endif
`;

let installed = false;

/**
 * Teach the built-in map and emissive map chunks the capped sampling, behind a
 * define, so only materials that opt in change. Materials keep the prototype's
 * onBeforeCompile, which keeps them mergeable and shareable like before.
 */
export function installAtlasSamplingChunks(): void {
	if (installed) return;
	const chunks = THREE.ShaderChunk as unknown as Record<string, string>;
	if (!chunks.map_fragment.includes(ATLAS_SAMPLING_DEFINE)) {
		chunks.map_fragment = chunks.map_fragment.replace(MAP_SAMPLE, MAP_SAMPLE_CAPPED);
	}
	if (!chunks.emissivemap_fragment.includes(ATLAS_SAMPLING_DEFINE)) {
		chunks.emissivemap_fragment = chunks.emissivemap_fragment.replace(
			EMISSIVE_SAMPLE,
			EMISSIVE_SAMPLE_CAPPED
		);
	}
	if (!chunks.map_pars_fragment.includes("atlasSampleCapped")) {
		chunks.map_pars_fragment = SAMPLE_FN + chunks.map_pars_fragment;
	}
	installed = true;
}

/** Opt a material that samples the block atlas into capped sampling. */
export function useCappedAtlasSampling(material: THREE.Material): void {
	installAtlasSamplingChunks();
	material.defines = { ...(material.defines ?? {}), [ATLAS_SAMPLING_DEFINE]: GRAD_CAP_TEXELS };
}

/** Whether a material was opted into capped atlas sampling. */
export function hasCappedAtlasSampling(material: THREE.Material): boolean {
	return !!(material as THREE.Material & { defines?: Record<string, unknown> }).defines?.[
		ATLAS_SAMPLING_DEFINE
	];
}

/**
 * MeshStandardMaterial.copy (and so clone) resets `defines`, so a clone of an atlas
 * material drops the opt-in. Call after cloning one.
 */
export function carryAtlasSampling(from: THREE.Material, to: THREE.Material): void {
	if (hasCappedAtlasSampling(from)) useCappedAtlasSampling(to);
}
