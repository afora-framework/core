import type { AnyApplication } from "@afora/core";
import { extractSpec } from "../extract";
import type { ResolvedSpec } from "../spec/types";
import {
	generateValidators,
	type ValidatorsOptions,
	type ValidatorsResult,
} from ".";

/**
 * Where each piece of an application that has no JSON form is imported
 * from, for `extractSpec`: a placeholder for any key. A validator needs the
 * properties, blueprints, records and entities, never a provider, a use case
 * or a stage, so what those would import does not matter here.
 */
const ANYWHERE: Readonly<Record<string, string>> = new Proxy(
	{},
	{
		get: (_, key) =>
			typeof key === "string" ? "./not-used-by-validators#none" : undefined,
	},
);

/** The spec of `app`, with the specs of the applications it extends, by name. */
function resolvedSpecOf(app: AnyApplication): ResolvedSpec {
	const spec = extractSpec(app, { imports: ANYWHERE });
	const extended = (app as { readonly extends?: readonly AnyApplication[] })
		.extends;
	if (!extended || extended.length === 0) return { spec };
	return {
		spec,
		extends: Object.fromEntries(
			extended.map((child) => [child.describe().name, resolvedSpecOf(child)]),
		),
	};
}

/**
 * `generateValidators` for an application written in TypeScript: its spec is
 * read with `extractSpec` (the applications it extends included), and a
 * property that spec cannot recreate (a `propertyOf` with steps of its own)
 * is opaque there, so what uses it is in `issues`.
 *
 * @throws {@link ExtractionError} when the application holds something no spec can name (a custom id strategy).
 */
export function generateApplicationValidators(
	app: AnyApplication,
	options: ValidatorsOptions = {},
): ValidatorsResult {
	const { spec, extends: extended = {} } = resolvedSpecOf(app);
	return generateValidators(spec, extended, options);
}
