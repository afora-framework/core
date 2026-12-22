import type { BlueprintField } from "./types/blueprint.interface";

/** The optional field each clearable one takes besides `null`. */
const cleared = new WeakMap<object, BlueprintField>();

/** Notes that `field` takes what `optional` takes, and `null`. */
export function markCleared(field: object, optional: BlueprintField): void {
	cleared.set(field, optional);
}

/**
 * The optional field a field made by `clearableOf` takes besides `null`;
 * `undefined` for any other. A module of its own, which imports no field, so
 * that the parse can ask.
 * @internal
 */
export function clearedFieldOf(field: unknown): BlueprintField | undefined {
	return (typeof field === "object" && field !== null) ||
		typeof field === "function"
		? cleared.get(field)
		: undefined;
}
