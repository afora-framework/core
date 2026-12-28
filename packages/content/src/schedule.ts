import {
	BooleanProperty,
	optionalOf,
	UseCaseEntityConflict,
	UseCaseEntityNotFound,
	useCasePluginOf,
} from "@afora/core";
import { goingLive, replaced } from "./publish-state";
import { SCHEDULE_KEYS } from "./records";
import {
	entryOf,
	find,
	holding,
	type Revision,
	RevisionView,
	revisionsOf,
	viewOf,
} from "./revisions";
import { fields, inputs, metaOf, type RunOptions, type Target } from "./shared";

/** What a job of a schedule is given. */
const jobFields = (target: Target, entryId: unknown) => ({
	entryId: entryId as never,
	number: inputs.number,
	at: inputs.instant,
	...(target.scope === undefined
		? {}
		: { tenant: target.field(target.scope.key).input.field }),
});

const jobOf = (target: Target, name: "PublishDue" | "UnpublishDue"): string =>
	`${target.entityName.charAt(0).toLowerCase()}${target.entityName.slice(1)}${name}`;

/** The entry of a schedule, checked as `revisioned` checks it. */
function scheduledEntry(target: Target) {
	const open = SCHEDULE_KEYS.filter((key) => target.changeKeys.includes(key));
	if (open.length > 0) {
		target.unavailable(
			`${open.map((key) => `"${key}"`).join(", ")} must not be in the change of the entity: "schedule" sets them`,
		);
	}
	return entryOf(target, ["findById"]);
}

/**
 * The revisions a schedule is of: the one of the number; else the latest for
 * a time to publish, the published one, when there is one, for an end alone,
 * and both to cancel.
 */
async function targets(
	input: {
		entryId: string;
		number?: number;
		publishAt?: string;
		unpublishAt?: string;
	},
	run: RunOptions,
): Promise<Revision[]> {
	if (input.number !== undefined) {
		return [await find(input.entryId, input.number, run)];
	}
	const revisions = revisionsOf(run);
	const [latest] = await revisions.findMany({
		where: { entry: input.entryId },
		orderBy: [{ key: "number", direction: "desc" }],
		limit: 1,
	});
	if (latest === undefined) {
		throw new UseCaseEntityNotFound({ source: "schedule" });
	}
	if (input.publishAt !== undefined) return [latest];
	const live = await revisions.findByLiveOf(input.entryId);
	if (live === undefined || live.id === latest.id) return [latest];
	return input.unpublishAt === undefined ? [live, latest] : [live];
}

/** Says when a revision is published and when it stops being. */
export const schedule = useCasePluginOf("schedule", {
	description:
		"Says when a revision of an entry is published and when it is unpublished; what was scheduled for it before is replaced, and a time left out is cancelled.",
	requires: {
		actions: ["findByLiveOf", "findByNumberKey", "findMany", "update"],
		plugins: ["revisioned", "scheduled"],
	},
	compile: (target, options) => {
		const { entries, entry } = scheduledEntry(target);
		const utc = (instant: string | undefined) =>
			instant === undefined ? undefined : new Date(instant).toISOString();
		const plan = async (
			input: {
				entryId: string;
				number?: number;
				publishAt?: string;
				unpublishAt?: string;
			},
			run: RunOptions,
		) => {
			const revisions = revisionsOf(run);
			const publishAt = utc(input.publishAt);
			const unpublishAt = utc(input.unpublishAt);
			if (
				publishAt !== undefined &&
				unpublishAt !== undefined &&
				unpublishAt <= publishAt
			) {
				throw new UseCaseEntityConflict({
					source: "schedule",
					message: "unpublishAt must be after publishAt.",
				});
			}
			const saved: Revision[] = [];
			for (const found of await targets(input, run)) {
				saved.push(await revisions.update(found.plan(publishAt, unpublishAt)));
			}
			return {
				item: viewOf(saved[0] as Revision),
				publishes: publishAt !== undefined,
				unpublishes: unpublishAt !== undefined,
			};
		};
		const tenant =
			target.scope === undefined
				? {}
				: { tenant: `$context.${target.scope.context}` };
		const enqueue = (
			name: "PublishDue" | "UnpublishDue",
			at: "publishAt" | "unpublishAt",
			flag: "publishes" | "unpublishes",
		) => ({
			enqueue: jobOf(target, name),
			input: {
				entryId: "$input.entryId",
				number: "$planned.item.number",
				at: `$planned.item.${at}`,
				...tenant,
			},
			at: `$planned.item.${at}`,
			when: { eq: [`$planned.${flag}`, true] },
		});
		return {
			...metaOf(target, options, "Schedule"),
			blueprint: fields(() => ({
				entryId: entry.field("id").field,
				number: optionalOf(inputs.number),
				publishAt: optionalOf(inputs.instant),
				unpublishAt: optionalOf(inputs.instant),
			})),
			response: fields(() => ({ item: RevisionView })),
			dependencies: { repository: target.repository, entries },
			errors: [UseCaseEntityNotFound, UseCaseEntityConflict],
			steps: [
				...holding,
				{ run: "plan", fn: plan, args: ["$input"], as: "planned" },
				enqueue("PublishDue", "publishAt", "publishes"),
				enqueue("UnpublishDue", "unpublishAt", "unpublishes"),
				{ return: { item: "$planned.item" } },
			],
		};
	},
});

interface Due {
	readonly entryId: string;
	readonly number: number;
	readonly at: string;
}

/**
 * Takes off what a window that ended would have taken: its own revision, and
 * the one it would have taken the place of.
 */
async function endOfWindow(
	due: Revision,
	current: Revision | undefined,
	publishAt: string,
	run: RunOptions,
): Promise<void> {
	if (current === undefined) return;
	// One published after the window began, and newer than it, stays.
	const later =
		current.number > due.number && (current.publishedAt as string) >= publishAt;
	if (!later)
		await revisionsOf(run).update(current.retire().plan(undefined, undefined));
}

/** Publishes what is due, when its row still asks for that time. */
async function publishDue(
	item: unknown,
	{ entryId, number, at }: Due,
	now: string,
	run: RunOptions,
): Promise<boolean> {
	const revisions = revisionsOf(run);
	const due = await revisions.findByNumberKey(`${entryId}:${number}`);
	// A deleted entry is not published; a time that changed has a job of its own.
	if (item === undefined || due?.publishAt !== at) return false;
	const current = await revisions.findByLiveOf(entryId);
	// A run so late that it should be off again publishes nothing.
	if (due.unpublishAt !== undefined && due.unpublishAt <= now) {
		await endOfWindow(due, current, at, run);
		if (current?.id !== due.id) {
			await revisions.update(due.plan(undefined, undefined));
		}
		return false;
	}
	const next = current?.id === due.id ? current : due;
	// Read before the one before lets go of its end.
	const live = goingLive(next, current, entryId, now, undefined);
	if (current && current.id !== due.id) {
		await revisions.update(replaced(current));
	}
	await revisions.update(live);
	return true;
}

/** Unpublishes what is due, when its row still asks for that time. */
async function unpublishDue(
	_item: unknown,
	{ entryId, number, at }: Due,
	_now: string,
	run: RunOptions,
): Promise<boolean> {
	const revisions = revisionsOf(run);
	const due = await revisions.findByNumberKey(`${entryId}:${number}`);
	const live = await revisions.findByLiveOf(entryId);
	const own = due?.unpublishAt === at;
	// The end that went to the revision that took its place.
	const carried = live?.unpublishAt === at;
	if (!own && !carried) return false;
	if (carried) {
		await revisions.update(live.retire().plan(undefined, undefined));
	} else if (due?.publishAt !== undefined) {
		// Its publish never ran: what it would have replaced goes too.
		await endOfWindow(due, live, due.publishAt, run);
	}
	// Its time to be public is over, so a publish still waiting is too.
	if (own && due && due.id !== live?.id) {
		await revisions.update(due.plan(undefined, undefined));
	}
	return true;
}

/** The run of a job of a schedule: called otherwise, there is nothing. */
const running = (
	verb: "ScheduledPublish" | "ScheduledUnpublish",
	description: string,
	fn: typeof publishDue,
) =>
	({
		description,
		requires: {
			actions: ["findByLiveOf", "findByNumberKey", "update"],
			plugins: ["revisioned", "scheduled"],
		},
		compile: (target, options) => {
			const { entries, entry } = scheduledEntry(target);
			return {
				...metaOf(target, options, verb),
				blueprint: fields(() => jobFields(target, entry.field("id").field)),
				response: fields(() => ({ done: BooleanProperty })),
				dependencies: { repository: target.repository, entries },
				errors: [UseCaseEntityNotFound],
				steps: [
					{
						ensure: "exists",
						value: "$delivery.id",
						error: UseCaseEntityNotFound,
					},
					{
						find: "entries.findById",
						args: ["$input.entryId"],
						lock: true,
						as: "item",
					},
					{
						run: "due",
						fn,
						args: ["$item", "$input", "$now"],
						as: "done",
					},
					{ return: { done: "$done" } },
				],
			};
		},
	}) satisfies Parameters<typeof useCasePluginOf>[1];

export const scheduledPublish = useCasePluginOf(
	"scheduledPublish",
	running(
		"ScheduledPublish",
		"Publishes a revision whose time has come: the run of its job, refused when called otherwise.",
		publishDue,
	),
);

export const scheduledUnpublish = useCasePluginOf(
	"scheduledUnpublish",
	running(
		"ScheduledUnpublish",
		"Unpublishes a revision whose time is over: the run of its job, refused when called otherwise.",
		unpublishDue,
	),
);
