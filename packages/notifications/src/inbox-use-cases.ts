import {
	blueprintBuilderOf,
	blueprintOf,
	DateTime,
	Integer,
	listOf,
	optionalOf,
	StringProperty,
	useCasePluginOf,
} from "@afora/core";
import { checkFormulas, ownedBy } from "./guard";

const fields = blueprintBuilderOf();
const Caller = blueprintOf((ctx) => ({ userId: ctx.string({ min: 1 }) }));

/** A notice as its owner reads it. */
const Notice = fields(() => ({
	id: StringProperty,
	notification: StringProperty,
	title: StringProperty,
	text: StringProperty,
	link: optionalOf(StringProperty),
	readAt: optionalOf(DateTime),
	createdAt: DateTime,
}));

/** The most notices one `inboxReadAll` marks. */
const MOST = 500;

interface Row {
	readonly id: string;
	readonly owner: string;
	readonly notification: string;
	readonly title: string;
	readonly text: string;
	readonly link?: string;
	readonly readAt?: string;
	readonly createdAt: string;
}

interface Box {
	findById(id: string): Promise<Row | undefined>;
	findPage(query: object): Promise<{
		readonly items: readonly Row[];
		readonly total: number;
		readonly limit: number;
		readonly offset: number;
	}>;
	findMany(query: object): Promise<readonly Row[]>;
	count(query: object): Promise<number>;
	/**
	 * Stores `set` alone, when the row still matches `where`, in one write: two
	 * calls that change different keys of a notice both count.
	 */
	patch(
		id: string,
		set: Readonly<Record<string, unknown>>,
		options: { readonly where: Readonly<Record<string, unknown>> },
	): Promise<Row | undefined>;
}

/** What marking a notice read stores. */
const read = () => ({ unread: false, readAt: new Date().toISOString() });

interface Run {
	readonly dependencies: Readonly<Record<string, unknown>>;
}

const boxOf = ({ dependencies }: Run) => dependencies.repository as Box;

const shown = (row: Row) => ({
	id: row.id,
	notification: row.notification,
	title: row.title,
	text: row.text,
	...(row.link === undefined ? {} : { link: row.link }),
	...(row.readAt === undefined ? {} : { readAt: row.readAt }),
	createdAt: row.createdAt,
});

/** The topic a live query follows: the option of the formula. */
const liveOf = (topic: unknown) => ({
	topics: [(topic as string | undefined) ?? "inbox"],
});

type Plugin = Parameters<typeof useCasePluginOf>[1];
type Compiled = ReturnType<Plugin["compile"]>;

/**
 * A use case over the box of the caller: what every one of them has, and the
 * check that no other formula reaches the box around it.
 */
function ofBox(
	name: string,
	description: string,
	actions: readonly string[],
	compile: (
		options: Readonly<Record<string, unknown>>,
	) => Pick<Compiled, "blueprint" | "response" | "steps"> &
		Partial<Pick<Compiled, "live">>,
) {
	return useCasePluginOf(name, {
		description,
		requires: { actions: actions as never, plugins: ["inboxItem"] },
		compile: (target, { name: given, topic, ...settings }) => {
			checkFormulas(target, "inbox");
			return {
				...settings,
				name:
					(given as string | undefined) ??
					`${name[0]?.toUpperCase()}${name.slice(1)}${target.entityName}`,
				context: Caller,
				dependencies: { repository: target.repository },
				...compile({ topic }),
			} as never;
		},
	});
}

/** The notices of the caller that are not archived, the newest first. */
export const inboxList = ofBox(
	"inboxList",
	"The notices of the box of the caller, the newest first.",
	["findPage"],
	({ topic }) => {
		const list = async (
			{ limit, offset }: { limit?: number; offset?: number },
			owner: string,
			run: Run,
		) => {
			const page = await boxOf(run).findPage({
				where: { owner, archived: false },
				orderBy: [{ key: "createdAt", direction: "desc" }],
				limit: limit ?? 20,
				offset: offset ?? 0,
			});
			return { ...page, items: page.items.map(shown) };
		};
		return {
			blueprint: blueprintOf((ctx) => ({
				limit: ctx.optional.integer({ min: 1, max: 100 }),
				offset: ctx.optional.integer({ min: 0 }),
			})),
			response: fields(() => ({
				items: listOf(Notice),
				total: Integer,
				limit: Integer,
				offset: Integer,
			})),
			live: liveOf(topic),
			steps: [
				{
					run: "list",
					fn: list,
					args: ["$input", "$context.userId"],
					as: "page",
				},
				{ return: "$page" },
			],
		};
	},
);

/** How many notices of the caller are unread. */
export const inboxUnread = ofBox(
	"inboxUnread",
	"How many notices of the box of the caller are unread.",
	["count"],
	({ topic }) => {
		const count = (owner: string, run: Run) =>
			boxOf(run).count({
				where: { owner, archived: false, unread: true },
			});
		return {
			blueprint: fields(() => ({})),
			response: fields(() => ({ unread: Integer })),
			live: liveOf(topic),
			steps: [
				{ run: "count", fn: count, args: ["$context.userId"], as: "unread" },
				{ return: { unread: "$unread" } },
			],
		};
	},
);

/**
 * A use case that changes one notice of the caller: `change` gives the keys it
 * stores, and `unchanged` the value of the one that says it still has to.
 */
const changing = (
	name: string,
	description: string,
	unchanged: Readonly<Record<string, boolean>>,
	change: () => Readonly<Record<string, unknown>>,
) =>
	ofBox(name, description, ["findById", "patch"], () => {
		const apply = async (id: string, owner: string, run: Run) => {
			const box = boxOf(run);
			const written = await box.patch(id, change(), {
				where: { owner, ...unchanged },
			});
			// Nothing written: done already, or no notice of this caller.
			return shown(written ?? ownedBy(await box.findById(id), owner, name));
		};
		return {
			blueprint: blueprintOf((ctx) => ({ id: ctx.string })),
			response: Notice,
			steps: [
				{
					run: "change",
					fn: apply,
					args: ["$input.id", "$context.userId"],
					as: "notice",
				},
				{ return: "$notice" },
			],
		};
	});

/** Marks a notice of the caller as read. */
export const inboxRead = changing(
	"inboxRead",
	"Marks a notice of the box of the caller as read.",
	{ unread: true },
	read,
);

/** Takes a notice of the caller out of the box. */
export const inboxArchive = changing(
	"inboxArchive",
	"Takes a notice out of the box of the caller.",
	{ archived: false },
	() => ({ archived: true, archivedAt: new Date().toISOString() }),
);

/** Marks every unread notice of the caller as read, `MOST` at a time. */
export const inboxReadAll = ofBox(
	"inboxReadAll",
	`Marks the unread notices of the box of the caller as read, ${MOST} at a time.`,
	["findMany", "patch"],
	() => {
		const readAll = async (owner: string, run: Run) => {
			const box = boxOf(run);
			const rows = await box.findMany({
				where: { owner, archived: false, unread: true },
				limit: MOST,
			});
			let marked = 0;
			for (const row of rows) {
				const written = await box.patch(row.id, read(), {
					where: { owner, unread: true },
				});
				if (written) marked++;
			}
			return marked;
		};
		return {
			blueprint: fields(() => ({})),
			response: fields(() => ({ read: Integer })),
			steps: [
				{ run: "readAll", fn: readAll, args: ["$context.userId"], as: "read" },
				{ return: { read: "$read" } },
			],
		};
	},
);
