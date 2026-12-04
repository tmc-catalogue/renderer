export type BlockPosition = [number, number, number];
export type BlockBounds = { min: BlockPosition; max: BlockPosition };

export interface PaletteEntry {
	name?: string;
	Name?: string;
	properties?: Record<string, string>;
	Properties?: Record<string, string>;
}

export const isAirBlock = (name: string) => /^(?:minecraft:)?(?:air|cave_air|void_air)$/.test(name);

export function paletteState(entry: PaletteEntry): string {
	const name = entry.name || entry.Name || "";
	const props = entry.properties || entry.Properties || {};
	const keys = Object.keys(props).sort();
	return keys.length ? `${name}[${keys.map((key) => `${key}=${props[key]}`).join(",")}]` : name;
}

export function containsCell(bounds: BlockBounds, x: number, y: number, z: number): boolean {
	const { min, max } = bounds;
	return x >= min[0] && x <= max[0] && y >= min[1] && y <= max[1] && z >= min[2] && z <= max[2];
}
