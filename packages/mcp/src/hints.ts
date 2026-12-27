import { isDeepStrictEqual } from "node:util";
import { COLLECTION_KEYS, type Spec } from "@afora/codegen";
import { COLLECTION_OF, type Json, KINDS } from "./tools/shared";

const isObject = (value: unknown): value is Json =>
	typeof value === "object" && value !== null && !Array.isArray(value);

/**
 * The line that points a whole write at the cheaper call, when `after`
 * differs from `before` in one declaration and nothing else: the same change
 * through afora_spec_upsert (or afora_spec_remove) sends that declaration
 * alone. `path` is the spec written, when it is not the root: the call has to
 * name it. `undefined` for a new spec and for any other change.
 */
export function wholeWriteHint(
	before: Spec | undefined,
	after: Spec,
	path?: string,
): string | undefined {
	if (!isObject(before) || !isObject(after)) return undefined;
	const [old, next] = [before as Json, after as Json];
	const collections = new Set<string>(COLLECTION_KEYS);
	const changed: { collection: string; name: string; removed: boolean }[] = [];
	for (const key of new Set([...Object.keys(old), ...Object.keys(next)])) {
		if (!collections.has(key)) {
			if (!isDeepStrictEqual(old[key], next[key])) return undefined;
			continue;
		}
		const from = isObject(old[key]) ? old[key] : {};
		const to = isObject(next[key]) ? next[key] : {};
		for (const name of new Set([...Object.keys(from), ...Object.keys(to)])) {
			if (isDeepStrictEqual(from[name], to[name])) continue;
			changed.push({ collection: key, name, removed: !(name in to) });
			if (changed.length > 1) return undefined;
		}
	}
	const [only] = changed;
	if (!only) return undefined;
	const kind = KINDS.find((item) => COLLECTION_OF[item] === only.collection);
	if (kind === undefined) return undefined;
	const tool = only.removed ? "afora_spec_remove" : "afora_spec_upsert";
	return `Only the ${kind} ${only.name} changed: ${tool} with { "kind": "${kind}", "name": "${only.name}"${path === undefined ? "" : `, "spec": ${JSON.stringify(path)}`}${only.removed ? "" : ', "declaration": ...'} } does it without the whole spec.`;
}
