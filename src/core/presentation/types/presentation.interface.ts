/**
 * What a screen may know about an entity, a blueprint or a use case: data for
 * interfaces only. It changes no validation, access, API or stored value, and
 * every text in it is plain text, which a screen escapes.
 */

/** A text, or one for each language: `{ "en": "Name", "pt-BR": "Nome" }`. */
export type PresentationText = string | Readonly<Record<string, string>>;

/** The name of one and of many. */
export interface PresentationForms {
	readonly one: string;
	readonly many: string;
}

/** What an entity or a blueprint is called: a text, its forms, or either for each language. */
export type PresentationName =
	| string
	| PresentationForms
	| Readonly<Record<string, string | PresentationForms>>;

/** How one key is shown. */
export interface FieldPresentation {
	readonly label?: PresentationText;
	/** What each value of an enum (or `true` and `false`) reads as. */
	readonly values?: Readonly<Record<string, PresentationText>>;
}

/**
 * How the input of a use case is shown.
 *
 * @experimental
 */
export interface UseCasePresentation {
	readonly label?: PresentationText;
	/** The keys a form asks for first, in order; the others follow as declared. */
	readonly order?: readonly string[];
	/** By key, or by the path of a nested one: `"address.city"`. */
	readonly fields?: Readonly<Record<string, FieldPresentation>>;
}

/**
 * How a value of a blueprint is shown.
 *
 * @experimental
 */
export interface BlueprintPresentation {
	readonly label?: PresentationName;
	/** What names one value, with keys between braces: `"Order #{number}"`. */
	readonly title?: PresentationText;
	/** The keys worth a column, in order. */
	readonly columns?: readonly string[];
	/** The keys a form asks for first, in order; the others follow as declared. */
	readonly order?: readonly string[];
	readonly fields?: Readonly<Record<string, FieldPresentation>>;
}

/**
 * How an entity is shown.
 *
 * @experimental
 */
export interface EntityPresentation extends BlueprintPresentation {
	/** The keys a text box searches. */
	readonly search?: readonly string[];
	/** The keys a list can be filtered by. */
	readonly filters?: readonly string[];
}

/** Any of the three. */
export type Presentation = EntityPresentation | UseCasePresentation;

/**
 * A presentation with its defaults, as `presentationOf` gives it: no
 * sensitive key is in it.
 *
 * @experimental
 */
export interface ComputedPresentation {
	readonly label?: PresentationName;
	readonly title?: PresentationText;
	readonly columns: readonly string[];
	readonly search: readonly string[];
	readonly filters: readonly string[];
	readonly order: readonly string[];
	readonly fields: Readonly<
		Record<string, FieldPresentation & { readonly label: PresentationText }>
	>;
}
