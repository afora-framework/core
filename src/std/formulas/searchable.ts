import { Type } from "typebox";
import { formulaOf } from "../../core/formula/formula";
import type { IFormula } from "../../core/formula/types/formula.interface";
import { propertyOf } from "../../core/property/property";
import { SEARCH_LANGUAGES } from "../../core/repository/search";
import type { SearchLanguage } from "../../core/repository/types/search.interface";
import { BooleanProperty } from "../properties/primitives";

const Language = propertyOf({
	name: "language",
	schema: Type.Unsafe<SearchLanguage>(
		Type.Union(SEARCH_LANGUAGES.map((language) => Type.Literal(language))),
	),
});

const Owner = propertyOf({
	name: "owner",
	schema: Type.Object(
		{
			key: Type.Optional(Type.String({ minLength: 1 })),
			context: Type.String({ minLength: 1 }),
		},
		{ additionalProperties: false },
	),
});

/** The options of `searchable`. */
export type SearchableOptions = {
	/** The keys whose words are searched: texts, none of them sensitive. */
	readonly keys: {
		readonly type: "keys";
		readonly kinds: readonly ["text", "email"];
	};
	/** The language of the texts, for Postgres, which finds a word by its stem. Without it, words are compared as they are written. */
	readonly language: {
		readonly type: "value";
		readonly field: typeof Language;
		readonly optional: true;
	};
	/** Gives the part of each text that holds the words, in `excerpts`. */
	readonly excerpts: {
		readonly type: "value";
		readonly field: typeof BooleanProperty;
		readonly optional: true;
	};
	/** Searches only what the caller owns: `{ key, context }`, the option `owner` of the use case. */
	readonly owner: {
		readonly type: "value";
		readonly field: typeof Owner;
		readonly optional: true;
	};
};

/** What `searchable` gives. */
export interface SearchableParts {
	readonly useCases: {
		readonly search: { readonly plugin: "search" };
	};
}

/**
 * Full-text search over keys of the entity: the index that keeps their words,
 * and the use case that finds the entities by them, `GET /search?q=` of the
 * resource.
 */
export const searchable: IFormula<
	"searchable",
	readonly [],
	SearchableOptions,
	SearchableParts
> = formulaOf("searchable", {
	description:
		"Full-text search over keys of the entity: the index that keeps their words, and the use case that finds the entities that hold those of a text, best first.",
	// a read, as get and list, with an option `owner` of its own
	carriesOwner: true,
	options: {
		keys: { type: "keys", kinds: ["text", "email"] },
		language: { type: "value", field: Language, optional: true },
		excerpts: { type: "value", field: BooleanProperty, optional: true },
		owner: { type: "value", field: Owner, optional: true },
	},
	give: (_model, { keys, language, excerpts, owner }) => {
		const options = {
			...(excerpts === undefined ? {} : { excerpts }),
			...(owner === undefined ? {} : { owner }),
		};
		return {
			indexes: {
				words: {
					where: [],
					search: keys,
					...(language === undefined ? {} : { language }),
				},
			},
			useCases: {
				search: {
					plugin: "search",
					...(Object.keys(options).length === 0 ? {} : { options }),
					route: { method: "get", path: "/search" },
				},
			},
		};
	},
});
