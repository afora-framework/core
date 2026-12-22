/**
 * The keys that name a kind of step and that a step of another kind holds as
 * one of its fields, with that kind: an `increment` says what to `create`.
 */
const FIELD_OF: Readonly<Record<string, string>> = { create: "increment" };

/** Whether `step` is of `kind`: it has the key of it, and not as a field of another kind. */
export function isStepOf(step: object, kind: string): boolean {
	const holder = Object.hasOwn(FIELD_OF, kind) ? FIELD_OF[kind] : undefined;
	return (
		Object.hasOwn(step, kind) &&
		(holder === undefined || !Object.hasOwn(step, holder))
	);
}
