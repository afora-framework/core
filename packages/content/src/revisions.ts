import {
	BooleanProperty,
	EntitySettings,
	JsonProperty,
	listOf,
	optionalOf,
	StdUseCases,
	StringProperty,
	UseCaseEntityNotFound,
	useCasePluginOf,
} from "@afora/core";
import {
	entityClassesOf,
	sensitivePathOf,
	useCaseTargetOf,
} from "@afora/core/experimental";
import { REVISION_KEYS } from "./records";
import {
	fields,
	inputs,
	metaOf,
	narrowed,
	type RunOptions,
	standardOptionsOf,
	type Target,
} from "./shared";
import { type Read, storedReader } from "./stored";

export interface Entry {
	readonly id: string;
	readonly [key: string]: unknown;
}

export interface Revision {
	readonly id: string;
	readonly entry: Entry;
	readonly number: number;
	readonly values: Readonly<Record<string, unknown>>;
	readonly author?: string | undefined;
	readonly liveOf?: string | undefined;
	readonly publishedAt?: string | undefined;
	readonly createdAt: string;
	/** Present on an entity with `scheduled`. */
	readonly publishAt?: string | undefined;
	readonly unpublishAt?: string | undefined;
	plan(publishAt?: string, unpublishAt?: string): Revision;
	/** Present on an entity with `translated`: the languages published besides the default. */
	readonly publishedIn?: readonly string[] | undefined;
	speak(languages: readonly string[]): Revision;
	/** Methods of `revisioned`. */
	goLive(entryId: string, at: string): Revision;
	retire(): Revision;
}

interface Revisions {
	create(input: object): Promise<Revision>;
	update(revision: Revision): Promise<Revision>;
	findByLiveOf(entryId: string): Promise<Revision | undefined>;
	findByNumberKey(key: string): Promise<Revision | undefined>;
	findMany(query: object): Promise<readonly Revision[]>;
	findPage(query: object): Promise<{
		readonly items: readonly Revision[];
		readonly total: number;
		readonly limit: number;
		readonly offset: number;
	}>;
}

export const revisionsOf = ({ dependencies }: RunOptions): Revisions =>
	dependencies.repository as Revisions;

/** A revision as the use cases of an editor answer it: its entry by id, never the entry. */
export const RevisionView = fields(() => ({
	id: StringProperty,
	entryId: StringProperty,
	number: inputs.number,
	values: JsonProperty,
	author: optionalOf(StringProperty),
	publishedAt: optionalOf(StringProperty),
	/** Whether it is the published one. */
	live: BooleanProperty,
	createdAt: StringProperty,
	/** When it is to be published, and unpublished, with `scheduled`. */
	publishAt: optionalOf(StringProperty),
	unpublishAt: optionalOf(StringProperty),
	/** The languages published besides the default, with `translated`. */
	publishedIn: optionalOf(listOf(StringProperty)),
}));

const viewOf = (revision: Revision, read: Read) => ({
	id: revision.id,
	entryId: revision.entry.id,
	number: revision.number,
	values: read(revision.values),
	...(revision.author === undefined ? {} : { author: revision.author }),
	...(revision.publishedAt === undefined
		? {}
		: { publishedAt: revision.publishedAt }),
	live: revision.liveOf !== undefined,
	createdAt: revision.createdAt,
	...(revision.publishAt === undefined
		? {}
		: { publishAt: revision.publishAt }),
	...(revision.unpublishAt === undefined
		? {}
		: { unpublishAt: revision.unpublishAt }),
	...(revision.publishedIn === undefined
		? {}
		: { publishedIn: revision.publishedIn }),
});

/** What the use cases know of the entity that revisions are of. */
export function entryOf(target: Target, actions: readonly string[]) {
	const open = REVISION_KEYS.filter((key) => target.changeKeys.includes(key));
	if (open.length > 0) {
		target.unavailable(
			`${open.map((key) => `"${key}"`).join(", ")} must not be in the change of the entity: the use cases of the revisions set them`,
		);
	}
	const entries = target.relation("entry", actions);
	const entry = useCaseTargetOf(entries, "content");
	if (entry.scope?.context !== target.scope?.context) {
		target.unavailable(
			`its repository and that of ${entry.entityName} must have the same scope: a revision is of the tenant of its entry`,
		);
	}
	for (const { key, kind, identity } of entry.fields) {
		if (identity) continue;
		// Held whole, it would be copied into the revision, with what it has.
		if (
			kind !== "entity" &&
			kind !== "entity-list" &&
			entityClassesOf({
				[key]: (entry.entity.blueprint.properties as never)[key],
			}).size > 0
		) {
			target.unavailable(
				`"${key}" of ${entry.entityName} has an entity inside a blueprint, and a revision is a copy of the entry: hold it by a key of its own`,
			);
		}
		const path = sensitivePathOf(entry.entity as never, [key]);
		if (path !== undefined) {
			target.unavailable(
				`"${path}" of ${entry.entityName} is sensitive or encrypted, and a revision is a copy of the entry: it takes no such key`,
			);
		}
	}
	// The revisions are rows of their own: an entry that expired would stay public.
	const settings = (
		entry.entity as unknown as {
			readonly [EntitySettings]?: { readonly expires?: unknown };
		}
	)[EntitySettings];
	if (settings?.expires !== undefined) {
		target.unavailable(
			`${entry.entityName} expires, and its revisions would stay after it: it takes no revisions`,
		);
	}
	if (entry.fields.some(({ plugin }) => plugin === "ownable")) {
		target.unavailable(
			`${entry.entityName} is "ownable", and the use cases of the revisions check no owner: they cannot change it`,
		);
	}
	// A revision holds its entry: after a hard delete, the published ones no
	// longer read, the list of all of them included.
	if (
		entry.deletion !== "soft" &&
		entry.actions.some((action) => /^delete(Many)?$/.test(action))
	) {
		target.unavailable(
			`the repository of ${entry.entityName} deletes for good, and its revisions would be left with no entry: give it deletion "soft", or no "delete" action`,
		);
	}
	/** The keys it declares itself: a key of a plugin is not of a revision. */
	const declared = entry.fields.filter(
		({ identity, plugin, key }) =>
			!identity && plugin === undefined && key !== entry.scope?.key,
	);
	// A key a formula keeps out of `update` is written by that formula alone: no
	// revision holds it, so none publishes it or brings it back.
	const { omit = [] } = standardOptionsOf(entry, "update");
	const revised = declared.filter(({ key }) => !omit.includes(key));
	const kept = declared.filter(({ key }) => omit.includes(key));
	const read = storedReader(entry, revised);
	const readKept = storedReader(entry, kept);
	/** The values of those keys as `item` has them now. */
	const current = (item: Entry) => readKept(valuesOf(kept, item));
	const view = (revision: Revision) => viewOf(revision, read);
	// Said in describe(): a revision has the keys the entry declares itself.
	const added = entry.fields
		.filter(({ identity, plugin }) => !identity && plugin !== undefined)
		.map(({ key }) => `"${key}"`)
		.join(", ");
	const written = kept.map(({ key }) => `"${key}"`).join(", ");
	const notes = [
		added &&
			`Keys that formulas add to ${entry.entityName} are not in a revision: ${added}.`,
		written &&
			`Keys that a formula alone writes are not in a revision either, and are those of the entry: ${written}.`,
	].filter(Boolean);
	const described = (text: string) =>
		notes.length === 0 ? {} : { description: [text, ...notes].join(" ") };
	return {
		entries,
		entry,
		declared,
		revised,
		current,
		read,
		view,
		described,
	};
}

export type Declared = ReturnType<typeof entryOf>["declared"];
export type ReturnedEntry = ReturnType<typeof entryOf>["entry"];

/** The values of an entry that a revision keeps: an entity it holds by its id. */
export function valuesOf(
	declared: Declared,
	item: Entry,
): Record<string, unknown> {
	const idOf = (value: unknown) => (value as Entry | undefined)?.id;
	return JSON.parse(
		JSON.stringify(
			Object.fromEntries(
				declared.map(({ key, kind, input }) => {
					const value = item[key];
					if (kind === "entity") return [input.key, idOf(value)];
					if (kind === "entity-list") {
						return [key, (value as unknown[] | undefined)?.map(idOf)];
					}
					return [key, value];
				}),
			),
		),
	);
}

/** Stores `item` as the next revision of its entry, whose row the call holds. */
export async function record(
	declared: Declared,
	item: Entry,
	author: string | undefined,
	run: RunOptions,
): Promise<Revision> {
	const revisions = revisionsOf(run);
	const [latest] = await revisions.findMany({
		where: { entry: item.id },
		orderBy: [{ key: "number", direction: "desc" }],
		limit: 1,
	});
	const number = (latest?.number ?? 0) + 1;
	return revisions.create({
		entry: item,
		number,
		numberKey: `${item.id}:${number}`,
		values: valuesOf(declared, item),
		...(author === undefined ? {} : { author }),
		// The languages published stay with what comes after.
		...(latest?.publishedIn === undefined
			? {}
			: { publishedIn: latest.publishedIn }),
	});
}

/** Loads the entry of `$input.entryId` and holds it, so that two calls number one after the other. */
export const holding = [
	{
		find: "entries.findById",
		args: ["$input.entryId"],
		lock: true,
		as: "item",
	},
	{ ensure: "exists", value: "$item", error: UseCaseEntityNotFound },
] as const;

/** The context key of the author: absent for a caller the access does not name. */
export const AUTHOR = fields(() => ({ userId: optionalOf(StringProperty) }));

/** Changes the entry and keeps what it became as a new revision. */
export const revise = useCasePluginOf("revise", {
	description:
		"Changes the change keys of an entry the input gives, and stores what it became as its next revision.",
	requires: {
		actions: ["create", "findMany"],
		plugins: ["revisioned"],
	},
	compile: (target, options) => {
		const { entries, entry, revised, view, described } = entryOf(target, [
			"findById",
			"update",
		]);
		const meta = metaOf(target, options, "Revise");
		// The update of the entry itself: its input, its conversions, its rules,
		// and what its formulas keep out of it.
		const Update = StdUseCases.context.update(entries as never, {
			...standardOptionsOf(entry, "update"),
			name: `${meta.name}Entry`,
		}) as unknown as UpdateClass;
		const { id, ...given } = Update.blueprint.properties;
		const change = async (
			input: Readonly<Record<string, unknown>>,
			context: object,
			run: RunOptions,
		) => {
			const { entryId, ...values } = input;
			const { item: saved } = await new Update(
				{ ...values, id: entryId },
				{ context: narrowed(Update, context) },
			).execute({ repository: run.dependencies.entries });
			return view(await record(revised, saved, userIdOf(context), run));
		};
		return {
			...meta,
			...described(
				"Changes the change keys of an entry the input gives, and stores what it became as its next revision.",
			),
			context: AUTHOR,
			blueprint: fields(() => ({ ...given, entryId: id as never })),
			response: fields(() => ({ item: RevisionView })),
			dependencies: { repository: target.repository, entries },
			errors: [UseCaseEntityNotFound],
			steps: [
				...holding,
				{
					run: "change",
					fn: change,
					args: ["$input", "$context"],
					as: "saved",
				},
				{ return: { item: "$saved" } },
			],
		};
	},
});

export const userIdOf = (context: object | undefined): string | undefined =>
	(context as { userId?: string } | undefined)?.userId;

interface UpdateClass {
	readonly context?: { readonly properties: object };
	readonly blueprint: {
		readonly properties: Readonly<Record<string, unknown>>;
	};
	new (
		input: object,
		options: { context: object },
	): {
		execute(overrides: object): Promise<{ item: Entry }>;
	};
}

/** The revisions of an entry, the newest first. */
export const revisions = useCasePluginOf("revisions", {
	description: "The revisions of an entry, the newest first, by page.",
	requires: { actions: ["findPage"], plugins: ["revisioned"] },
	compile: (target, options) => {
		const { entries, view } = entryOf(target, []);
		const page = async (
			input: { entryId: string; limit?: number; offset?: number },
			run: RunOptions,
		) => {
			const found = await revisionsOf(run).findPage({
				where: { entry: input.entryId },
				orderBy: [{ key: "number", direction: "desc" }],
				limit: input.limit ?? 20,
				offset: input.offset ?? 0,
			});
			return { ...found, items: found.items.map(view) };
		};
		return {
			...metaOf(target, options, "Revisions"),
			blueprint: fields(() => ({
				entryId: useCaseTargetOf(entries).field("id").field,
				limit: optionalOf(inputs.limit),
				offset: optionalOf(inputs.offset),
			})),
			response: fields(() => ({
				items: listOf(RevisionView),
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

/** The revision of a number of an entry, or a 404. */
export async function find(
	entryId: string,
	number: number,
	run: RunOptions,
): Promise<Revision> {
	const found = await revisionsOf(run).findByNumberKey(`${entryId}:${number}`);
	if (found === undefined) {
		throw new UseCaseEntityNotFound({ source: "revision" });
	}
	return found;
}

/** One revision of an entry. */
export const revision = useCasePluginOf("revision", {
	description: "One revision of an entry, by its number.",
	requires: { actions: ["findByNumberKey"], plugins: ["revisioned"] },
	compile: (target, options) => {
		const { entries, view, described } = entryOf(target, []);
		const get = async (
			input: { entryId: string; number: number },
			run: RunOptions,
		) => view(await find(input.entryId, input.number, run));
		return {
			...metaOf(target, options, "Revision"),
			...described("One revision of an entry, by its number."),
			blueprint: fields(() => ({
				entryId: useCaseTargetOf(entries).field("id").field,
				number: inputs.number,
			})),
			response: fields(() => ({ item: RevisionView })),
			dependencies: { repository: target.repository },
			errors: [UseCaseEntityNotFound],
			steps: [
				{ run: "get", fn: get, args: ["$input"], as: "found" },
				{ return: { item: "$found" } },
			],
		};
	},
});
