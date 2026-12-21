import * as THREE from "three";
import type { EntityPicking } from "./EntityPicking";
export interface EntityInstancingStats {
    /** Mesh draws the entities would have taken without instancing. */
    meshesBefore: number;
    /** Mesh draws left after instancing (instanced batches plus unbatched meshes). */
    meshesAfter: number;
    /** Number of InstancedMesh batches created. */
    batches: number;
    /** Number of entity mesh parts folded into those batches. */
    instancedParts: number;
}
export interface EntityInstancingResult {
    /** Objects to add to the schematic group: instanced batches, then entities with parts left. */
    objects: THREE.Object3D[];
    stats: EntityInstancingStats;
}
/**
 * Fold repeated entity parts into InstancedMesh batches. Entity templates are cloned,
 * so the same part of every boat, minecart or item frame shares one geometry and one
 * material; each such pair becomes a single draw however many entities use it.
 *
 * Roots must not be in the scene yet: matrices are taken relative to each root's parent
 * (normally none), which is the schematic group the results are added to.
 */
export declare function instanceEntityMeshes(roots: THREE.Object3D[], minInstances?: number, picking?: EntityPicking): EntityInstancingResult;
//# sourceMappingURL=EntityInstancing.d.ts.map