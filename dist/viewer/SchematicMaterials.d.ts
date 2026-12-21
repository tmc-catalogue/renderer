import type { SchematicBlocks } from "../meshing/SchematicBlocks";
import { type MaterialList } from "./MaterialItems";
import { type EntityRecord } from "../meshing/EntityData";
export declare function countSchematicMaterials(source: SchematicBlocks, readEntities: () => EntityRecord[]): {
    blocks: {
        id: string;
        count: number;
    }[];
    getMaterialList(): MaterialList;
};
//# sourceMappingURL=SchematicMaterials.d.ts.map