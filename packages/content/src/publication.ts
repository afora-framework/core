import {
	Exception,
	JsonProperty,
	listOf,
	optionalOf,
	StringProperty,
	UseCaseEntityConflict,
	UseCaseEntityNotFound,
	useCasePluginOf,
} from "@afora/core";
import { useCaseTargetOf } from "@afora/core/experimental";
import {
	type Languages,
	languagesOf,
	openLanguages,
	publicValues,
} from "./languages";
import { goingLive, isScheduled, replaced } from "./publish-state";
import {
	AUTHOR,
	type Declared,
	type Entry,
	entryOf,
	find,
	holding,
	type Revision,
	RevisionView,
	record,
	revisionsOf,
	userIdOf,
	viewOf,
} from "./revisions";
import { fields, inputs, metaOf, type RunOptions, type Target } from "./shared";

/** What anyone may read of a published revision: no id of its own, no author. */
const PublishedView = fields(() => ({
	entryId: StringProperty,
	number: inputs.number,
	values: JsonProperty,
	publishedAt: StringProperty,
	/** The languages it is published in, with `translated`. */
	languages: optionalOf(listOf(StringProperty)),
}));

const publicOf = (revision: Revision, languages?: Languages, lang?: string) => {
	const open = languages && openLanguages(languages, revision.publishedIn);
	return {
		entryId: revision.entry.id,
		number: revision.number,
		values:
			languages && open
				? publicValues(languages, revision.values, open, lang)
				: revision.values,
		publishedAt: revision.publishedAt as string,
		...(open && { languages: open }),
	};
};

/** The languages of the entry, when its revisions have `translated`. */
function translationOf(
	target: Target,
	{ entry, declared }: ReturnType<typeof entryOf>,
): Languages | undefined {
	return target.fields.some(({ plugin }) => plugin === "translated")
		? languagesOf(entry, declared, target.unavailable)
		: undefined;
}

/** `?lang=`, on an entity with `translated` alone. */
const langOf = (languages: Languages | undefined) =>
	languages && { lang: optionalOf(inputs.lang) };

interface Entries {
	update(entry: Entry): Promise<Entry>;
}

/** An entity as `revert` changes it: its own `change.<key>`, which checks each value. */
type Changing = Entry & {
	readonly change: Readonly<Record<string, (value: unknown) => unknown>>;
};

/** Gives `item` the values of a revision, by the rules of the entity; a 409 when they no longer fit. */
function restore(
	keys: readonly string[],
	item: Changing,
	{ number, values }: Revision,
	entityName: string,
): void {
	for (const key of keys) {
		try {
			item.change[key]?.(values[key]);
		} catch (error) {
			if (!(error instanceof Exception)) throw error;
			throw new UseCaseEntityConflict({
				source: "revert",
				message: `revision ${number} no longer fits ${entityName}: "${key}" is refused.`,
			});
		}
	}
}

/** The keys of an entry an update changes, and so a revert too. */
const changedBy = (target: Target, declared: Declared): string[] =>
	declared
		.filter(
			({ change, sensitive, kind, key }) =>
				change &&
				!sensitive &&
				kind !== "entity" &&
				kind !== "entity-list" &&
				key !== target.scope?.key,
		)
		.map(({ key }) => key);

/** Gives the entry the values of an earlier revision, as a new one. */
export const revert = useCasePluginOf("revert", {
	description:
		"Gives an entry the values of one of its revisions, and stores that as its next revision.",
	requires: {
		actions: ["create", "findByNumberKey", "findMany"],
		plugins: ["revisioned"],
	},
	compile: (target, options) => {
		const { entries, entry, declared } = entryOf(target, [
			"findById",
			"update",
		]);
		const keys = changedBy(entry, declared);
		const back = async (
			item: Changing,
			input: { entryId: string; number: number },
			context: object,
			run: RunOptions,
		) => {
			const from = await find(input.entryId, input.number, run);
			restore(keys, item, from, entry.entityName);
			const saved = await (run.dependencies.entries as Entries).update(item);
			return viewOf(await record(declared, saved, userIdOf(context), run));
		};
		return {
			...metaOf(target, options, "Revert"),
			context: AUTHOR,
			blueprint: fields(() => ({
				entryId: entry.field("id").field,
				number: inputs.number,
			})),
			response: fields(() => ({ item: RevisionView })),
			dependencies: { repository: target.repository, entries },
			errors: [UseCaseEntityNotFound, UseCaseEntityConflict],
			steps: [
				...holding,
				{
					run: "back",
					fn: back,
					args: ["$item", "$input", "$context"],
					as: "saved",
				},
				{ return: { item: "$saved" } },
			],
		};
	},
});

/**
 * Cancels what is scheduled for the revisions older than `next`, the published
 * one aside, which the caller writes.
 */
async function cancelBefore(
	next: Revision,
	current: Revision | undefined,
	run: RunOptions,
): Promise<void> {
	const revisions = revisionsOf(run);
	const waiting = await revisions.findMany({
		where: {
			entry: next.entry.id,
			publishAt: { gte: "1970-01-01T00:00:00.000Z" },
		},
	});
	for (const one of waiting) {
		if (one.number >= next.number || one.id === current?.id) continue;
		await revisions.update(one.plan(undefined, undefined));
	}
}

/** Makes a revision, the latest or the one of a number, the published one. */
export const publishRevision = useCasePluginOf("publishRevision", {
	description:
		"Publishes the latest revision of an entry, or the one of a number, in place of the one published.",
	requires: {
		actions: ["findByLiveOf", "findByNumberKey", "findMany", "update"],
		plugins: ["revisioned"],
	},
	compile: (target, options) => {
		const { entries, entry } = entryOf(target, ["findById"]);
		const live = async (
			input: { entryId: string; number?: number },
			now: string,
			run: RunOptions,
		) => {
			const revisions = revisionsOf(run);
			const next =
				input.number === undefined
					? (
							await revisions.findMany({
								where: { entry: input.entryId },
								orderBy: [{ key: "number", direction: "desc" }],
								limit: 1,
							})
						)[0]
					: await find(input.entryId, input.number, run);
			if (next === undefined) {
				throw new UseCaseEntityNotFound({ source: "publish" });
			}
			const current = await revisions.findByLiveOf(input.entryId);
			// What was waiting to publish an older one would undo this.
			if (isScheduled(next)) await cancelBefore(next, current, run);
			if (current?.id === next.id) return viewOf(current);
			// Read before the one before lets go of its end.
			const live = goingLive(next, current, input.entryId, now, next.publishAt);
			// The one before lets go of the entry first: one live revision each.
			if (current) {
				await revisions.update(
					isScheduled(current) && current.number < next.number
						? current.retire().plan(undefined, undefined)
						: replaced(current),
				);
			}
			return viewOf(await revisions.update(live));
		};
		return {
			...metaOf(target, options, "PublishRevision"),
			blueprint: fields(() => ({
				entryId: entry.field("id").field,
				number: optionalOf(inputs.number),
			})),
			response: fields(() => ({ item: RevisionView })),
			dependencies: { repository: target.repository, entries },
			errors: [UseCaseEntityNotFound],
			steps: [
				...holding,
				{ run: "live", fn: live, args: ["$input", "$now"], as: "saved" },
				{ return: { item: "$saved" } },
			],
		};
	},
});

/** The published revision of an entry, or a 404. */
async function liveOf(entryId: string, run: RunOptions): Promise<Revision> {
	const found = await revisionsOf(run).findByLiveOf(entryId);
	if (found === undefined) {
		throw new UseCaseEntityNotFound({ source: "published" });
	}
	return found;
}

/** Takes the published revision of an entry off. */
export const unpublishRevision = useCasePluginOf("unpublishRevision", {
	description:
		"Takes the published revision of an entry off the public answer.",
	requires: {
		actions: ["findByLiveOf", "update"],
		plugins: ["revisioned"],
	},
	compile: (target, options) => {
		const { entries, entry } = entryOf(target, ["findById"]);
		const off = async (input: { entryId: string }, run: RunOptions) => {
			const current = await liveOf(input.entryId, run);
			return viewOf(await revisionsOf(run).update(current.retire()));
		};
		return {
			...metaOf(target, options, "UnpublishRevision"),
			blueprint: fields(() => ({ entryId: entry.field("id").field })),
			response: fields(() => ({ item: RevisionView })),
			dependencies: { repository: target.repository, entries },
			errors: [UseCaseEntityNotFound],
			steps: [
				// Held as in publish. A soft-deleted entry is not there to hold, and
				// can still be taken off.
				{
					find: "entries.findById",
					args: ["$input.entryId"],
					lock: true,
					as: "item",
				},
				{ run: "off", fn: off, args: ["$input"], as: "saved" },
				{ return: { item: "$saved" } },
			],
		};
	},
});

/** The public answer of one entry. */
export const published = useCasePluginOf("published", {
	description: "The published revision of an entry: what readers read.",
	requires: { actions: ["findByLiveOf"], plugins: ["revisioned"] },
	compile: (target, options) => {
		const read = entryOf(target, []);
		const { entries } = read;
		const languages = translationOf(target, read);
		const get = async (
			input: { entryId: string; lang?: string },
			run: RunOptions,
		) => publicOf(await liveOf(input.entryId, run), languages, input.lang);
		return {
			...metaOf(target, options, "Published"),
			blueprint: fields(() => ({
				entryId: useCaseTargetOf(entries).field("id").field,
				...langOf(languages),
			})),
			response: fields(() => ({ item: PublishedView })),
			dependencies: { repository: target.repository },
			errors: [UseCaseEntityNotFound],
			steps: [
				{ run: "get", fn: get, args: ["$input"], as: "found" },
				{ return: { item: "$found" } },
			],
		};
	},
});

/** The published revisions, by page. */
export const publishedList = useCasePluginOf("publishedList", {
	description: "The published revisions, the last published first, by page.",
	requires: { actions: ["findPage"], plugins: ["revisioned"] },
	compile: (target, options) => {
		const languages = translationOf(target, entryOf(target, []));
		const page = async (
			input: { limit?: number; offset?: number; lang?: string },
			run: RunOptions,
		) => {
			const found = await revisionsOf(run).findPage({
				// Only a published revision has a value here.
				where: { liveOf: { gte: "" } },
				orderBy: [{ key: "publishedAt", direction: "desc" }],
				limit: input.limit ?? 20,
				offset: input.offset ?? 0,
			});
			return {
				...found,
				items: found.items.map((one) => publicOf(one, languages, input.lang)),
			};
		};
		return {
			...metaOf(target, options, "PublishedList"),
			blueprint: fields(() => ({
				limit: optionalOf(inputs.limit),
				offset: optionalOf(inputs.offset),
				...langOf(languages),
			})),
			response: fields(() => ({
				items: listOf(PublishedView),
				total: inputs.offset,
				limit: inputs.limit,
				offset: inputs.offset,
			})),
			dependencies: { repository: target.repository },
			steps: [
				{ run: "page", fn: page, args: ["$input"], as: "page" },
				{ return: "$page" },
			],
		};
	},
});
