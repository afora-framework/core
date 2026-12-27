/** The defaults of a presentation, the same for every interface. */
import { isRecordClass } from "../blueprint/record-field";
import { identityKeysOf } from "../entity/abstract-entity";
import { presentedKeyAt } from "./check";
import { declaredPresentationOf, presentedOf } from "./presentation";
import type {
	ComputedPresentation,
	PresentationName,
	PresentationText,
} from "./types/presentation.interface";

/** `"createdAt"` and `"OrderItem"` as words: `["created", "at"]`. */
const wordsOf = (name: string): string =>
	name
		.replace(/([a-z0-9])([A-Z])|([A-Z])([A-Z][a-z])/g, "$1$3 $2$4")
		.replace(/[_$]+/g, " ")
		.trim()
		.toLowerCase();

const capitalized = (words: string): string =>
	words.charAt(0).toUpperCase() + words.slice(1);

const pluralOf = (words: string): string => {
	if (/[^aeiou]y$/.test(words)) return `${words.slice(0, -1)}ies`;
	return /(s|x|z|ch|sh)$/.test(words) ? `${words}es` : `${words}s`;
};

/**
 * How `target` (an entity, a blueprint, a use case or a contract) is shown:
 * what it declares over the defaults every interface gets the same way. No
 * sensitive key is in it.
 *
 * @experimental
 *
 * @example
 * ```ts
 * import { blueprintOf, entityOf } from "@afora/core";
 * import { presentationOf } from "@afora/core/experimental";
 *
 * class Order extends entityOf(
 * 	blueprintOf((ctx) => ({ number: ctx.integer, note: ctx.string })),
 * 	{ name: "Order" },
 * ) {}
 *
 * presentationOf(Order).label; // { one: "order", many: "orders" }
 * presentationOf(Order).columns; // ["number", "note"]
 * ```
 */
export function presentationOf(target: object): ComputedPresentation {
	const { kind, name, keys } = presentedOf(target);
	const given = (declaredPresentationOf(target) ?? {}) as {
		readonly label?: PresentationName;
		readonly title?: PresentationText;
		readonly columns?: readonly string[];
		readonly search?: readonly string[];
		readonly filters?: readonly string[];
		readonly order?: readonly string[];
		readonly fields?: ComputedPresentation["fields"];
	};
	const shown = Object.keys(keys).filter((key) => !keys[key]?.sensitive);
	const identity = new Set(kind === "entity" ? identityKeysOf(target) : []);
	const own = shown.filter((key) => !identity.has(key));
	// What a record declares sensitive after the presentation was said too.
	const visible = (path: string): boolean => {
		const found = presentedKeyAt(keys, path);
		return !("unknown" in found) && !found.sensitive;
	};

	const fields: Record<string, ComputedPresentation["fields"][string]> = {};
	for (const key of shown) {
		const values = keys[key]?.values;
		fields[key] = {
			label: capitalized(wordsOf(key)),
			...(values === undefined || values.join() === "true,false"
				? {}
				: {
						values: Object.fromEntries(
							values.map((value) => [value, capitalized(wordsOf(value))]),
						),
					}),
		};
	}
	for (const [key, field] of Object.entries(given.fields ?? {})) {
		// A sensitive key has a label in the declaration, and is not shown here.
		if (!visible(key)) continue;
		const base = fields[key];
		const merged = { ...base?.values, ...field.values };
		fields[key] = {
			label: field.label ?? base?.label ?? capitalized(wordsOf(key)),
			...(Object.keys(merged).length > 0 ? { values: merged } : {}),
		};
	}
	const order = (given.order ?? []).filter((key) => key in fields);

	const words = name === undefined ? undefined : wordsOf(name);
	const label =
		given.label ??
		(words === undefined
			? undefined
			: kind === "useCase"
				? capitalized(words)
				: { one: words, many: pluralOf(words) });
	const unique = isRecordClass(target)
		? ((
				target as { readonly options?: { readonly unique?: readonly string[] } }
			).options?.unique ?? [])
		: [];
	const named = shown.find(
		(key) =>
			!identity.has(key) &&
			keys[key]?.text === true &&
			(unique.includes(key) || isUniqueKey(target, key)),
	);
	const shownTitle = (text: string): boolean =>
		[...text.matchAll(/\{([^{}]*)\}/g)].every(([, path]) =>
			visible(path as string),
		);
	const told =
		given.title === undefined ||
		(typeof given.title === "string"
			? [given.title]
			: Object.values(given.title)
		).every(shownTitle)
			? given.title
			: undefined;
	const title =
		told ??
		(named !== undefined
			? `{${named}}`
			: kind === "entity"
				? "{id}"
				: undefined);
	return {
		...(label === undefined ? {} : { label }),
		...(title === undefined || kind === "useCase" ? {} : { title }),
		columns:
			kind === "useCase"
				? []
				: (given.columns?.filter(visible) ??
					own.filter((key) => keys[key]?.shape === "one")),
		search: given.search?.filter(visible) ?? [],
		filters: given.filters?.filter(visible) ?? [],
		order: [...order, ...own.filter((key) => !order.includes(key))],
		fields,
	};
}

/** Whether the property of `key` is unique by itself, as a slug is. */
function isUniqueKey(target: object, key: string): boolean {
	const { blueprint } = target as {
		readonly blueprint?: { readonly properties?: Record<string, unknown> };
	};
	const field = blueprint?.properties?.[key] as
		| { readonly type?: { readonly unique?: boolean } }
		| undefined;
	return field?.type?.unique === true;
}
