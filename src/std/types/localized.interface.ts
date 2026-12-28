import type { IBlueprint } from "../../core/blueprint/types/blueprint.interface";
import type { IBlueprintPlugin } from "../../core/blueprint/types/blueprint-plugin.interface";
import type { OptionalProperty } from "../../core/property/types/optional-property.type";
import type { AnyPropertyConstructor } from "../../core/property/types/property-collection.type";
import type { StoredField } from "../../core/property/types/property-options.interface";

/** What `localizedPluginOf` takes: the languages of the localized fields. */
export interface LocalizedPluginOptions<
	Default extends string,
	Other extends string,
> {
	/** The language every value has, a BCP 47 tag in its canonical case, as `pt-BR`. */
	readonly default: Default;
	/** The other languages, each of which a value may leave out. */
	readonly others: readonly Other[];
	/**
	 * The languages to read a language in when it has no value, before the
	 * default, as `{ es: ["en"] }`.
	 */
	readonly fallback?: Readonly<Record<string, readonly string[]>>;
}

/** Marks the property of the default language of a localized field. */
declare const Localized: unique symbol;

/**
 * Tells a localized field from any other nested blueprint by its type, for
 * the input of `update`, which takes some of its languages.
 */
export interface LocalizedDefault {
	readonly [Localized]: true;
}

/** One key for each language: the default required, the others optional. */
export type LocalizedProperties<
	Property extends AnyPropertyConstructor,
	Default extends string,
	Other extends string,
> = {
	[Language in Default | Other]: Language extends Default
		? Property & LocalizedDefault
		: OptionalProperty<Property>;
};

/** `ctx.localizedOf`: a field of one value of `Property` per language. */
export type LocalizedFactory<Default extends string, Other extends string> = <
	Field extends AnyPropertyConstructor,
>(
	field: Field,
) => IBlueprint<LocalizedProperties<StoredField<Field>, Default, Other>>;

/** The factories of the plugin `localizedPluginOf` makes. */
export type LocalizedFactories<Default extends string, Other extends string> = {
	readonly localizedOf: LocalizedFactory<Default, Other>;
};

/** The plugin `localizedPluginOf` makes: it adds `ctx.localizedOf`. */
export interface LocalizedPlugin<Default extends string, Other extends string>
	extends IBlueprintPlugin<
		Record<never, never>,
		LocalizedFactories<Default, Other>
	> {
	readonly factories: LocalizedFactories<Default, Other>;
}
