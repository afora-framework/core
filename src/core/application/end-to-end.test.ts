import { describe, expect, test } from "bun:test";
import {
	type Authenticator,
	compileRoutes,
	type HttpRequest,
	type IRepositoryProvider,
} from "../../adapters";
import {
	CurrentDelivery,
	Delivery,
	deliveriesOf,
	IdempotencyKey,
	idempotencyKeysOf,
	jobOf,
} from "../../experimental";
import {
	applicationOf,
	blueprintOf,
	commandOf,
	type EventDefinition,
	entityOf,
	eventOf,
	inMemoryProvider,
	outputOf,
	type Principal,
	repositoryOf,
	useCaseOf,
} from "../../index";
import { manualClock } from "../../testing/index";

// An application as a user writes it: notes per project (the tenant), served
// over HTTP, idempotent, with a subscription, a job and a schedule.

const START = "2027-03-10T12:02:00.000Z";
const KEY = "0f5c2a9e-7a31-4a55-9d0c-3b8f1c1d2e4f";

class Note extends entityOf(
	blueprintOf((ctx) => ({ projectId: ctx.string, title: ctx.text })),
	{ name: "Note", onCreate: () => Created, versioned: true, change: ["title"] },
) {}
const Created: EventDefinition = eventOf("created", Note);

class Receipt extends entityOf(
	blueprintOf((ctx) => ({ projectId: ctx.string, noteId: ctx.string })),
	{ name: "Receipt" },
) {}
class Tick extends entityOf(
	blueprintOf((ctx) => ({ name: ctx.string })),
	{ name: "Tick" },
) {}

const scope = { key: "projectId", context: "projectId" } as const;
const Notes = repositoryOf({
	entity: Note,
	actions: ["create", "findPage", "findById", "update"],
	scope,
});
const Receipts = repositoryOf({
	entity: Receipt,
	actions: ["create", "findPage"],
	scope,
});
const Ticks = repositoryOf({ entity: Tick, actions: ["create", "count"] });
const Deliveries = deliveriesOf();
const IdempotencyKeys = idempotencyKeysOf();

const Nothing = blueprintOf(() => ({}));
const Tenant = blueprintOf((ctx) => ({ projectId: ctx.string }));

/** The job: writes a receipt in the tenant of the note. */
class RecordReceipt extends useCaseOf({
	name: "Record",
	blueprint: blueprintOf((ctx) => ({
		noteId: ctx.string,
		projectId: ctx.string,
	})),
	context: Tenant,
	response: blueprintOf((ctx) => ({ deliveryId: ctx.optionalOf(ctx.string) })),
	dependencies: { receipts: Receipts, delivery: CurrentDelivery },
}) {
	override async execute({ receipts, delivery } = this.dependencies) {
		await receipts.create(
			new Receipt({
				projectId: this.context.projectId,
				noteId: this.input.noteId,
			}),
		);
		return { deliveryId: delivery?.id };
	}
}

/** What the subscription runs: it enqueues the job, in the tenant of the call. */
class Announce extends useCaseOf({
	name: "Announce",
	blueprint: blueprintOf((ctx) => ({ noteId: ctx.string })),
	context: Tenant,
	response: Nothing,
	dependencies: { reports: jobOf("record", RecordReceipt) },
}) {
	override async execute({ reports } = this.dependencies) {
		await reports.enqueue(
			{ noteId: this.input.noteId, projectId: this.context.projectId },
			{ key: `${this.context.projectId}:${this.input.noteId}` },
		);
		return {};
	}
}

/** What the schedule enqueues. */
class Sweep extends useCaseOf({
	name: "Sweep",
	blueprint: Nothing,
	response: Nothing,
	dependencies: { ticks: Ticks },
}) {
	override async execute({ ticks } = this.dependencies) {
		await ticks.create(new Tick({ name: "sweep" }));
		return {};
	}
}

const tenant = { context: "projectId" } as const;
const Api = commandOf({
	name: "Api",
	useCases: (ctx) => ({
		write: ctx.create(Notes, {
			name: "WriteNote",
			idempotent: true,
			access: { scopes: ["notes:write"], tenant },
		}),
		edit: ctx.update(Notes, {
			name: "EditNote",
			access: { scopes: ["notes:write"], tenant },
		}),
		notes: ctx.list(Notes, {
			name: "ListNotes",
			access: { scopes: ["notes:read"], tenant },
		}),
		receipts: ctx.list(Receipts, {
			name: "ListReceipts",
			access: { scopes: ["notes:read"], tenant },
		}),
	}),
	transaction: true,
});
const Announcer = commandOf({
	name: "Announcer",
	useCases: { announce: Announce },
	transaction: true,
});
const Reports = commandOf({
	name: "Reports",
	useCases: { record: RecordReceipt },
	transaction: true,
});
const Sweeps = commandOf({ name: "Sweeps", useCases: { sweep: Sweep } });

/** One instance of the application; instances given a provider share its store. */
function instanceOf(provider: IRepositoryProvider, clock = manualClock(START)) {
	const App = applicationOf({
		name: "newsroom",
		provider,
		runtime: { clock },
		entities: { Note, Receipt, Tick, Delivery, IdempotencyKey },
		repositories: { Notes, Receipts, Ticks, Deliveries, IdempotencyKeys },
		commands: { Api, Announcer, Reports, Sweeps },
		outputs: {
			Http: outputOf({
				name: "Http",
				commands: [Api],
				access: { required: true },
			}),
		},
		idempotency: { repository: IdempotencyKeys },
		delivery: { repository: Deliveries },
		subscriptions: {
			announceNote: {
				on: "Note.created",
				run: "Announcer.announce",
				input: { noteId: "$event.id" },
				context: { projectId: "$event.projectId" },
			},
		},
		jobs: {
			record: {
				run: "Reports.record",
				context: { projectId: "$input.projectId" },
			},
			sweep: { run: "Sweeps.sweep" },
		},
		schedules: { poll: { job: "sweep", every: { minutes: 5 } } },
	});

	const people: Record<string, Principal> = {
		ana: {
			subject: "ana",
			scopes: [],
			tenants: { a: ["notes:write", "notes:read"] },
		},
		ben: {
			subject: "ben",
			scopes: [],
			tenants: { b: ["notes:write", "notes:read"] },
		},
	};
	const authenticator: Authenticator = (request) => {
		const token = request.header("authorization")?.replace("Bearer ", "");
		return (token && people[token]) || null;
	};
	const { operations } = App.outputs.Http;
	const table = compileRoutes(
		operations,
		{ context: { headers: { projectId: "x-project" } } },
		{ output: { name: "Http", statuses: App.outputs.Http.statuses } },
		{ source: "test", authenticator },
	);

	/** A request to an operation through the HTTP routes. */
	async function http(
		id: string,
		who: {
			ifMatch?: string;
			token?: string;
			project?: string;
			key?: string;
			body?: object;
		},
	) {
		const route = table.routes.find(({ operation }) => operation.id === id);
		if (!route) throw new Error(id);
		const headers: Record<string, string | undefined> = {
			"content-type": "application/json",
			authorization: who.token && `Bearer ${who.token}`,
			"x-project": who.project,
			"idempotency-key": who.key,
			"if-match": who.ifMatch,
		};
		const request: HttpRequest = {
			param: () => undefined,
			query: () => ({}),
			header: (name) => headers[name.toLowerCase()],
			text: () => JSON.stringify(who.body ?? {}),
		};
		const result = await route.handle(request);
		return {
			status: result.status,
			headers: result.headers as Record<string, string>,
			body: JSON.parse((result.body as string) || "null") as Record<
				string,
				unknown
			> | null,
		};
	}
	return { App, clock, http };
}

const itemsOf = <T>(body: Record<string, unknown> | null) =>
	(body?.items ?? []) as T[];
const titlesOf = (body: Record<string, unknown> | null) =>
	itemsOf<{ title: string }>(body).map(({ title }) => title);
const noteIdsOf = (body: Record<string, unknown> | null) =>
	itemsOf<{ noteId: string }>(body)
		.map(({ noteId }) => noteId)
		.sort();

describe("the pieces of beta 2, together", () => {
	test("a call, its event, a job and a schedule, in the tenant of each call (#202, #486, #198, #363, #371)", async () => {
		const provider = inMemoryProvider();
		const clock = manualClock(START);
		const first = instanceOf(provider, clock);
		const second = instanceOf(provider, clock);
		const { http } = first;

		// 1. HTTP, access per tenant, an idempotent call.
		const asAna = { token: "ana", project: "a" };
		const written = await http("Api.write", {
			...asAna,
			key: KEY,
			body: { title: "Opening" },
		});
		expect(written.status).toBe(200);
		const again = await http("Api.write", {
			...asAna,
			key: KEY,
			body: { title: "Opening" },
		});
		expect(again).toEqual(written);
		expect(titlesOf((await http("Api.notes", asAna)).body)).toEqual([
			"Opening",
		]);

		// Another tenant's principal is refused, whatever the key.
		const refused = await http("Api.write", {
			token: "ben",
			project: "a",
			key: KEY,
			body: { title: "Intruder" },
		});
		expect(refused.status).toBe(403);
		expect(
			(await http("Api.notes", { token: "ben", project: "a" })).status,
		).toBe(403);
		expect((await http("Api.notes", { project: "a" })).status).toBe(401);

		// Tenant B writes with the same key: another key, another note.
		const asBen = { token: "ben", project: "b" };
		expect(
			(
				await http("Api.write", {
					...asBen,
					key: KEY,
					body: { title: "Other" },
				})
			).status,
		).toBe(200);

		// 2 and 4. Nothing ran yet; two drains by two instances run each thing once.
		expect((await http("Api.receipts", asAna)).body?.total).toBe(0);
		await Promise.all([
			first.App.deliveries.drain(),
			second.App.deliveries.drain(),
		]);
		await Promise.all([
			first.App.deliveries.drain(),
			second.App.deliveries.drain(),
		]);
		const total = async () =>
			Promise.all(
				["a", "b"].map(async (project) => ({
					project,
					notes: (
						await http("Api.notes", {
							token: project === "a" ? "ana" : "ben",
							project,
						})
					).body?.total,
					receipts: (
						await http("Api.receipts", {
							token: project === "a" ? "ana" : "ben",
							project,
						})
					).body?.total,
				})),
			);
		expect(await total()).toEqual([
			{ project: "a", notes: 1, receipts: 1 },
			{ project: "b", notes: 1, receipts: 1 },
		]);

		// 3. The schedule ticked once, whichever instance looked.
		const ticks = () => first.App.repositories.Ticks.count();
		expect(await ticks()).toBe(1);

		// A later drain runs nothing, and a tick is enqueued only when its time comes.
		for (const { App } of [first, second]) {
			expect(await App.deliveries.drain()).toMatchObject({
				done: 0,
				failed: 0,
				dead: 0,
			});
		}
		expect(await ticks()).toBe(1);
		expect(await total()).toEqual([
			{ project: "a", notes: 1, receipts: 1 },
			{ project: "b", notes: 1, receipts: 1 },
		]);
		clock.advance({ minutes: 5 });
		await Promise.all([
			first.App.deliveries.drain(),
			second.App.deliveries.drain(),
		]);
		expect(await ticks()).toBe(2);

		// 4. Tenant B sees none of the results of tenant A, nor the other way round.
		const receiptsOfA = await http("Api.receipts", asAna);
		const receiptsOfB = await http("Api.receipts", asBen);
		const notesOfA = await http("Api.notes", asAna);
		const notesOfB = await http("Api.notes", asBen);
		expect(titlesOf(notesOfA.body)).toEqual(["Opening"]);
		expect(titlesOf(notesOfB.body)).toEqual(["Other"]);
		const idOf = (body: Record<string, unknown> | null) =>
			itemsOf<{ id: string }>(body)[0]?.id as string;
		expect(noteIdsOf(receiptsOfA.body)).toEqual([idOf(notesOfA.body)]);
		expect(noteIdsOf(receiptsOfB.body)).toEqual([idOf(notesOfB.body)]);
		expect(idOf(notesOfA.body)).not.toBe(idOf(notesOfB.body));
	});

	test("a change that expects a version: current, stale, and another tenant (#371)", async () => {
		const { http, App } = instanceOf(inMemoryProvider());
		const asAna = { token: "ana", project: "a" };
		const asBen = { token: "ben", project: "b" };
		await http("Api.write", { ...asAna, body: { title: "v1" } });
		const listed = itemsOf<{ id: string; version: number }>(
			(await http("Api.notes", asAna)).body,
		)[0] as { id: string; version: number };

		const edited = await http("Api.edit", {
			...asAna,
			ifMatch: `"${listed.version}"`,
			body: { id: listed.id, title: "v2" },
		});
		expect(edited.status).toBe(200);
		expect(edited.headers.etag).toBe(`"${listed.version + 1}"`);

		// The same tag again is stale: nothing is written, and `current` is what is stored.
		const stale = await http("Api.edit", {
			...asAna,
			ifMatch: `"${listed.version}"`,
			body: { id: listed.id, title: "v3" },
		});
		expect(stale.status).toBe(409);
		expect(stale.body?.current).toMatchObject({
			id: listed.id,
			title: "v2",
			version: listed.version + 1,
		});
		const stored = itemsOf<{ title: string; version: number }>(
			(await http("Api.notes", asAna)).body,
		);
		expect(stored.map(({ title }) => title)).toEqual(["v2"]);
		expect(stored[0]?.version).toBe(listed.version + 1);

		// Another tenant's principal, with the right tag, learns nothing.
		const other = await http("Api.edit", {
			...asBen,
			ifMatch: `"${listed.version + 1}"`,
			body: { id: listed.id, title: "taken" },
		});
		expect([403, 404]).toContain(other.status);
		expect(other.body?.current).toBeUndefined();
		const intruder = await http("Api.edit", {
			token: "ben",
			project: "a",
			ifMatch: `"${listed.version + 1}"`,
			body: { id: listed.id, title: "taken" },
		});
		expect([403, 404]).toContain(intruder.status);
		expect(intruder.body?.current).toBeUndefined();
		expect(
			itemsOf<{ title: string }>((await http("Api.notes", asAna)).body).map(
				({ title }) => title,
			),
		).toEqual(["v2"]);
		await App.stop?.();
	});
});
