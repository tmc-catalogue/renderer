import type { ShaderMaterial } from "three";
import {
	createFluidStateLookup,
	createFluidTileLookup,
	type FluidStateFilter,
} from "./FluidStateLookup";
import { surfaceCellVisible } from "./SurfaceIndex";
import {
	buildFluidMeshes,
	hasFluid,
	type FluidBuildResult,
	type FluidKind,
	type FluidTextures,
} from "./WaterMesher";
import {
	canMeshDenseVolume,
	fluidPaletteStates,
	forEachIndexedBlock,
	type BlockPosition,
	type SchematicBlocks,
} from "./SchematicBlocks";

export function buildSchematicFluidMeshes(
	blocks: SchematicBlocks,
	origin: BlockPosition,
	size: BlockPosition,
	filter: FluidStateFilter,
	getTextures: () => FluidTextures,
	occupied?: number
): FluidBuildResult {
	const t0 = performance.now();
	const states = fluidPaletteStates(blocks.palette);
	const fluids = states.map(hasFluid);
	const meshes: FluidBuildResult["meshes"] = [];
	const bubbleCells: FluidBuildResult["bubbleCells"] = [];
	let cells = 0;

	const append = (result: FluidBuildResult, [x, y, z]: BlockPosition) => {
		cells += result.cells;
		for (const mesh of result.meshes) {
			mesh.position.set(x, y, z);
			meshes.push(mesh);
		}
		for (const bubble of result.bubbleCells) {
			bubble.x += x;
			bubble.y += y;
			bubble.z += z;
			bubbleCells.push(bubble);
		}
	};

	if (occupied !== 0 && size.every((side) => side > 0) && fluids.some(Boolean)) {
		const textures = getTextures();
		if (canMeshDenseVolume(size, occupied ?? size[0] * size[1] * size[2])) {
			const lookup = createFluidStateLookup(blocks, states, ...size, filter, origin);
			append(buildFluidMeshes(lookup, ...size, textures), origin);
		} else {
			// Dense tiles retain fast neighbor reads. Mesh each occupied chunk as
			// it arrives, trimming the tile to its fluid cells plus a one-cell halo.
			const materials = new Map<FluidKind, ShaderMaterial>();
			const tileSide = 32;
			const iterator = blocks.create_lazy_chunk_iterator(
				tileSide,
				tileSide,
				tileSide,
				"bottom_up",
				0,
				0,
				0,
				filter.bounds
			);
			try {
				while (iterator.has_next()) {
					const indexed = iterator.next()?.blocks;
					if (!indexed?.length) continue;
					const min: BlockPosition = [Infinity, Infinity, Infinity];
					const max: BlockPosition = [-Infinity, -Infinity, -Infinity];
					forEachIndexedBlock(indexed, (x, y, z, index) => {
						if (!fluids[index] || !surfaceCellVisible(x, y, z, filter)) return;
						min[0] = Math.min(min[0], x);
						min[1] = Math.min(min[1], y);
						min[2] = Math.min(min[2], z);
						max[0] = Math.max(max[0], x);
						max[1] = Math.max(max[1], y);
						max[2] = Math.max(max[2], z);
					});
					if (!Number.isFinite(min[0])) continue;
					const tileOrigin: BlockPosition = [min[0] - 1, min[1] - 1, min[2] - 1];
					const tileSize: BlockPosition = [
						max[0] - min[0] + 3,
						max[1] - min[1] + 3,
						max[2] - min[2] + 3,
					];
					const neighbors = blocks.readChunk(tileOrigin, tileSize);
					const lookup = createFluidTileLookup(neighbors, states, tileSize, filter, tileOrigin);
					append(buildFluidMeshes(lookup, ...tileSize, textures, 1, materials), tileOrigin);
				}
			} finally {
				iterator.free();
			}
		}
	}
	return { meshes, cells, bubbleCells, ms: performance.now() - t0 };
}
