import { listOf } from "../../core/blueprint/list";
import { optionalOf } from "../../core/blueprint/optional";
import { ownInputOf } from "../../core/record/mask";
import { MAX_SEARCH } from "../../core/repository/search";
import { useCasePluginOf } from "../../core/use-case/plugin";
import { invalidUseCaseValue } from "../../core/use-case/use-case";
import { Integer, StringProperty } from "../properties/primitives";
import {
	checkOptions,
	contextOf,
	fields,
	idOf,
	metaOf,
	OWNER_KEY,
	ownerOf,
} from "./shared";
import type { SearchMaker } from "./types";

/** The largest `limit`, unless the option `maxLimit` says otherwise: that of `list`. */
const MAX_LIMIT = 100;

const Text = StringProperty.with({
	max: MAX_SEARCH,
	description:
		"The words to search for, regardless of case and accents: what is found holds them all.",
});

/** Gives a page of the entities that hold the words of a text. */
export const search = useCasePluginOf<"search", SearchMaker>("search", {
	description:
		"Gives a page of the entities that hold every word of q, those that answer it best first: { items, total, limit, offset }, and with the option excerpts the part of each text that holds them. Experimental.",
	requires: { actions: ["search"], reads: { repository: [OWNER_KEY] } },
	compile: (target, options) => {
		checkOptions(target, options, ["owner", "maxLimit", "excerpts"]);
		const owner = ownerOf(target, options);
		const { maxLimit = MAX_LIMIT, excerpts = false } = options;
		if (!Number.isInteger(maxLimit) || (maxLimit as number) < 1) {
			target.unavailable("the option maxLimit must be a whole number above 0");
		}
		if (typeof excerpts !== "boolean") {
			target.unavailable("the option excerpts must be boolean");
		}
		const meta = metaOf(target, options, "Search");
		/** The bound of the input counts characters, and that of a search their units. */
		const read = (text: string): string =>
			text.length <= MAX_SEARCH
				? text
				: invalidUseCaseValue(
						[
							{
								code: "invalid_type",
								path: ["q"],
								message: `must be a text of at most ${MAX_SEARCH} characters`,
								source: "q",
							},
						],
						String(meta.name),
						"input",
					);
		return {
			...meta,
			blueprint: ownInputOf(
				fields(() => ({
					q: Text,
					limit: optionalOf(Integer.with({ min: 0, max: maxLimit as number })),
					offset: optionalOf(
						Integer.with({ min: 0, max: Number.MAX_SAFE_INTEGER }),
					),
				})),
			),
			response: fields(() => ({
				items: listOf(target.entity),
				total: Integer,
				limit: Integer,
				offset: Integer,
				...(excerpts
					? {
							excerpts: listOf(
								fields(() => ({
									id: idOf(target),
									key: StringProperty,
									text: StringProperty,
									marks: listOf(
										fields(() => ({ start: Integer, end: Integer })) as never,
									),
								})) as never,
							),
						}
					: {}),
			})),
			...contextOf(owner),
			dependencies: { repository: target.repository },
			steps: [
				{ run: "readSearch", fn: read, args: ["$input.q"], as: "text" },
				{
					find: "repository.search",
					args: [
						"$text",
						{
							...(owner
								? { where: { [owner.plan.key]: `$context.${owner.context}` } }
								: {}),
							limit: "$input.limit",
							offset: "$input.offset",
							...(excerpts ? { excerpts } : {}),
						},
					],
					as: "page",
				},
				{
					return: {
						items: "$page.items",
						total: "$page.total",
						limit: "$page.limit",
						offset: "$page.offset",
						...(excerpts ? { excerpts: "$page.excerpts" } : {}),
					},
				},
			],
		};
	},
});
