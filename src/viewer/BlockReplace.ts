// BlockReplace.ts — pure helpers behind SchematicViewer.replaceBlocks(): parse and
// match block states, and work out the state each replaced block becomes.

export interface BlockStateParts {
	/** Namespaced id, e.g. "minecraft:oak_stairs". */
	id: string;
	properties: Record<string, string>;
}

/** Property names a block's blockstate definition uses, or null when it is unknown. */
export type BlockPropertyKeys = (id: string) => Promise<ReadonlySet<string> | null>;

const STATE = /^([a-z0-9_.-]+:)?([a-z0-9_./-]+)(?:\[([^\]]*)\])?$/;

/** Parse "oak_stairs[facing=east]" or "minecraft:stone" into an id and properties. */
export function parseBlockState(text: string): BlockStateParts {
	const match = STATE.exec(text.trim().toLowerCase());
	if (!match) throw new Error(`not a block state: ${text}`);
	const [, namespace = "minecraft:", path, props = ""] = match;
	const properties: Record<string, string> = {};
	for (const pair of props.split(",")) {
		if (!pair.trim()) continue;
		const [key, value, extra] = pair.split("=").map((part) => part.trim());
		if (!key || !value || extra !== undefined) throw new Error(`not a block state: ${text}`);
		properties[key] = value;
	}
	return { id: namespace + path, properties };
}

/** "id[key=value,...]" with sorted keys, the form palette states use. */
export function formatBlockState({ id, properties }: BlockStateParts): string {
	const keys = Object.keys(properties).sort();
	return keys.length ? `${id}[${keys.map((key) => `${key}=${properties[key]}`).join(",")}]` : id;
}

/** True when the state has the pattern's id and every property the pattern names. */
export function matchesBlockState(pattern: BlockStateParts, state: BlockStateParts): boolean {
	if (pattern.id !== state.id) return false;
	for (const [key, value] of Object.entries(pattern.properties))
		if (state.properties[key] !== value) return false;
	return true;
}

/** Property names used by a resource-pack blockstate definition (variants and multipart). */
export function blockStatePropertyKeys(definition: unknown): Set<string> {
	const keys = new Set<string>();
	const def = definition as {
		variants?: Record<string, unknown>;
		multipart?: { when?: Record<string, unknown> }[];
	};
	for (const variant of Object.keys(def?.variants ?? {}))
		for (const pair of variant.split(",")) {
			const key = pair.split("=")[0]?.trim();
			if (key) keys.add(key);
		}
	const visit = (when: unknown) => {
		if (!when || typeof when !== "object") return;
		for (const [key, value] of Object.entries(when as Record<string, unknown>)) {
			if (key === "OR" || key === "AND") {
				if (Array.isArray(value)) value.forEach(visit);
			} else keys.add(key);
		}
	};
	for (const part of def?.multipart ?? []) visit(part?.when);
	return keys;
}

const sameKeys = (a: ReadonlySet<string>, b: ReadonlySet<string>) =>
	a.size === b.size && [...a].every((key) => b.has(key));

/**
 * The state a block becomes. With keepProperties, properties of the old block carry
 * over: all of them when both blocks have the same kind of shape (stairs to stairs,
 * so waterlogged and other non-visual properties stay too), otherwise only the ones
 * the new block's blockstate uses. Properties written in the target always win.
 */
export async function replacementState(
	old: BlockStateParts,
	target: BlockStateParts,
	keepProperties: boolean,
	propertyKeys: BlockPropertyKeys
): Promise<string> {
	if (!keepProperties) return formatBlockState(target);
	const [oldKeys, targetKeys] = await Promise.all([propertyKeys(old.id), propertyKeys(target.id)]);
	const carried: Record<string, string> = {};
	for (const [key, value] of Object.entries(old.properties)) {
		const keep =
			!targetKeys ||
			targetKeys.has(key) ||
			(!!oldKeys && oldKeys.size > 0 && sameKeys(oldKeys, targetKeys));
		if (keep) carried[key] = value;
	}
	return formatBlockState({ id: target.id, properties: { ...carried, ...target.properties } });
}
