import { describe, expect, test } from "bun:test";
import { Type } from "typebox";
import {
	type Authenticator,
	compileRoutes,
	type HttpRequest,
} from "../../adapters";
import {
	AuditEntry,
	AuditLogAppendOnly,
	AuditLogRequired,
	auditEntriesOf,
	auditedAs,
	Delivery,
	deliveriesOf,
} from "../../experimental";
import {
	applicationOf,
	blueprintOf,
	commandOf,
	entityOf,
	inMemoryProvider,
	outputOf,
	propertyOf,
	RepositoryOf,
	repositoryOf,
	StdUseCases,
	useCaseOf,
} from "../../index";
import { manualClock, testApplicationOf } from "../../testing/index";
import type { AuditChange } from "./types/audit.interface";

const ctx = StdUseCases.context;
const actions = [
	"findById",
	"findPage",
	"findMany",
	"create",
	"update",
	"delete",
	"patch",
	"patchMany",
	"increment",
] as const;

// biome-ignore lint/suspicious/noExplicitAny: applications built two ways, and hooks
type Any = any;

class Token extends propertyOf({
	name: "token",
	schema: Type.String(),
	default: "token",
	sensitive: true,
}) {}
class Note extends entityOf(
	blueprintOf((c) => ({
		title: c.string,
		votes: c.integer,
		pin: c.optionalOf(c.string),
		box: c.optionalOf(blueprintOf((i) => ({ at: i.string, pin: Token }))),
	})),
	{
		name: "Note",
		sensitive: ["pin"],
		change: ["title", "votes", "pin", "box"],
	},
) {}
const PASSWORD = "S3nha!forte";
const admins = { scopes: ["audit:read"] } as const;

/** An application of notes, whose log an operation reads. */
function notes(
	settings: {
		readonly transaction?: boolean;
		readonly clock?: ReturnType<typeof manualClock>;
		readonly retention?: { readonly days: number };
		readonly provider?: ReturnType<typeof inMemoryProvider>;
	} = {},
) {
	const provider = settings.provider ?? inMemoryProvider();
	const Notes = repositoryOf({ entity: Note, actions, audit: true });
	const AuditEntries = auditEntriesOf();
	class ResetPin extends useCaseOf({
		name: "ResetPin",
		blueprint: blueprintOf((c) => ({ id: c.string, pin: c.string })),
		response: blueprintOf(() => ({})),
		dependencies: { Notes },
		access: { scopes: ["notes:write"] },
		route: { method: "post", path: "/notes/{id}/pin" },
	}) {
		override async execute() {
			const { id, pin } = this.input;
			await this.dependencies.Notes.patch(id, {
				pin,
				box: { at: "shelf", pin: `${pin}-box` },
			});
			return {};
		}
	}
	const Desk = commandOf({
		name: "Desk",
		transaction: settings.transaction ?? true,
		useCases: {
			add: ctx.create(Notes, {
				access: { scopes: [] },
				route: { method: "post", path: "/notes" },
			}),
			edit: ctx.update(Notes, {
				access: { scopes: ["notes:write"] },
				route: { method: "patch", path: "/notes/{id}" },
			}),
			resetPin: ResetPin,
			remove: ctx.delete(Notes, {
				access: { public: true },
				route: { method: "delete", path: "/notes/{id}" },
			}),
			history: ctx.auditOf(AuditEntries, {
				entity: Note,
				access: admins,
				route: { method: "get", path: "/notes/{id}/history" },
			}),
			log: ctx.auditLog(AuditEntries, {
				access: admins,
				route: { method: "get", path: "/log" },
			}),
		},
	});
	const Api = outputOf({ name: "Api", commands: [Desk] });
	const app = applicationOf({
		name: "notes",
		provider,
		entities: { Note, AuditEntry },
		repositories: { Notes, AuditEntries },
		commands: { Desk },
		useCases: Object.fromEntries(
			Object.values(Desk.useCases).map((UseCase) => [
				UseCase.useCaseName,
				UseCase,
			]),
		) as Record<never, never>,
		outputs: { Api },
		audit: {
			repository: AuditEntries,
			...(settings.retention === undefined
				? {}
				: { retention: settings.retention }),
		},
		...(settings.clock === undefined
			? {}
			: { runtime: { clock: settings.clock } }),
	});
	const entries = async () =>
		(
			await app.repositories.AuditEntries.findMany({
				orderBy: [{ key: "createdAt", direction: "asc" }],
			})
		).map((entry) => entry.toJSON());
	return { app, entries, provider };
}

type Principal = NonNullable<Awaited<ReturnType<Authenticator>>>;
const ana: Principal = {
	subject: "ana",
	scopes: ["notes:write", "audit:read"],
	claims: { email: "ana@example.com", token: "bearer-value" },
	emailVerified: true,
} as never;

/** Calls an operation of `app` over HTTP, as `principal`. */
async function call(
	app: ReturnType<typeof notes>["app"],
	id: string,
	given: {
		readonly params?: Record<string, string>;
		readonly query?: Record<string, string>;
		readonly body?: unknown;
	},
	principal: Principal | null = ana,
) {
	const { operations } = app.outputs.Api;
	const { routes } = compileRoutes(
		operations,
		{},
		{ output: { name: "Api", statuses: {} } },
		{ source: "test", authenticator: () => principal },
	);
	const request: HttpRequest = {
		param: (name) => given.params?.[name],
		query: () => given.query ?? {},
		header: (name) =>
			name === "content-type"
				? "application/json"
				: name === "authorization"
					? "Bearer bearer-value"
					: undefined,
		text: () => JSON.stringify(given.body ?? {}),
		variable: () => undefined,
	};
	const answer = await routes
		.find(({ operation }) => operation.id === id)
		?.handle(request);
	return {
		status: answer?.status,
		// biome-ignore lint/suspicious/noExplicitAny: the JSON of any answer
		json: JSON.parse((answer?.body as string | null) ?? "null") as any,
	};
}

describe("who and what an entry tells", () => {
	test("a change through HTTP records the principal and the keys, and nothing sensitive (#367)", async () => {
		const { app, entries } = notes();
		const made = await call(app, "Desk.add", {
			body: {
				title: "one",
				votes: 1,
				pin: "1234-pin",
				box: { at: "shelf", pin: PASSWORD },
			},
		});
		expect(made).toMatchObject({ status: 200 });
		const { id } = made.json.item;
		for (const [operation, body] of [
			["Desk.edit", { title: "two" }],
			["Desk.resetPin", { pin: "5678-pin" }],
		] as const) {
			const answer = await call(app, operation, { params: { id }, body });
			expect(answer).toMatchObject({ status: 200 });
		}
		const [created, edited, reset, ...rest] = await entries();
		expect(rest).toEqual([]);
		expect(created).toMatchObject({
			action: "create",
			operation: "Desk.add",
			principal: "ana",
		});
		const told = {
			entity: "Note",
			entityId: id,
			action: "update",
			actor: "caller",
			principal: "ana",
			scopes: ["notes:write", "audit:read"],
			tenant: "",
			previous: "held",
		};
		expect(edited).toMatchObject({
			...told,
			operation: "Desk.edit",
			useCase: "UpdateNote",
			changes: [{ key: "title", before: "one", after: "two" }],
		});
		expect(reset).toMatchObject({
			...told,
			operation: "Desk.resetPin",
			useCase: "ResetPin",
			changes: [
				{ key: "pin", hidden: ["pin"] },
				{ key: "box", hidden: ["box.pin"] },
			],
		});
		const text = JSON.stringify(await entries());
		for (const secret of [
			"-pin",
			PASSWORD,
			"ana@example.com",
			"bearer-value",
		]) {
			expect(text).not.toContain(secret);
		}
	});

	test("a request without a principal is anonymous, and a call in the process is the system (#367)", async () => {
		const { app, entries } = notes();
		const note = await app.repositories.Notes.create({ title: "a", votes: 1 });
		await call(app, "Desk.remove", { params: { id: note.id } }, null);
		await app.commands.Desk.run("add", { title: "b", votes: 1 });
		expect(
			(await entries()).map(({ actor, operation, principal }) => [
				actor,
				operation,
				principal,
			]),
		).toEqual([
			["system", undefined, undefined],
			["anonymous", "Desk.remove", undefined],
			["system", "Desk.add", undefined],
		]);
	});

	test("a script gives the name its entries say (#367)", async () => {
		const { app, entries } = notes();
		const Notes = auditedAs(app.repositories.Notes, "import of 2027");
		const note = await Notes.create({ title: "a", votes: 1 });
		await Notes.patch(note.id, { title: "b" });
		await app.repositories.Notes.patch(note.id, { title: "c" });
		expect(
			(await entries()).map(({ actor, name, action }) => [actor, name, action]),
		).toEqual([
			["system", "import of 2027", "create"],
			["system", "import of 2027", "update"],
			["system", undefined, "update"],
		]);
		expect(() => auditedAs(app.repositories.Notes, " ")).toThrow("name");
		expect(() => auditedAs(app.repositories.AuditEntries, "x")).toThrow(
			"audit: true",
		);
	});

	test("the value of a row brought up to a new shape is not a change (#367)", async () => {
		const { app, entries } = notes();
		await app.repositories.Notes.create({ title: "a", votes: 1 });
		const before = await entries();
		await app.migrate({ mode: "apply" });
		expect(await entries()).toEqual(before);
	});
});

describe("the doors of an application", () => {
	const Nothing = blueprintOf(() => ({}));

	test("steps, a hand-written use case, an override and a job leave entries (#367)", async () => {
		const Notes = repositoryOf({ entity: Note, actions, audit: true });
		const AuditEntries = auditEntriesOf();
		const Deliveries = deliveriesOf();
		class Stepped extends useCaseOf({
			name: "Stepped",
			blueprint: blueprintOf((c) => ({ id: c.string })),
			response: Nothing,
			dependencies: { notes: Notes },
			steps: [
				{ patch: "notes", id: "$input.id", set: { title: "stepped" } },
				{ return: {} },
			],
		}) {}
		class Vote extends useCaseOf({
			name: "Vote",
			blueprint: blueprintOf((c) => ({ id: c.string })),
			response: Nothing,
			dependencies: { notes: Notes },
		}) {
			override async execute() {
				await this.dependencies.notes.increment(this.input.id, { votes: 1 });
				return {};
			}
		}
		const app = applicationOf({
			name: "doors",
			provider: inMemoryProvider(),
			entities: { Note, AuditEntry, Delivery },
			repositories: { Notes, AuditEntries, Deliveries },
			useCases: { Stepped, Vote },
			delivery: { repository: Deliveries },
			jobs: { vote: { run: Vote } },
			audit: { repository: AuditEntries },
		});
		const { id } = await app.repositories.Notes.create({
			title: "a",
			votes: 1,
		});
		await app.run(Stepped, { id });
		await app.run(Vote, { id });
		await app.jobs.vote.enqueue({ id });
		await app.deliveries.drain();
		const Bound = app.useCase(Vote);
		await (new Bound({ id }) as { execute(given: object): unknown }).execute({
			notes: {
				async increment(this: object, id: string) {
					await app.repositories.Notes.patch(id, { title: "over" });
				},
			},
		});
		const told = (await app.repositories.AuditEntries.findMany({})).map(
			({ useCase, changes }) => [
				useCase,
				(changes as unknown as AuditChange[]).map(({ key }) => key).join(),
			],
		);
		expect(told.sort()).toEqual(
			[
				[undefined, "title,votes"],
				["Stepped", "title"],
				["Vote", "votes"],
				["Vote", "votes"],
				[undefined, "title"],
			].sort() as never,
		);
	});

	test("a call cannot put a repository that leaves no entries in its place (#367)", async () => {
		const { app, provider } = notes();
		const { id } = await app.repositories.Notes.create({
			title: "a",
			votes: 1,
		});
		const Plain = repositoryOf({ entity: Note, actions, provider });
		await expect(
			app.commands.Desk.run("edit", { id, title: "b" }, {
				replace: { edit: { repository: Plain } },
			} as never),
		).rejects.toMatchObject({ name: "InvalidUseCaseDependencies" });
		expect(() => app.with({ repositories: { Notes: Plain } } as never)).toThrow(
			"audit: true",
		);
		expect((await app.repositories.Notes.findById(id))?.title).toBe("a");
	});

	test("a formula leaves entries, as any operation does (#367)", async () => {
		class Post extends entityOf(
			blueprintOf((c) => ({ title: c.string })),
			{ name: "Post", change: ["title"], formulas: (c) => [c.publishable] },
		) {}
		const Posts = repositoryOf({
			entity: Post,
			actions: ["findById", "create", "update"],
			audit: true,
		});
		const AuditEntries = auditEntriesOf();
		const Publish = ctx.publish(Posts, { name: "Publish" });
		const app = applicationOf({
			name: "formulas",
			provider: inMemoryProvider(),
			entities: { Post, AuditEntry },
			repositories: { Posts, AuditEntries },
			useCases: { Publish },
			audit: { repository: AuditEntries },
		});
		const { id } = await app.repositories.Posts.create({
			title: "a",
		} as never);
		await app.run(Publish, { id } as never);
		const [, told] = await app.repositories.AuditEntries.findMany({
			orderBy: [{ key: "createdAt", direction: "asc" }],
		});
		expect(told?.action).toBe("update");
		expect(JSON.stringify(told?.changes)).toContain("publishedAt");
	});

	test("a method written by hand over this.provider leaves its entry too (#367)", async () => {
		class OwnNotes extends RepositoryOf(
			repositoryOf({ entity: Note, actions, audit: true }),
		) {
			async wipe(id: string) {
				await this.provider.remove(this.context, id);
			}
		}
		const AuditEntries = auditEntriesOf();
		const app = applicationOf({
			name: "own",
			provider: inMemoryProvider(),
			entities: { Note, AuditEntry },
			repositories: { Notes: new OwnNotes(), AuditEntries },
			audit: { repository: AuditEntries },
		});
		const { id } = await app.repositories.Notes.create({
			title: "a",
			votes: 1,
		});
		await app.repositories.Notes.wipe(id);
		expect(
			(await app.repositories.AuditEntries.findMany({}))
				.map(({ action }) => action)
				.sort(),
		).toEqual(["create", "delete"]);
	});
});

describe("the log is only added to", () => {
	test("its repository has no method that writes, in types and at run time (#367)", async () => {
		const { app } = notes();
		const log = app.repositories.AuditEntries;
		for (const method of [
			"create",
			"update",
			"delete",
			"restore",
			"increment",
			"patch",
			"patchMany",
			"incrementMany",
			"deleteMany",
		]) {
			expect(method in log).toBe(false);
			expect(() =>
				repositoryOf({ entity: AuditEntry, actions: [method] as never }),
			).toThrow("only added to");
		}
		// @ts-expect-error the log has no update
		expect(log.update).toBeUndefined();
		// @ts-expect-error the log has no delete
		expect(log.delete).toBeUndefined();
	});

	test("nor does a class that extends it reach a write of the provider (#367)", async () => {
		class Log extends RepositoryOf(
			repositoryOf({ entity: AuditEntry, actions: ["findMany"] }),
		) {
			wipe(id: string) {
				return this.provider.remove(this.context, id);
			}
			replace() {
				return this.provider.transaction?.(async () => undefined);
			}
		}
		const app = applicationOf({
			name: "own",
			provider: inMemoryProvider(),
			entities: { AuditEntry },
			repositories: { Log: new Log() },
		});
		await expect(app.repositories.Log.wipe("a")).rejects.toBeInstanceOf(
			AuditLogAppendOnly,
		);
		await expect(app.repositories.Log.replace()).rejects.toBeInstanceOf(
			AuditLogAppendOnly,
		);
	});

	test("a retention hides an entry once it has passed, and nothing else does (#367)", async () => {
		const clock = manualClock("2027-01-01T00:00:00Z");
		const kept = notes({ clock });
		const brief = notes({ clock, retention: { days: 30 } });
		for (const { app } of [kept, brief]) {
			await app.repositories.Notes.create({ title: "a", votes: 1 });
		}
		clock.advance(29 * 86_400_000);
		expect(await brief.entries()).toHaveLength(1);
		clock.advance(2 * 86_400_000);
		expect(await brief.entries()).toHaveLength(0);
		expect(await kept.entries()).toHaveLength(1);
	});
});

describe("a write and its entry are one", () => {
	test("an operation that fails leaves neither (#367)", async () => {
		const { app, entries } = notes();
		const { id } = await app.repositories.Notes.create({
			title: "a",
			votes: 1,
		});
		await expect(
			app.commands.Desk.run("edit", { id: "missing", title: "b" } as never),
		).rejects.toThrow();
		await expect(
			app.repositories.Notes.update(new Note({ title: "x", votes: 1 })),
		).rejects.toThrow();
		expect(await entries()).toHaveLength(1);
		expect((await app.repositories.Notes.findById(id))?.title).toBe("a");
	});

	test("a change whose entry cannot be stored is not made, with no transaction of the command (#367)", async () => {
		const provider = inMemoryProvider();
		const { app } = notes({ provider, transaction: false });
		const { id } = await app.repositories.Notes.create({
			title: "a",
			votes: 1,
		});
		const broken = notes({
			provider: failingOn(provider, "AuditEntry"),
			transaction: false,
		});
		await expect(
			broken.app.repositories.Notes.patch(id, { title: "b" }),
		).rejects.toThrow("no room");
		expect((await app.repositories.Notes.findById(id))?.title).toBe("a");
	});

	test("a write of more than 1,000 rows is refused with the bound, and writes none (#367)", async () => {
		const { app, entries } = notes();
		for (let index = 0; index < 1001; index++) {
			await app.repositories.Notes.create({ title: "a", votes: 1 });
		}
		const known = (await entries()).length;
		await expect(
			app.repositories.Notes.patchMany({
				where: { title: "a" },
				set: { title: "b" },
				limit: 5000,
			}),
		).rejects.toMatchObject({
			name: "RepositoryLimitExceeded",
			details: { limit: 1000 },
		});
		expect((await entries()).length).toBe(known);
	});
});

/** `provider`, that fails to insert a row of `entity`, inside a transaction too. */
function failingOn(
	provider: ReturnType<typeof inMemoryProvider>,
	entity: string,
): ReturnType<typeof inMemoryProvider> {
	const wrap = (inner: object): object =>
		new Proxy(inner, {
			get(target, key) {
				const value = Reflect.get(target, key);
				if (key === "insert") {
					return (context: { name: string }, data: unknown) => {
						if (context.name.includes(entity)) throw new Error("no room");
						return value.call(target, context, data);
					};
				}
				if (key === "transaction") {
					return (run: (child: object) => unknown) =>
						value.call(target, (child: object) => run(wrap(child)));
				}
				return typeof value === "function" ? value.bind(target) : value;
			},
		});
	return wrap(provider) as never;
}

describe("reading the log", () => {
	test("entries of one millisecond come the later first, page by page too (#367)", async () => {
		const { app } = notes({ clock: manualClock("2027-01-01T00:00:00Z") });
		const { json } = await call(app, "Desk.add", {
			body: { title: "a", votes: 1 },
		});
		const id = json.item.id as string;
		for (const title of ["b", "c"]) {
			await call(app, "Desk.edit", { params: { id }, body: { title } });
		}
		const titles: unknown[] = [];
		let after: string | undefined;
		do {
			const { json: page } = await call(app, "Desk.history", {
				params: { id },
				query: { limit: "1", ...(after ? { after } : {}) },
			});
			for (const { changes } of page.items) {
				titles.push(
					changes.find(({ key }: { key: string }) => key === "title")?.after,
				);
			}
			after = page.next;
		} while (after);
		expect(titles).toEqual(["c", "b", "a"]);
	});

	test("auditOf gives the history of one entity in pages, and auditLog what its filters say (#367)", async () => {
		const clock = manualClock("2027-01-01T00:00:00Z");
		const { app } = notes({ clock });
		const ids: string[] = [];
		for (const title of ["a", "b"]) {
			const { json } = await call(app, "Desk.add", {
				body: { title, votes: 1 },
			});
			ids.push(json.item.id);
			clock.advance(1000);
		}
		for (const title of ["c", "d"]) {
			await call(
				app,
				"Desk.edit",
				{ params: { id: ids[0] as string }, body: { title } },
				{ subject: "bia", scopes: ["notes:write"] },
			);
			clock.advance(1000);
		}
		const history = (query: Record<string, string>) =>
			call(app, "Desk.history", {
				params: { id: ids[0] as string },
				query,
			});
		const first = await history({ limit: "2" });
		expect(first.json.items).toHaveLength(2);
		expect(first.json.items[0].changes).toEqual([
			{ key: "title", before: "c", after: "d" },
		]);
		const second = await history({ limit: "2", after: first.json.next });
		expect(
			second.json.items.map(({ action }: { action: string }) => action),
		).toEqual(["create"]);
		expect(second.json.next).toBeUndefined();

		const count = async (query: Record<string, string>) =>
			(await call(app, "Desk.log", { query })).json.items.length;
		expect(await count({})).toBe(4);
		expect(await count({ principal: "bia" })).toBe(2);
		expect(await count({ operation: "Desk.add" })).toBe(2);
		expect(await count({ action: "update", principal: "ana" })).toBe(0);
		expect(await count({ entity: "Other" })).toBe(0);
		expect(await count({ "createdAt.gte": "2027-01-01T00:00:02.000Z" })).toBe(
			2,
		);
	});

	test("without the scope of its access nobody reads it (#367)", async () => {
		const { app } = notes();
		for (const operation of ["Desk.log", "Desk.history"]) {
			const given = { params: { id: "a" } };
			const bia = { subject: "bia", scopes: ["notes:write"] };
			expect((await call(app, operation, given, bia)).status).toBe(403);
			expect((await call(app, operation, given, null)).status).toBe(401);
		}
	});

	test("both need an access that is not public, and the repository of the log (#367)", () => {
		const Log = auditEntriesOf();
		const Notes = repositoryOf({ entity: Note, actions: ["findCursor"] });
		expect(() => ctx.auditLog(Log, {} as never)).toThrow("access");
		expect(() => ctx.auditLog(Log, { access: { public: true } })).toThrow(
			"public",
		);
		expect(() => ctx.auditLog(Notes, { access: admins })).toThrow(
			"auditEntriesOf",
		);
		expect(() => ctx.auditOf(Log, { access: admins } as never)).toThrow(
			"entity",
		);
	});
});

describe("many writes in one transaction", () => {
	class Crate extends entityOf(
		blueprintOf((c) => ({ label: c.string, seen: c.integer })),
		{ name: "Crate", change: ["label", "seen"] },
	) {}
	class Item extends entityOf(
		blueprintOf((c) => ({ label: c.string, crateId: c.id })),
		{ name: "Item", change: ["label"] },
	) {}
	const Crates = repositoryOf({
		entity: Crate,
		actions: ["create", "findById", "update", "patch", "delete"],
		audit: true,
	});
	const Items = repositoryOf({
		entity: Item,
		actions: ["create", "delete", "findMany", "findById"],
		parents: { crateId: { repository: Crates, onDelete: "cascade" } },
		audit: true,
	});
	const AuditEntries = auditEntriesOf();
	const build = (execute: (repositories: Any) => Promise<unknown>) => {
		class Work extends useCaseOf({
			name: "Work",
			blueprint: blueprintOf(() => ({})),
			response: blueprintOf(() => ({})),
			dependencies: { Crates, Items },
		}) {
			override async execute() {
				await execute(this.dependencies);
				return {};
			}
		}
		const Hooked = ctx.create(Crates, {
			name: "Hooked",
			dependencies: { crates: Crates },
			after: async ({ entity, dependencies }: Any) => {
				await Promise.all([
					dependencies.crates.patch(entity.id, { seen: 1 }),
					dependencies.crates.patch(entity.id, { label: "hooked" }),
				]);
			},
		} as never);
		const Yard = commandOf({
			name: "Yard",
			transaction: true,
			useCases: { work: Work, hooked: Hooked as Any },
		});
		return applicationOf({
			name: "yard",
			provider: inMemoryProvider(),
			entities: { Crate, Item, AuditEntry },
			repositories: { Crates, Items, AuditEntries },
			useCases: { Work, Hooked } as Record<never, never>,
			commands: { Yard },
			audit: { repository: AuditEntries },
		});
	};
	const told = async (app: Any) =>
		(await app.repositories.AuditEntries.findMany({}))
			.map(({ entity, action }: AuditEntry) => `${entity} ${action}`)
			.sort();

	test("a cascade, and writes beside it, do not wait for themselves (#367)", async () => {
		const app = build(async ({ Crates: crates, Items: items }) => {
			const [one, two] = await Promise.all([
				crates.create({ label: "one", seen: 0 }),
				crates.create({ label: "two", seen: 0 }),
			]);
			await Promise.all([
				items.create({ label: "a", crateId: one.id }),
				items.create({ label: "b", crateId: one.id }),
			]);
			await Promise.all([
				crates.delete(one),
				crates.patch(two.id, { label: "2" }),
			]);
		});
		await app.commands.Yard.run("work", {});
		expect(await told(app)).toEqual([
			"Crate create",
			"Crate create",
			"Crate delete",
			"Crate update",
			"Item create",
			"Item create",
			"Item delete",
			"Item delete",
		]);
	}, 5000);

	test("nor do the writes of a hook (#367)", async () => {
		const app = build(async () => undefined);
		await (app.commands.Yard as Any).run(
			"hooked" as never,
			{
				label: "one",
				seen: 0,
			} as never,
		);
		expect(await told(app)).toEqual([
			"Crate create",
			"Crate update",
			"Crate update",
		]);
	}, 5000);

	test("nor a transaction opened by hand, whose writes are told in turn (#367)", async () => {
		class Own extends RepositoryOf(
			repositoryOf({
				entity: Crate,
				actions: ["create", "findById", "patch"],
				audit: true,
			}),
		) {
			async twice(id: string) {
				const { provider, context } = this as Any;
				await provider.transaction((child: Any) =>
					Promise.all([
						child.patch(context, id, { label: "a" }),
						child.transaction((inner: Any) =>
							inner.patch(context, id, { label: "b" }),
						),
					]),
				);
			}
		}
		const own = new Own();
		const app = applicationOf({
			name: "own-yard",
			provider: inMemoryProvider(),
			entities: { Crate, AuditEntry },
			repositories: { Own: own, AuditEntries },
			audit: { repository: AuditEntries },
		} as never) as Any;
		const { id } = await app.repositories.Own.create({ label: "one", seen: 0 });
		await app.repositories.Own.twice(id);
		expect(await told(app)).toEqual([
			"Crate create",
			"Crate update",
			"Crate update",
		]);
		const updates = (await app.repositories.AuditEntries.findMany({})).filter(
			({ action }: AuditEntry) => action === "update",
		);
		// Neither knows that the other did not write between its read and its write.
		expect(updates.map(({ previous }: AuditEntry) => previous)).toEqual([
			"read",
			"read",
		]);
	}, 5000);
});

test("a key made sensitive since is not told by the entries kept before (#367)", async () => {
	const provider = inMemoryProvider();
	const build = (sensitive: boolean) => {
		class Person extends entityOf(
			blueprintOf((c) => ({
				name: c.string,
				document: c.string,
				home: blueprintOf((h) => ({
					city: h.string,
					street: sensitive ? Token : h.string,
				})),
			})),
			{ name: "Person", ...(sensitive ? { sensitive: ["document"] } : {}) },
		) {}
		const People = repositoryOf({
			entity: Person,
			actions: ["create"],
			audit: true,
		});
		const AuditEntries = auditEntriesOf();
		const Of = ctx.auditOf(AuditEntries, {
			name: "Of",
			entity: Person,
			access: admins,
		});
		const Log = ctx.auditLog(AuditEntries, { name: "Log", access: admins });
		return applicationOf({
			name: "people",
			provider,
			entities: { Person, AuditEntry },
			repositories: { People, AuditEntries },
			useCases: { Of, Log },
			audit: { repository: AuditEntries },
		} as never) as Any;
	};
	const { id } = await build(false).repositories.People.create({
		name: "Ana",
		document: "111.222",
		home: { city: "Recife", street: "Rua 111.222" },
	});
	const app = build(true);
	for (const page of [
		await app.useCases.Of.run({ id }),
		await app.useCases.Log.run({}),
	]) {
		expect(page.items[0].changes).toEqual([
			{ key: "name", after: "Ana" },
			{ key: "document", hidden: ["document"] },
			{ key: "home", after: { city: "Recife" }, hidden: ["home.street"] },
		]);
	}
	const [entry] = await app.repositories.AuditEntries.findMany({});
	expect(JSON.stringify(entry)).not.toContain("111.222");
});

test("any standard use case over the log needs an access that is not public (#367)", () => {
	const Log = repositoryOf({
		entity: AuditEntry,
		actions: ["findById", "findPage"],
	});
	for (const make of [ctx.get, ctx.list] as unknown as ((
		repository: unknown,
		options?: object,
	) => unknown)[]) {
		expect(() => make(Log)).toThrow("needs access");
		expect(() => make(Log, { access: { public: true } })).toThrow(
			"needs access",
		);
		expect(() => make(Log, { access: admins })).not.toThrow();
	}
});

describe("tenants", () => {
	class Bill extends entityOf(
		blueprintOf((c) => ({ account: c.string, total: c.integer })),
		{ name: "Bill", change: ["total"] },
	) {}
	const scope = { key: "account", context: "account" } as const;
	const Who = blueprintOf((c) => ({ account: c.string }));
	const build = (Log = auditEntriesOf({ tenant: "account" })) => {
		const Bills = repositoryOf({
			entity: Bill,
			actions: ["create", "findById", "patch"],
			scope,
			audit: true,
		});
		const AllEntries = auditEntriesOf();
		class Bump extends useCaseOf({
			name: "Bump",
			blueprint: blueprintOf((c) => ({ total: c.integer })),
			response: blueprintOf((c) => ({ id: c.string })),
			context: Who,
			dependencies: { Bills },
		}) {
			override async execute() {
				const { Bills } = this.dependencies;
				const { id } = await Bills.create({ total: 0 } as never);
				await Bills.patch(id, { total: this.input.total });
				return { id };
			}
		}
		const History = ctx.auditOf(Log as never, {
			name: "History",
			entity: Bill,
			access: admins,
		});
		const Everything = ctx.auditLog(Log as never, {
			name: "Everything",
			access: admins,
		});
		return applicationOf({
			name: "bills",
			provider: inMemoryProvider(),
			entities: { Bill, AuditEntry },
			repositories: { Bills, Log, AllEntries },
			useCases: { Bump, History, Everything },
			audit: { repository: Log },
		});
	};

	test("a caller of one tenant never reads the entries of another, by the log or by an id (#367)", async () => {
		const app = build();
		const { Bump, History, Everything } = app.useCases;
		const a = { context: { account: "a" } };
		const b = { context: { account: "b" } };
		const { id } = await Bump.run({ total: 5 }, a);
		await Bump.run({ total: 7 }, b);
		const log = (options: object) =>
			Everything.run({}, options as never) as unknown as Promise<{
				items: AuditEntry[];
			}>;
		for (const [options, tenant] of [
			[a, "a"],
			[b, "b"],
		] as const) {
			const { items } = await log(options);
			expect(items.map((entry) => entry.tenant)).toEqual([tenant, tenant]);
		}
		const history = (options: object) =>
			History.run({ id } as never, options as never) as unknown as Promise<{
				items: AuditEntry[];
			}>;
		expect((await history(a)).items).toHaveLength(2);
		expect((await history(b)).items).toHaveLength(0);
		await expect(log({})).rejects.toThrow();
		expect(await app.repositories.AllEntries.count()).toBe(4);
	});

	test("a tenant that is a number is refused, as the log could not be read with it (#367)", () => {
		class Lot extends entityOf(
			blueprintOf((c) => ({ shop: c.integer })),
			{ name: "Lot" },
		) {}
		const Log = auditEntriesOf({ tenant: "shop" });
		const Lots = repositoryOf({
			entity: Lot,
			actions: ["create"],
			scope: { key: "shop", context: "shop" },
			audit: true,
		});
		expect(() =>
			applicationOf({
				name: "lots",
				provider: inMemoryProvider(),
				entities: { Lot, AuditEntry },
				repositories: { Lots, Log },
				audit: { repository: Log },
			}),
		).toThrow('"shop" is a number');
	});

	test("a scoped repository needs a log kept apart by the same key (#367)", () => {
		expect(() => build(auditEntriesOf() as never)).toThrow(
			'auditEntriesOf({ tenant: "account" })',
		);
		expect(() => build(auditEntriesOf({ tenant: "other" }) as never)).toThrow(
			"does not keep tenants apart",
		);
	});
});

describe("declaring it", () => {
	const Notes = () => repositoryOf({ entity: Note, actions, audit: true });
	const Log = auditEntriesOf();
	const declare = (settings: object) => () =>
		applicationOf({
			name: "declared",
			provider: inMemoryProvider(),
			entities: { Note, AuditEntry },
			...settings,
		} as never);

	test("an audited repository needs a log, before and after it is bound (#367)", async () => {
		expect(declare({ repositories: { Notes: Notes() } })).toThrow(
			"audit: { repository }",
		);
		const alone = repositoryOf({
			entity: Note,
			actions,
			audit: true,
			provider: inMemoryProvider(),
		});
		await expect(alone.create({ title: "a", votes: 1 })).rejects.toBeInstanceOf(
			AuditLogRequired,
		);
		expect(await alone.findMany({})).toEqual([]);
	});

	test("the log has to be registered, on the same provider, and to be a log (#367)", () => {
		const audit = { repository: Log };
		expect(declare({ repositories: { Notes: Notes() }, audit })).toThrow(
			"not registered",
		);
		const Elsewhere = auditEntriesOf({ provider: inMemoryProvider() });
		expect(
			declare({
				repositories: { Notes: Notes(), Elsewhere },
				audit: { repository: Elsewhere },
			}),
		).toThrow("not on the provider");
		const Plain = repositoryOf({ entity: Note, actions });
		expect(
			declare({ repositories: { Plain }, audit: { repository: Plain } }),
		).toThrow("not AuditEntry");
		expect(
			declare({ repositories: { Notes: Notes(), Plain, Log }, audit }),
		).toThrow("writes the same entity without it");
		expect(
			declare({
				repositories: { Log },
				audit: { ...audit, retention: { minutes: 1 } },
			}),
		).toThrow("retention");
		expect(() =>
			repositoryOf({ entity: Note, actions, audit: "yes" as never }),
		).toThrow("boolean");
	});

	test("describe tells it, an extension inherits it, and a test application keeps its own (#367)", async () => {
		const { app, entries } = notes({ retention: { days: 90 } });
		const described = app.describe();
		expect(described.audit).toEqual({
			from: "notes",
			repository: "AuditEntries",
			retention: { days: 90 },
		});
		expect(described.repositories.Notes?.audit).toBe(true);
		expect(described.repositories.AuditEntries).not.toHaveProperty("audit");
		const wider = applicationOf({ name: "wider", extends: [app] } as never);
		expect(wider.describe().audit?.from).toBe("notes");
		await using tested = await testApplicationOf(app);
		await tested.repositories.Notes.create({ title: "a", votes: 1 });
		expect(await tested.repositories.AuditEntries.count()).toBe(1);
		expect(await entries()).toEqual([]);
		expect(() =>
			app.with({ repositories: { AuditEntries: {} } } as never),
		).toThrow("cannot replace");
	});

	test("nothing changes for who does not opt in: no other read, no other provider (#367)", async () => {
		const provider = inMemoryProvider();
		const calls: string[] = [];
		const watched = new Proxy(provider, {
			get(target, key) {
				const value = Reflect.get(target, key);
				if (typeof value !== "function") return value;
				return (...args: unknown[]) => {
					calls.push(String(key));
					return value.apply(target, args);
				};
			},
		});
		class Plain extends RepositoryOf(repositoryOf({ entity: Note, actions })) {
			seen() {
				return this.provider;
			}
		}
		const AuditEntries = auditEntriesOf();
		const app = applicationOf({
			name: "plain",
			provider: watched,
			entities: { Note, AuditEntry },
			repositories: { Notes: new Plain(), AuditEntries },
			audit: { repository: AuditEntries },
		});
		expect(app.repositories.Notes.seen()).toBe(watched);
		const note = await app.repositories.Notes.create({ title: "a", votes: 1 });
		note.change.title("b");
		await app.repositories.Notes.update(note);
		expect(calls).toEqual(["insert", "update"]);
		expect(app.describe().repositories.Notes).not.toHaveProperty("audit");
	});
});
