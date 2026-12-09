import * as THREE from "three";
import { faceMaterialRecipes, type FaceMaterialRecipe } from "../cubane/BlockMeshBuilder";
import type { ProcessedBlockGeometry } from "../types";

/**
 * Persisted block-state models. Building a model per palette entry dominated
 * load time; geometry plus material recipes replay in a fraction of that.
 * Bump the version whenever model building changes its output.
 */
export const PALETTE_CACHE_VERSION = 2;
const DB_NAME = "SchematicPaletteCache";
const STORE = "states";
const META = "meta";

interface CachedAttribute {
	array: Float32Array | Uint32Array | Uint16Array | Uint8Array | Int16Array | Int8Array;
	itemSize: number;
	normalized: boolean;
}
interface CachedPart {
	attributes: Record<string, CachedAttribute>;
	index: Uint16Array | Uint32Array | null;
	recipe: FaceMaterialRecipe;
	transparent: boolean;
	depthWrite: boolean;
	alphaTest: number;
	opacity: number;
	side: THREE.Side;
}
/** Parts are relative to the model root; matrix is the root's own transform. */
export interface CachedState {
	matrix: number[];
	parts: CachedPart[];
}

let opening: Promise<IDBDatabase | null> | null = null;

function openDb(): Promise<IDBDatabase | null> {
	opening ??= new Promise((resolve) => {
		try {
			const request = indexedDB.open(DB_NAME, 2);
			request.onupgradeneeded = () => {
				const db = request.result;
				for (const name of [STORE, META])
					if (!db.objectStoreNames.contains(name)) db.createObjectStore(name);
			};
			request.onsuccess = () => resolve(request.result);
			request.onerror = () => resolve(null);
			request.onblocked = () => resolve(null);
		} catch {
			resolve(null);
		}
	});
	return opening;
}

const done = (transaction: IDBTransaction) =>
	new Promise<void>((resolve, reject) => {
		transaction.oncomplete = () => resolve();
		transaction.onerror = transaction.onabort = () => reject(transaction.error);
	});

/** The store holds one pack stack's models; another stack or version clears it. */
async function ensureGeneration(db: IDBDatabase, generation: string): Promise<void> {
	const read = db.transaction(META, "readonly").objectStore(META).get("generation");
	const current = await new Promise((resolve) => {
		read.onsuccess = () => resolve(read.result);
		read.onerror = () => resolve(undefined);
	});
	if (current === generation) return;
	const transaction = db.transaction([STORE, META], "readwrite");
	transaction.objectStore(STORE).clear();
	transaction.objectStore(META).put(generation, "generation");
	await done(transaction);
}

export function paletteCacheGeneration(packHash: string): string {
	return `${PALETTE_CACHE_VERSION}|${packHash}`;
}

export function paletteCacheKey(state: string, biome: string, fluidSurface: boolean): string {
	return `${fluidSurface ? 1 : 0}|${biome}|${state}`;
}

export async function readCachedStates(
	generation: string,
	keys: readonly string[]
): Promise<Map<string, CachedState>> {
	const found = new Map<string, CachedState>();
	const db = await openDb();
	if (!db || !keys.length) return found;
	try {
		await ensureGeneration(db, generation);
		const store = db.transaction(STORE, "readonly").objectStore(STORE);
		await Promise.all(
			keys.map(
				(key) =>
					new Promise<void>((resolve) => {
						const request = store.get(key);
						request.onsuccess = () => {
							if (request.result) found.set(key, request.result);
							resolve();
						};
						request.onerror = () => resolve();
					})
			)
		);
	} catch {
		found.clear();
	}
	return found;
}

export async function writeCachedStates(
	generation: string,
	entries: ReadonlyArray<[string, CachedState]>
): Promise<void> {
	const db = await openDb();
	if (!db || !entries.length) return;
	try {
		await ensureGeneration(db, generation);
		const transaction = db.transaction(STORE, "readwrite");
		const store = transaction.objectStore(STORE);
		for (const [key, state] of entries) store.put(state, key);
		await done(transaction);
	} catch {
		/* the cache is an optimization; a failed write only costs a rebuild */
	}
}

/** Serialize extracted model parts, or null when any part cannot be replayed. */
export function cacheableState(
	root: THREE.Object3D,
	parts: ProcessedBlockGeometry[]
): CachedState | null {
	const out: CachedPart[] = [];
	for (const { geometry, material } of parts) {
		const recipe = faceMaterialRecipes.get(material);
		if (!recipe) return null;
		const attributes: Record<string, CachedAttribute> = {};
		for (const [name, attribute] of Object.entries(geometry.attributes)) {
			if (!(attribute instanceof THREE.BufferAttribute)) return null;
			attributes[name] = {
				array: (attribute.array as CachedAttribute["array"]).slice(),
				itemSize: attribute.itemSize,
				normalized: attribute.normalized,
			};
		}
		const index = geometry.index?.array;
		out.push({
			attributes,
			index:
				index instanceof Uint16Array || index instanceof Uint32Array
					? index.slice()
					: index
						? Uint32Array.from(index as ArrayLike<number>)
						: null,
			recipe,
			transparent: material.transparent,
			depthWrite: material.depthWrite,
			alphaTest: material.alphaTest,
			opacity: material.opacity,
			side: material.side,
		});
	}
	root.updateMatrix();
	return { matrix: root.matrix.toArray(), parts: out };
}

/** Rebuild model parts from a cached state through the live material path. */
export async function replayCachedState(
	state: CachedState,
	materialFromRecipe: (recipe: FaceMaterialRecipe) => Promise<THREE.Material>
): Promise<ProcessedBlockGeometry[]> {
	return Promise.all(
		state.parts.map(async (part) => {
			// Copies: the palette pass hands arrays to workers, and a state can replay twice.
			const geometry = new THREE.BufferGeometry();
			for (const [name, attribute] of Object.entries(part.attributes))
				geometry.setAttribute(
					name,
					new THREE.BufferAttribute(
						attribute.array.slice(),
						attribute.itemSize,
						attribute.normalized
					)
				);
			if (part.index) geometry.setIndex(new THREE.BufferAttribute(part.index.slice(), 1));
			const material = await materialFromRecipe(part.recipe);
			// Model assembly may adjust flags after creation (waterlogged water, for one).
			material.transparent = part.transparent;
			material.depthWrite = part.depthWrite;
			material.alphaTest = part.alphaTest;
			material.opacity = part.opacity;
			material.side = part.side;
			return { geometry, material };
		})
	);
}

/** A cached state as a model object, posed like the Cubane model it was taken from. */
export async function replayCachedModel(
	state: CachedState,
	materialFromRecipe: (recipe: FaceMaterialRecipe) => Promise<THREE.Material>
): Promise<THREE.Group> {
	const root = new THREE.Group();
	root.applyMatrix4(new THREE.Matrix4().fromArray(state.matrix));
	for (const { geometry, material } of await replayCachedState(state, materialFromRecipe))
		root.add(new THREE.Mesh(geometry, material));
	return root;
}
