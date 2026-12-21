import type { SchematicBlocks } from "../meshing/SchematicBlocks";
import { type MaterialList } from "./MaterialItems";
export declare function countSchematicMaterials(source: SchematicBlocks): {
    blocks: {
        id: string;
        count: number;
    }[];
    getMaterialList(): MaterialList;
};
//# sourceMappingURL=SchematicMaterials.d.ts.map