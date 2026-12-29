import * as THREE from "three";
export interface PickedEntity {
    kind: "entity";
    id: string;
    /** Fractional schematic coordinates, including the rendered placement of riders. */
    position: {
        x: number;
        y: number;
        z: number;
    };
    nbt: Readonly<Record<string, unknown>>;
}
/** Keep the link from drawn parts to their saved entity after batching removes their roots. */
export declare class EntityPicking {
    private owners;
    private batches;
    private bounds;
    private hitboxes;
    register(root: THREE.Group, nbt: PickedEntity["nbt"]): void;
    setHitbox(root: THREE.Object3D, box: THREE.Box3): void;
    /** Record the transformed model bounds in schematic space before instancing. */
    place(root: THREE.Group): void;
    batch(mesh: THREE.InstancedMesh, parts: {
        mesh: THREE.Mesh;
    }[]): void;
    pick(objects: THREE.Object3D[], raycaster: THREE.Raycaster): {
        entity: PickedEntity;
        distance: number;
    } | undefined;
    box(entity: PickedEntity): THREE.Box3 | undefined;
}
//# sourceMappingURL=EntityPicking.d.ts.map