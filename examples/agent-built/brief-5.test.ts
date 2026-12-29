import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { BRIEFS } from "./eval/briefs.ts";
import { type Invariant, LEGACY_INVARIANT_IDS } from "./eval/invariants.ts";
import { evaluateAfora, evaluateBaseline, type RunResult } from "./eval/run.ts";
import type { RecordedCall } from "./scripts/mcp.ts";
import { planOf } from "./scripts/plan.ts";
import { agentInstructions, baselineInstructions } from "./scripts/prompts.ts";
import { copyStart } from "./scripts/start.ts";
import { briefText } from "./scripts/storage.ts";

setDefaultTimeout(60_000);

const TMP = join(import.meta.dir, ".tmp", `brief-5-${process.pid}`);

afterAll(() => rm(TMP, { recursive: true, force: true }));

/** A run of brief 5 as the harness records one: its run.json and what it holds. */
async function recorded(
	parent: string,
	name: string,
	file: string,
	text: string,
) {
	const dir = join(TMP, parent, name);
	await mkdir(dir, { recursive: true });
	await writeFile(
		join(dir, "run.json"),
		JSON.stringify({ brief: 5, db: "memory", checks: 2, repairs: true }),
	);
	await writeFile(join(dir, file), text);
}

async function aforaRun(name: string, calls: readonly RecordedCall[]) {
	const run = `brief-5-${process.pid}-${name}`;
	await recorded("runs", run, "tool-calls.json", JSON.stringify(calls));
	try {
		return await evaluateAfora(run, { root: TMP });
	} finally {
		await rm(join(import.meta.dir, ".tmp/eval", run), {
			recursive: true,
			force: true,
		});
	}
}

async function baselineRun(name: string, app: string) {
	await recorded("baseline/runs", name, "app.ts", app);
	return evaluateBaseline(name, { root: TMP });
}

const startingApp = () =>
	readFile(join(import.meta.dir, BRIEFS[5].start.baseline, "app.ts"), "utf8");

const failing = ({ checks }: RunResult) =>
	checks.filter(({ ok }) => !ok).map(({ name }) => name);
const all = Object.fromEntries(LEGACY_INVARIANT_IDS.map((id) => [id, true]));

/** What the changes drop on purpose: the slug of everyone, and the option that set the organizer, which a step does now. */
const ACCEPTED = [
	"owner: CreateEvent by organizerId = userId",
	"409: Event.slug is unique",
];

/** The five changes, as an agent sends them: one patch of afora.json. */
const CHANGES = [
	{
		op: "add",
		path: "/properties/Description",
		value: { base: "string", with: { max: 280 } },
	},
	{
		op: "add",
		path: "/properties/PageLimit",
		value: { base: "integer", with: { min: 1, max: 100 } },
	},
	{
		op: "add",
		path: "/properties/PageOffset",
		value: { base: "integer", with: { min: 0 } },
	},
	{ op: "move", from: "/properties/Capacity", path: "/properties/Seats" },
	{
		op: "replace",
		path: "/entities/Event",
		value: {
			fields: {
				title: "text",
				slug: "EventSlug",
				seats: "Seats",
				description: "Description?",
				organizerId: "id",
			},
			change: ["title", "seats", "description"],
		},
	},
	{
		op: "replace",
		path: "/repositories/Events/actions",
		value: ["findById", "findPage", "exists", "create", "update"],
	},
	{ op: "add", path: "/repositories/Tickets/actions/-", value: "delete" },
	{
		op: "replace",
		path: "/useCases/CreateEvent",
		value: {
			input: {
				fields: {
					title: "text",
					slug: "EventSlug",
					seats: "Seats",
					description: "Description?",
				},
			},
			response: { fields: { event: "Event" } },
			context: { fields: { userId: "id" } },
			dependencies: { events: "Events" },
			errors: ["UseCaseEntityConflict"],
			route: { method: "post", path: "/events", status: 201 },
			access: { context: { userId: "subject" } },
			implementation: {
				steps: [
					{
						find: "events.exists",
						args: [
							{
								where: {
									organizerId: "$context.userId",
									slug: "$input.slug",
								},
							},
						],
						as: "taken",
					},
					{
						ensure: "equals",
						value: "$taken",
						other: false,
						error: "UseCaseEntityConflict",
					},
					{
						build: "Event",
						values: {
							title: "$input.title",
							slug: "$input.slug",
							seats: "$input.seats",
							description: "$input.description",
							organizerId: "$context.userId",
						},
						as: "event",
					},
					{ create: "events", value: "$event", as: "saved" },
					{ return: { event: "$saved" } },
				],
			},
		},
	},
	{
		op: "add",
		path: "/useCases/ListEvents",
		value: {
			// Its own bounds: the standard `list` has no lower one for `limit` and `offset`.
			input: { fields: { limit: "PageLimit?", offset: "PageOffset?" } },
			response: { fields: { items: "Event[]", total: "integer" } },
			context: { fields: { userId: "id" } },
			dependencies: { events: "Events" },
			implementation: {
				steps: [
					{
						find: "events.findPage",
						args: [
							{
								where: { organizerId: "$context.userId" },
								orderBy: [{ key: "slug", direction: "asc" }],
								limit: "$input.limit",
								offset: "$input.offset",
							},
						],
						as: "page",
					},
					{ return: { items: "$page.items", total: "$page.total" } },
				],
			},
			route: { method: "get", path: "/events" },
			access: { context: { userId: "subject" } },
		},
	},
	{
		op: "add",
		path: "/useCases/DeleteTicket",
		value: {
			input: { fields: { eventId: "id", ticketId: "id" } },
			response: { fields: { ticket: "Ticket" } },
			context: { fields: { userId: "id" } },
			dependencies: { events: "Events", tickets: "Tickets" },
			errors: ["UseCaseEntityNotFound"],
			route: { method: "delete", path: "/events/{eventId}/tickets/{ticketId}" },
			access: { context: { userId: "subject" } },
			implementation: {
				steps: [
					{ find: "events.findById", args: ["$input.eventId"], as: "event" },
					{
						ensure: "exists",
						value: "$event",
						error: "UseCaseEntityNotFound",
					},
					{
						ensure: "equals",
						value: "$event.organizerId",
						other: "$context.userId",
						error: "UseCaseEntityNotFound",
					},
					{ find: "tickets.findById", args: ["$input.ticketId"], as: "ticket" },
					{
						ensure: "exists",
						value: "$ticket",
						error: "UseCaseEntityNotFound",
					},
					{
						ensure: "equals",
						value: "$ticket.eventId",
						other: "$input.eventId",
						error: "UseCaseEntityNotFound",
					},
					{ delete: "tickets", value: "$ticket" },
					{ return: { ticket: "$ticket" } },
				],
			},
		},
	},
	{
		op: "replace",
		path: "/useCases/BuyTicket/implementation/steps/3/other",
		value: "$event.seats",
	},
	{ op: "add", path: "/commands/Organizing/transaction", value: true },
	{
		op: "add",
		path: "/commands/Organizing/useCases/list",
		value: "ListEvents",
	},
	{
		op: "add",
		path: "/commands/Ticketing/useCases/drop",
		value: "DeleteTicket",
	},
	{
		op: "add",
		path: "/commands/Ticketing/context",
		value: { fields: { userId: "id?" } },
	},
];

/** The same five changes by hand in the baseline's app.ts. */
const EDITS: readonly (readonly [string, string])[] = [
	[
		"		capacity: z.number().int().min(1),\n",
		"		seats: z.number().int().min(1),\n		description: z.string().max(280).optional(),\n",
	],
	[
		"		capacity: z.number().int().min(1).optional(),\n",
		"		seats: z.number().int().min(1).optional(),\n		description: z.string().max(280).optional(),\n",
	],
	["	capacity: number;\n", "	seats: number;\n	description?: string;\n"],
	[
		"eventsBySlug.has(body.slug)",
		'eventsBySlug.has(organizer.id + "/" + body.slug)',
	],
	[
		"		capacity: body.capacity,\n",
		"		seats: body.seats,\n		description: body.description,\n",
	],
	[
		"eventsBySlug.set(event.slug, event.id)",
		'eventsBySlug.set(organizer.id + "/" + event.slug, event.id)',
	],
	[
		"	if (body.capacity !== undefined) event.capacity = body.capacity;\n",
		"	if (body.seats !== undefined) event.seats = body.seats;\n	if (body.description !== undefined) event.description = body.description;\n",
	],
	["sold >= event.capacity", "sold >= event.seats"],
	[
		'app.get("/events/:id"',
		[
			"const Page = z.object({",
			"	limit: z.coerce.number().int().min(1).max(100).default(20),",
			"	offset: z.coerce.number().int().min(0).default(0),",
			"});",
			"",
			'app.get("/events", async (c) => {',
			"	const organizer = await caller(c.req.raw);",
			"	const page = Page.safeParse(c.req.query());",
			'	if (!page.success) throw new Problem(400, "Bad Request");',
			"	const own = [...events.values()]",
			"		.filter((event) => event.organizerId === organizer.id)",
			"		.sort((a, b) => (a.slug < b.slug ? -1 : 1));",
			"	const { limit, offset } = page.data;",
			"	return c.json({ items: own.slice(offset, offset + limit), total: own.length });",
			"});",
			"",
			'app.delete("/events/:eventId/tickets/:ticketId", async (c) => {',
			"	const organizer = await caller(c.req.raw);",
			'	const event = ownedEvent(c.req.param("eventId"), organizer);',
			'	const ticket = tickets.get(c.req.param("ticketId"));',
			"	if (!ticket || ticket.eventId !== event.id) {",
			'		throw new Problem(404, "Not Found", "No such ticket.");',
			"	}",
			"	tickets.delete(ticket.id);",
			"	ticketCount.set(event.id, (ticketCount.get(event.id) ?? 1) - 1);",
			"	return c.json({ ticket });",
			"});",
			"",
			'app.get("/events/:id"',
		].join("\n"),
	],
];

describe("brief 5, changes to a finished application (#468)", () => {
	test("both sides start from a run of brief 2 that holds every invariant (#468)", async () => {
		const { start } = BRIEFS[5];
		for (const result of [
			await evaluateAfora(basename(start.afora)),
			await evaluateBaseline(basename(start.baseline)),
		]) {
			expect(result.brief).toBe(2);
			expect(result.passed).toEqual(all);
		}
		// What is copied is the deliverable, and nothing of how it was made.
		for (const side of ["afora", "baseline"] as const) {
			const dir = join(TMP, `start-${side}`);
			await mkdir(dir, { recursive: true });
			await copyStart(5, side, dir);
			expect((await readdir(dir)).sort()).toEqual(
				side === "afora" ? ["afora.json", "src"] : ["app.ts"],
			);
		}
	});

	test("the applications as they start fail each of the five changes (#468)", async () => {
		for (const result of [
			await aforaRun("unchanged", []),
			await baselineRun("unchanged", await startingApp()),
		]) {
			expect(result.error).toBeUndefined();
			const changes = new Set(failing(result).map((name) => name[0]));
			for (const change of ["1", "2", "3", "4", "5"]) {
				expect([...changes]).toContain(change);
			}
		}
	});

	test("the five changes are one afora_spec_upsert with ops, and hold every invariant (#468)", async () => {
		const result = await aforaRun("changed", [
			{
				tool: "afora_spec_upsert",
				arguments: { ops: CHANGES, accept: ACCEPTED },
				isError: false,
			},
			{ tool: "afora_generate", arguments: {}, isError: false },
		]);
		expect(result.error).toBeUndefined();
		expect(failing(result)).toEqual([]);
		expect(result.passed).toEqual(all);
	});

	test("the same changes written by hand hold them too (#468)", async () => {
		let app = await startingApp();
		for (const [from, to] of EDITS) {
			expect(app).toContain(from);
			app = app.replace(from, () => to);
		}
		const result = await baselineRun("changed", app);
		expect(result.error).toBeUndefined();
		expect(failing(result)).toEqual([]);
		expect(result.passed).toEqual(all);

		// And a change that breaks a guarantee is seen.
		const broken: [Invariant, string, string][] = [
			["ownership", "event.organizerId === organizer.id", "true"],
			["unique", 'organizer.id + "/" + body.slug', '"none"'],
			["concurrency", "(ticketCount.get(event.id) ?? 1) - 1", "0"],
		];
		for (const [invariant, from, to] of broken) {
			expect(app).toContain(from);
			const { passed } = await baselineRun(
				invariant,
				app.replace(from, () => to),
			);
			expect({ invariant, held: passed[invariant] }).toEqual({
				invariant,
				held: false,
			});
		}
	});

	test("both sides are told of the application they start from, and only in memory (#468)", async () => {
		expect(agentInstructions("memory", 5)).toContain("finished application");
		expect(baselineInstructions("memory", 5)).toContain("finished application");
		for (const brief of [2, 3] as const) {
			expect(agentInstructions("memory", brief)).not.toContain("finished");
			expect(baselineInstructions("memory", brief)).toContain("nothing else");
		}
		expect(planOf(["--briefs", "5"], {}).briefs).toEqual([5]);
		expect(() => planOf(["--briefs", "2,5", "--db", "sqlite"], {})).toThrow(
			"in memory",
		);
		expect(briefText(5, "sqlite")).rejects.toThrow("in memory");
	});
});
