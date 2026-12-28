/**
 * What the OpenAPI document says of an operation whose response has a
 * localized field: `?lang=`, `Content-Language` and, with
 * `languages.negotiate`, `Accept-Language` and `Vary`. As `language.ts`
 * serves it.
 */
import { clearedFieldOf } from "../blueprint/cleared";
import { isBlueprint } from "../blueprint/is-blueprint";
import { isBlueprintList } from "../blueprint/list";
import { localizedInfoOf } from "../blueprint/localized-info";
import { recordFieldOf } from "../blueprint/record-field";
import type { BlueprintField } from "../blueprint/types/blueprint.interface";
import { isBlueprintVariant } from "../blueprint/variant";
import type { OperationDescriptor } from "./types/output.interface";

/** The tags the localized fields of `field` were declared with, at any depth. */
function languagesOf(
	field: BlueprintField,
	found: Set<string> = new Set(),
	seen: Set<unknown> = new Set(),
): Set<string> {
	if (seen.has(field)) return found;
	seen.add(field);
	const within = (fields: readonly unknown[]) => {
		for (const one of fields) {
			languagesOf(one as BlueprintField, found, seen);
		}
		return found;
	};
	const cleared = clearedFieldOf(field);
	if (cleared !== undefined) return within([cleared]);
	if (isBlueprintList(field)) return within([field.item]);
	if (isBlueprintVariant(field)) return within(Object.values(field.variants));
	const blueprint = recordFieldOf(field)?.record.blueprint ?? field;
	if (!isBlueprint(blueprint)) return found;
	const info = localizedInfoOf(blueprint);
	if (info === undefined) return within(Object.values(blueprint.properties));
	for (const tag of [info.default, ...info.others]) found.add(tag);
	return found;
}

/** What one operation says about languages. */
export interface OperationLanguages {
	/** Whether its response may be sent in one language. */
	readonly oneLanguage: boolean;
	readonly parameters: readonly Record<string, unknown>[];
	/** The headers of a successful response. */
	readonly headers: Readonly<Record<string, unknown>>;
}

const NONE: OperationLanguages = {
	oneLanguage: false,
	parameters: [],
	headers: {},
};

const header = (description: string) => ({
	description,
	schema: { type: "string" },
});

/**
 * What `operation` says about languages: nothing without a localized field in
 * its response. An input with a key `lang` keeps `?lang` for itself, and is
 * answered in one language only with `negotiate`.
 */
export function operationLanguagesOf(
	operation: OperationDescriptor,
	negotiate: boolean,
): OperationLanguages {
	const tags = [...languagesOf(operation.response)];
	const asks = !Object.hasOwn(operation.input.properties, "lang");
	if (tags.length === 0 || !(asks || negotiate)) return NONE;
	const parameters: Record<string, unknown>[] = [];
	if (asks) {
		parameters.push({
			name: "lang",
			in: "query",
			required: false,
			description:
				"Answers each localized field as its value in this language, else in the first of its fallbacks that has one.",
			schema: { type: "string", enum: tags },
		});
	}
	if (negotiate) {
		parameters.push({
			name: "Accept-Language",
			in: "header",
			required: false,
			description:
				"The languages preferred, when no lang asks for one: each localized field is then answered as its value in one of them.",
			schema: { type: "string" },
		});
	}
	return {
		oneLanguage: true,
		parameters,
		headers: {
			"Content-Language": header(
				"The languages the localized fields were answered in; absent when every language is sent.",
			),
			...(negotiate ? { Vary: header("Accept-Language.") } : {}),
		},
	};
}
