import { Exception } from "../../core/exception/exception";
import type { Issue } from "../../core/parse/types/parse.interface";
import { derivedSourcesOf } from "../../core/record/derived-keys";
import type { UseCaseTargetInfo } from "../../core/use-case/types/plugin.interface";
import { invalidUseCaseValue } from "../../core/use-case/use-case";

/**
 * The entity of `target` built from `values`. When it is refused only for
 * keys it derives, which `values` leave out, what they come from is the input
 * of the call: the error is the invalid input of `source`, with their issues.
 */
export function builtFrom(
	target: UseCaseTargetInfo,
	values: Readonly<Record<string, unknown>>,
	source: string,
): object {
	const Entity = target.entity as unknown as new (values: object) => object;
	try {
		return new Entity(values);
	} catch (error) {
		const issues = issuesOf(error);
		const derived = derivedSourcesOf(target.entity);
		if (
			issues.length > 0 &&
			issues.every(({ path }) => {
				const key = String(path[0]);
				return derived.has(key) && values[key] === undefined;
			})
		) {
			invalidUseCaseValue(issues, source, "input");
		}
		throw error;
	}
}

/** The issues of the value an entity refused, none for another error. */
function issuesOf(error: unknown): readonly Issue[] {
	const { issues } = ((error instanceof Exception
		? error.details
		: undefined) ?? {}) as { readonly issues?: readonly Issue[] };
	return Array.isArray(issues) ? issues : [];
}
