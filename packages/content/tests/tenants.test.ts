import { expect, test } from "bun:test";
import {
	applicationOf,
	blueprintOf,
	commandOf,
	entityOf,
	inMemoryProvider,
	optionalOf,
	repositoryOf,
	resourceOf,
} from "@afora/core";
import { statusOf } from "@afora/core/adapters";
import { Delivery, deliveriesOf } from "@afora/core/experimental";
import { manualClock } from "@afora/core/testing";
import { ContentFormulas } from "../src/index";
import { refusalOf } from "./content.fixtures";

const { revisioned, scheduled } = ContentFormulas.context;

class Note extends entityOf(
	blueprintOf((ctx) => ({ tenantId: ctx.text, title: ctx.text })),
	{ name: "Note", change: ["title"] },
) {}
class NoteRevision extends entityOf(
	blueprintOf((ctx) => ({ tenantId: ctx.text, entry: optionalOf(Note) })),
	{
		name: "NoteRevision",
		formulas: [
			revisioned,
			scheduled({ jobContext: { tenantId: "$input.tenant" } }),
		],
	},
) {}

function notesOf() {
	const clock = manualClock();
	const scope = { key: "tenantId", context: "tenantId" } as const;
	const Notes = repositoryOf({
		entity: Note,
		scope,
		actions: ["findById", "create", "update"],
	});
	const Revisions = repositoryOf({
		entity: NoteRevision,
		scope,
		relations: [Notes],
		actions: [
			"findByNumberKey",
			"findByLiveOf",
			"findMany",
			"findPage",
			"create",
			"update",
		],
	});
	const Deliveries = deliveriesOf();
	const Content = commandOf({
		name: "Content",
		transaction: true,
		context: blueprintOf((ctx) => ({ tenantId: ctx.text })),
		useCases: (ctx) => ({
			...resourceOf(Notes, {
				path: "/notes",
				actions: ["create"],
				access: { public: true },
			})(ctx),
			...resourceOf(Revisions, {
				path: "/revisions",
				actions: [],
				access: {
					published: { public: true },
					publishedList: { public: true },
				},
			} as never)(ctx),
		}),
	});
	const App = applicationOf({
		name: "notes",
		commands: { Content },
		repositories: { Notes, Revisions, Deliveries },
		entities: { Note, NoteRevision, Delivery },
		provider: inMemoryProvider(),
		delivery: { repository: Deliveries },
		runtime: { clock },
	});
	const run = async (
		tenantId: string,
		operation: string,
		input: object = {},
		// biome-ignore lint/suspicious/noExplicitAny: the answer of any operation
	): Promise<any> =>
		App.commands.Content.run(
			operation as never,
			input as never,
			{
				context: { tenantId },
			} as never,
		);
	return { App, clock, run };
}

test("a tenant reads and writes its own revisions alone, and a job runs in the tenant that asked for it (#657)", async () => {
	const { App, clock, run } = notesOf();
	const entryId = (await run("a", "create", { title: "n" })).item.id;
	await run("a", "revise", { entryId, title: "Of a" });
	for (const [operation, input] of [
		["revise", { entryId }],
		["publish", { entryId }],
		["revision", { entryId, number: 1 }],
		["schedule", { entryId }],
	] as const) {
		expect(statusOf(await refusalOf(run("b", operation, input)))).toBe(404);
	}
	await run("a", "schedule", {
		entryId,
		publishAt: new Date(clock.now() + 1000).toISOString(),
	});
	clock.advance({ hours: 1 });
	await App.deliveries.drain();
	expect((await run("a", "published", { entryId })).item.number).toBe(1);
	expect((await run("b", "publishedList")).total).toBe(0);
	expect(statusOf(await refusalOf(run("b", "published", { entryId })))).toBe(
		404,
	);
});
