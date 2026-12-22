import { numericPluginChangeKeys } from "./catalog";
import { fieldsOfDecl, rootOf } from "./graph";
import type { Decl, issue, Scope } from "./scope";
import { isObject } from "./spec/field";
import { isComputedValue } from "./use-case";

type Json = Readonly<Record<string, unknown>>;

/** The keys of the `change` list of `decl` that hold a number (not a list), which `increment` takes. */
export function numericChangeKeysOf(decl: Decl, scope: Scope): string[] {
	const fields = fieldsOfDecl(decl) ?? {};
	const change = Array.isArray(decl.spec.change) ? decl.spec.change : [];
	const own = change.filter((key): key is string => {
		if (typeof key !== "string") return false;
		const field = fields[key];
		if (field?.kind !== "type" || field.list) return false;
		const root = rootOf(field.type, scope);
		return (
			root?.kind === "std" &&
			(root.info.schemaType === "number" || root.info.schemaType === "integer")
		);
	});
	// A plugin's numeric change keys count too (the `generation` of `session`).
	const plugins = Array.isArray(decl.spec.plugins) ? decl.spec.plugins : [];
	return [
		...own,
		...plugins.flatMap((name) =>
			typeof name === "string" ? numericPluginChangeKeys(name) : [],
		),
	];
}

const isReference = (value: unknown): boolean =>
	typeof value === "string" && value.startsWith("$");

/** Checks the `id`, `by` and `create` of an `increment` step on `repository`, when it is known; `checkValue` follows the references they hold. */
export function checkIncrement(
	step: Json,
	repository: Decl | undefined,
	scope: Scope,
	fail: (
		code: string,
		message: string,
		key?: string | readonly string[],
		meant?: Parameters<typeof issue>[3],
	) => void,
	checkValue: (value: unknown, key: string) => void,
): void {
	const { id, by, create } = step;
	checkValue(id, "id");
	if (!isObject(by) || isComputedValue(by) || Object.keys(by).length === 0) {
		fail("invalid_step", "increment.by must map keys to numbers.", "by");
	} else {
		const entity =
			typeof repository?.spec.entity === "string"
				? scope.decls.get(repository.spec.entity)
				: undefined;
		const keys =
			entity?.kind === "entity" ? numericChangeKeysOf(entity, scope) : [];
		for (const [key, delta] of Object.entries(by)) {
			if (entity?.kind === "entity" && !keys.includes(key)) {
				fail(
					"invalid_change_key",
					`"${key}" is not a number in the change list of ${entity.name}.`,
					["by", key],
					{ name: key, among: keys },
				);
			}
			if (
				!Number.isFinite(delta) &&
				!isReference(delta) &&
				!isComputedValue(delta)
			) {
				fail(
					"invalid_step",
					"increment.by takes a number, or a reference to one, for each key.",
					["by", key],
				);
			}
		}
		checkValue(by, "by");
	}
	if (create === undefined) return;
	if (!isReference(create) && !isObject(create)) {
		fail(
			"invalid_step",
			"increment.create must be a mapping or a reference.",
			"create",
		);
	}
	checkValue(create, "create");
}
