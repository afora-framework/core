/**
 * The use cases of `translated`: the languages of a revision published one by
 * one, and what each entry has not translated.
 */
import {
	blueprintOf,
	enumOf,
	JsonProperty,
	listOf,
	optionalOf,
	StringProperty,
	UseCaseEntityConflict,
	UseCaseEntityNotFound,
	useCasePluginOf,
} from "@afora/core";
import { useCaseTargetOf } from "@afora/core/experimental";
import { languagesOf, missingIn } from "./languages";
import {
	entryOf,
	find,
	holding,
	type Revision,
	RevisionView,
	revisionsOf,
	valuesOf,
	viewOf,
} from "./revisions";
import { fields, inputs, metaOf, type RunOptions, type Target } from "./shared";

interface Entries {
	findPage(query: object): Promise<{
		readonly items: readonly { readonly id: string }[];
		readonly total: number;
		readonly limit: number;
		readonly offset: number;
	}>;
}

/** The revisions a language changes: the one of the number, else the published and the latest. */
async function changed(
	input: { entryId: string; number?: number },
	run: RunOptions,
): Promise<Revision[]> {
	if (input.number !== undefined) {
		return [await find(input.entryId, input.number, run)];
	}
	const revisions = revisionsOf(run);
	const live = await revisions.findByLiveOf(input.entryId);
	const [latest] = await revisions.findMany({
		where: { entry: input.entryId },
		orderBy: [{ key: "number", direction: "desc" }],
		limit: 1,
	});
	const both = [live, latest?.id === live?.id ? undefined : latest].filter(
		(found) => found !== undefined,
	);
	if (both.length === 0) {
		throw new UseCaseEntityNotFound({ source: "publishLanguage" });
	}
	return both;
}

/** `publishLanguage` and `unpublishLanguage`. */
const switching = (
	name: "PublishLanguage" | "UnpublishLanguage",
	on: boolean,
	description: string,
) =>
	({
		description,
		requires: {
			actions: ["findByLiveOf", "findByNumberKey", "findMany", "update"],
			plugins: ["revisioned", "translated"],
		},
		compile: (target: Target, options: Readonly<Record<string, unknown>>) => {
			const { entries, entry, declared } = entryOf(target, ["findById"]);
			const languages = languagesOf(entry, declared, target.unavailable);
			const set = async (
				input: { entryId: string; lang: string; number?: number },
				run: RunOptions,
			) => {
				if (input.lang === languages.main && !on) {
					throw new UseCaseEntityConflict({
						source: "unpublishLanguage",
						message: `"${languages.main}" is the default language, which goes with the published revision: use "unpublish".`,
					});
				}
				const saved: Revision[] = [];
				for (const revision of await changed(input, run)) {
					const rest = (revision.publishedIn ?? []).filter(
						(one) => one !== input.lang,
					);
					const next =
						on && input.lang !== languages.main ? [...rest, input.lang] : rest;
					saved.push(await revisionsOf(run).update(revision.speak(next)));
				}
				return viewOf(saved[0] as Revision);
			};
			const Lang = enumOf(languages.declared as [string, ...string[]]);
			return {
				...metaOf(target, options, name),
				blueprint: fields(() => ({
					entryId: entry.field("id").field,
					lang: Lang,
					number: optionalOf(inputs.number),
				})),
				response: fields(() => ({ item: RevisionView })),
				dependencies: { repository: target.repository, entries },
				errors: [UseCaseEntityNotFound, UseCaseEntityConflict],
				steps: [
					...holding,
					{ run: "set", fn: set, args: ["$input"], as: "saved" },
					{ return: { item: "$saved" } },
				],
			};
		},
	}) satisfies Parameters<typeof useCasePluginOf>[1];

/** Publishes one language of an entry. */
export const publishLanguage = useCasePluginOf(
	"publishLanguage",
	switching(
		"PublishLanguage",
		true,
		"Publishes one language of the published revision of an entry and of its latest, or of the revision of a number.",
	),
);

/** Takes one language of an entry off. */
export const unpublishLanguage = useCasePluginOf(
	"unpublishLanguage",
	switching(
		"UnpublishLanguage",
		false,
		"Takes one language off the published revision of an entry and its latest, or off the revision of a number.",
	),
);

const MissingView = fields(() => ({
	entryId: StringProperty,
	/** By the path of each localized key, the languages with no value. */
	missing: JsonProperty,
}));

/** What each entry has not translated. */
export const missing = useCasePluginOf("missing", {
	description:
		"By page, the entries, and for each the declared languages its localized keys have no value in.",
	requires: { actions: [], plugins: ["revisioned", "translated"] },
	compile: (target, options) => {
		const { entries, entry, declared } = entryOf(target, ["findPage"]);
		const languages = languagesOf(entry, declared, target.unavailable);
		const list = async (
			input: { limit?: number; offset?: number },
			run: RunOptions,
		) => {
			const found = await (run.dependencies.entries as Entries).findPage({
				orderBy: [{ key: "id" }],
				limit: input.limit ?? 20,
				offset: input.offset ?? 0,
			});
			return {
				...found,
				items: found.items.map((item) => ({
					entryId: item.id,
					missing: missingIn(languages, valuesOf(declared, item)),
				})),
			};
		};
		return {
			...metaOf(target, options, "Missing"),
			blueprint: fields(() => ({
				limit: optionalOf(inputs.limit),
				offset: optionalOf(inputs.offset),
			})),
			response: fields(() => ({
				items: listOf(MissingView),
				total: inputs.offset,
				limit: inputs.limit,
				offset: inputs.offset,
			})),
			dependencies: { entries: useCaseTargetOf(entries).repository },
			steps: [
				{ run: "list", fn: list, args: ["$input"], as: "page" },
				{ return: "$page" },
			],
		};
	},
});
