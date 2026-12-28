import { blueprintFromProperties } from "../core/blueprint/blueprint";
import { blueprintPluginOf } from "../core/blueprint/blueprint-plugin";
import { fieldOf } from "../core/blueprint/callable";
import { markLocalized } from "../core/blueprint/localized-info";
import { optionalOf } from "../core/blueprint/optional";
import type { BlueprintField } from "../core/blueprint/types/blueprint.interface";
import type { LocalizedInfo } from "../core/blueprint/types/localized.interface";
import { isProperty } from "../core/property/is-property";
import type { AnyPropertyConstructor } from "../core/property/types/property-collection.type";
import { rawTypeOf } from "../core/schema/schema";
import { InvalidLanguages } from "./exceptions";
import type {
	LocalizedFactory,
	LocalizedPlugin,
	LocalizedPluginOptions,
} from "./types/localized.interface";

function refuse(reason: string): never {
	throw new InvalidLanguages({ source: "localized", details: { reason } });
}

/** `tag`, when it is a BCP 47 tag written in its canonical case. */
function tagOf(tag: unknown): string {
	let canonical: string | undefined;
	if (typeof tag === "string") {
		try {
			canonical = Intl.getCanonicalLocales(tag)[0];
		} catch {
			// Not well-formed: refused below.
		}
	}
	if (canonical === undefined) {
		refuse(`${JSON.stringify(tag)} is not a BCP 47 language tag`);
	}
	if (canonical !== tag) {
		refuse(`the language "${tag}" is written "${canonical}"`);
	}
	return canonical;
}

/** Refuses a chain of fallbacks that leads back to where it started. */
function assertNoCycle(fallback: ReadonlyMap<string, readonly string[]>): void {
	const done = new Set<string>();
	const walk = (language: string, path: ReadonlySet<string>): void => {
		if (path.has(language)) {
			refuse(`the fallback makes a cycle: ${[...path, language].join(" -> ")}`);
		}
		if (done.has(language)) return;
		const next = new Set(path).add(language);
		for (const other of fallback.get(language) ?? []) walk(other, next);
		done.add(language);
	};
	for (const language of fallback.keys()) walk(language, new Set());
}

/** The languages of `options`, checked, in a copy of their own. */
function languagesOf(
	options: LocalizedPluginOptions<string, string>,
): LocalizedInfo {
	const { default: main, others, fallback = {} } = options;
	if (!Array.isArray(others)) refuse('expected "others" to be a list');
	const declared = new Set<string>();
	for (const language of [main, ...others]) {
		if (declared.has(tagOf(language))) {
			refuse(`the language "${language}" is declared twice`);
		}
		declared.add(language);
	}
	const known = (language: string): void => {
		if (!declared.has(language)) {
			refuse(`the fallback names "${language}", which is not declared`);
		}
	};
	const chains = new Map<string, readonly string[]>();
	for (const [language, chain] of Object.entries(fallback)) {
		known(language);
		if (!Array.isArray(chain)) {
			refuse(`expected the fallback of "${language}" to be a list`);
		}
		for (const other of chain) known(other);
		if (new Set(chain).size !== chain.length) {
			refuse(`the fallback of "${language}" names a language twice`);
		}
		chains.set(language, Object.freeze([...chain]));
	}
	assertNoCycle(chains);
	return Object.freeze({
		default: main,
		others: Object.freeze([...others]),
		fallback: Object.freeze(Object.fromEntries(chains)),
	});
}

/** Whether every value `schema` accepts is one string, number or boolean. */
function isOneValue(schema: unknown): boolean {
	const {
		type,
		enum: values,
		anyOf,
	} = schema as { type?: unknown; enum?: unknown[]; anyOf?: unknown[] };
	if (anyOf) return anyOf.every(isOneValue);
	if (values) return values.every((value) => typeof value !== "object");
	return ["string", "number", "integer", "boolean"].includes(type as string);
}

/** The property `field` stands for, when a localized field can hold it. */
function localizableOf(field: BlueprintField): AnyPropertyConstructor {
	const Property = fieldOf(field);
	if (!isProperty(Property)) {
		refuse(
			"localizedOf takes a property, not a list, a blueprint, a record or a variant",
		);
	}
	const { name, optional, unique, schema } = Property.type;
	if (optional) {
		refuse(
			`localizedOf takes a required property, and "${name}" is optional: make the localized field optional, with optionalOf(localizedOf(...))`,
		);
	}
	if (unique) refuse(`localizedOf does not take "${name}", which is unique`);
	if (!isOneValue(rawTypeOf(schema))) {
		refuse(
			`localizedOf takes a property of one string, number or boolean, not "${name}"`,
		);
	}
	return Property;
}

/**
 * A plugin whose `ctx.localizedOf(property)` makes a field with one value per
 * language: an object with the key of the default language, required, and one
 * key for each of the others, optional. Each value passes the rules of
 * `property`, a language that is not declared is refused at its path, and a
 * `sensitive` property is masked in every language. `property` holds one
 * string, number or boolean, and is neither optional nor unique.
 *
 * @throws {@link InvalidLanguages} for a tag that is not a BCP 47 one in its
 * canonical case, a language twice, or a fallback that names an undeclared
 * language or makes a cycle; `ctx.localizedOf`, for a field it does not take.
 *
 * @example
 * ```ts
 * import { blueprintBuilderOf, Std } from "@afora/core";
 * import { localizedPluginOf } from "@afora/core/experimental";
 *
 * const I18n = localizedPluginOf({ default: "pt", others: ["en"] });
 * const blueprintOf = blueprintBuilderOf(Std, I18n);
 * const Post = blueprintOf((ctx) => ({ title: ctx.localizedOf(ctx.text) }));
 *
 * Post.safeParse({ title: { pt: "Olá", en: "Hello" } });
 * ```
 */
export function localizedPluginOf<
	const Default extends string,
	const Other extends string,
>(
	options: LocalizedPluginOptions<Default, Other>,
): LocalizedPlugin<Default, Other> {
	const languages = languagesOf(options);
	// The keys of the blueprint are the languages given here, known only as it
	// runs: `LocalizedFactory` says what they are.
	const localizedOf = ((field: BlueprintField) => {
		const Property = localizableOf(field);
		const blueprint = blueprintFromProperties([], {
			[languages.default]: Property,
			...Object.fromEntries(
				languages.others.map((language) => [language, optionalOf(Property)]),
			),
		});
		markLocalized(blueprint, languages);
		return blueprint;
	}) as LocalizedFactory<Default, Other>;
	return blueprintPluginOf("localized", {}, { localizedOf });
}
