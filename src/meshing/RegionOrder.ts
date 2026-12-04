import type { SchematicWrapper } from "../nucleationExports";
import type { BlockBounds } from "./BlockStates";

// Native snapshot reloads can change hash-map traversal order. Keep the order
// the renderer had before the edit so unrelated overlaps stay visually stable.
const editedRegions = new WeakMap<SchematicWrapper, readonly string[]>();
const loadRevisions = new WeakMap<SchematicWrapper, number>();
const observedLoaders = new WeakMap<SchematicWrapper, boolean>();
const rotationRevisions = new WeakMap<SchematicWrapper, number | null>();

const nativeLoaders = [
	"from_data",
	"from_litematic",
	"from_schematic",
	"from_mcstructure",
	"from_mca",
	"from_mca_bounded",
	"from_world_zip",
	"from_world_zip_bounded",
	"fromSdf",
	"fromSdfBounded",
	"fromSnapshot",
] as const satisfies readonly (keyof SchematicWrapper)[];

const nativeRegionRotations = ["rotate_region_x", "rotate_region_y", "rotate_region_z"] as const;

export function nativeLoadRevision(schematic: SchematicWrapper): number {
	if (schematic) observeNativeLoads(schematic);
	return loadRevisions.get(schematic) ?? 0;
}

function observeNativeLoads(schematic: SchematicWrapper): void {
	if (observedLoaders.has(schematic)) return;
	const observed = observeNativeMethods(schematic, nativeLoaders, (changed) => {
		// The renderer records the intended order again after importing its own edited snapshot.
		editedRegions.delete(changed);
		loadRevisions.set(changed, (loadRevisions.get(changed) ?? 0) + 1);
	});
	observedLoaders.set(schematic, observed);
}

/** Track changes that can resize a named region without increasing native allocated volume. */
export function nativeRegionGeometryRevision(schematic: SchematicWrapper): number | undefined {
	const loads = nativeLoadRevision(schematic);
	if (!observedLoaders.get(schematic)) return;
	if (!rotationRevisions.has(schematic)) {
		const observed = observeNativeMethods(schematic, nativeRegionRotations, (changed) => {
			const rotations = rotationRevisions.get(changed);
			if (rotations !== null) rotationRevisions.set(changed, (rotations ?? 0) + 1);
		});
		rotationRevisions.set(schematic, observed ? 0 : null);
	}
	const rotations = rotationRevisions.get(schematic);
	if (typeof rotations === "number") return loads + rotations;
}

function observeNativeMethods(
	schematic: SchematicWrapper,
	methods: readonly (keyof SchematicWrapper)[],
	onChange: (schematic: SchematicWrapper) => void
): boolean {
	let observed = true;
	for (const method of methods) {
		const native = schematic[method];
		if (typeof native !== "function") continue;
		const installed = Reflect.defineProperty(schematic, method, {
			configurable: true,
			writable: true,
			value(this: SchematicWrapper, ...args: unknown[]) {
				const result = Reflect.apply(native, this, args);
				onChange(this);
				return result;
			},
		});
		observed &&= installed;
	}
	return observed;
}

export function rememberRegionOrder(schematic: SchematicWrapper, names: readonly string[]): void {
	observeNativeLoads(schematic);
	editedRegions.set(schematic, names);
}

export function prioritizedRegionNames(schematic: SchematicWrapper, names: string[]): string[] {
	const previous = editedRegions.get(schematic);
	if (!previous) return names;
	if (previous[0] !== names[0]) {
		// Loading another schematic into the same native wrapper can replace its primary region.
		editedRegions.delete(schematic);
		return names;
	}
	const current = new Set(names);
	const prior = new Set(previous);
	return [
		...previous.filter((name) => current.has(name)),
		...names.filter((name) => !prior.has(name)),
	];
}

export function nativeRegionBounds(
	schematic: SchematicWrapper,
	name: string,
	primary: boolean
): BlockBounds | undefined {
	// These two aliases are reserved by the native query, even when the file
	// contains a genuine secondary region with one of those names.
	if (!primary && (name === "default" || name === "Default")) return undefined;
	return schematic.get_region_bounding_box?.(primary ? "default" : name) ?? undefined;
}
