import { describe, expect, it } from "bun:test";
import { statusOf } from "../../adapters";
import {
	applicationOf,
	blueprintOf,
	commandOf,
	entityOf,
	type IdValue,
	InvalidApplicationDeclaration,
	InvalidRepositoryDeclaration,
	InvalidRepositoryIncrement,
	InvalidSchemaMigration,
	InvalidUseCaseDeclaration,
	InvalidUseCaseDependencies,
	inMemoryProvider,
	optionalOf,
	RepositoryDeleteRestricted,
	RepositoryEntityNotFound,
	RepositoryOf,
	RepositoryScopeRequired,
	RepositoryUniqueViolation,
	repositoryOf,
	TenantMismatch,
	useCaseOf,
	wrapProvider,
} from "../../index";
import type { IRepositoryProvider } from "./types/repository.interface";

const scope = { key: "projectId", context: "projectId" } as const;

const ALL = [
	"findById",
	"findBySlug",
	"findManyByKind",
	"findManyByProjectId",
	"findMany",
	"exists",
	"findPage",
	"findCursor",
	"forEachPage",
	"explain",
	"count",
	"create",
	"update",
	"delete",
	"restore",
	"increment",
] as const;

class Entry extends entityOf(
	blueprintOf((ctx) => ({
		projectId: ctx.string,
		slug: ctx.string,
		kind: ctx.string,
		views: ctx.integer,
	})),
	{
		name: "Entry",
		unique: ["slug"],
		change: ["slug", "kind", "projectId", "views"],
	},
) {}

const Tenant = blueprintOf((ctx) => ({ projectId: ctx.string }));
const Nothing = blueprintOf(() => ({}));

/** Runs `work` with `repository` in a call of `projectId`. */
async function within<Repository extends object, Value>(
	repository: Repository,
	projectId: string,
	work: (repository: Repository) => Promise<Value>,
	overrides?: object,
): Promise<Value> {
	let value: Value | undefined;
	class Work extends useCaseOf({
		name: "Work",
		blueprint: Nothing,
		response: Nothing,
		context: Tenant,
		dependencies: { repository: repository as never },
	}) {
		override async execute() {
			value = await work(
				(this.dependencies as unknown as { repository: Repository }).repository,
			);
			return {};
		}
	}
	// `execute` gives the overrides as its argument.
	class Given extends Work {
		override async execute(given?: unknown) {
			const { repository } = (given ?? this.dependencies) as {
				repository: Repository;
			};
			value = await work(repository);
			return {};
		}
	}
	await Given.run({}, {
		context: { projectId },
		...(overrides === undefined
			? {}
			: { dependencies: { repository: overrides } }),
	} as never);
	return value as Value;
}

async function failure(promise: Promise<unknown>): Promise<unknown> {
	try {
		await promise;
	} catch (error) {
		return error;
	}
	return undefined;
}

/** The exception of `kind` in the causes of what `promise` throws. */
async function expectFailure(
	promise: Promise<unknown>,
	kind: abstract new (...args: never[]) => unknown,
): Promise<void> {
	let error = await failure(promise);
	const names: string[] = [];
	while (error instanceof Error && !(error instanceof kind)) {
		names.push(`${error.name}: ${error.message}`);
		error = error.cause;
	}
	if (!(error instanceof kind)) {
		throw new Error(`Expected ${kind.name}, got ${names.join(" < ")}`);
	}
}

function entriesOf(provider: IRepositoryProvider = inMemoryProvider()) {
	return repositoryOf({
		entity: Entry,
		actions: ALL,
		deletion: "soft",
		provider,
		scope,
	});
}

async function seeded() {
	const provider = inMemoryProvider();
	const Entries = entriesOf(provider);
	const add = (projectId: string, slug: string) =>
		within(Entries, projectId, (entries) =>
			entries.create({ slug, kind: "post", views: 0 }),
		);
	const a = await add("a", "home");
	const a2 = await add("a", "about");
	const b = await add("b", "other");
	return { provider, Entries, a, a2, b };
}

describe("scoped repositories: reads", () => {
	it("never give another tenant's rows (#352)", async () => {
		const { Entries, a, a2, b } = await seeded();
		await within(Entries, "a", async (entries) => {
			const own = [a.id, a2.id].sort();
			const ids = (list: readonly { readonly id: IdValue }[]) =>
				list.map((item) => item.id).sort();
			expect(await entries.findById(b.id)).toBeUndefined();
			expect((await entries.findById(a.id))?.id).toBe(a.id);
			expect(await entries.findBySlug("other")).toBeUndefined();
			expect(ids(await entries.findMany())).toEqual(own as never);
			expect(ids(await entries.findManyByKind("post"))).toEqual(own as never);
			expect(await entries.count()).toBe(2);
			expect(await entries.count({ where: { kind: "post" } })).toBe(2);
			expect(await entries.exists({ where: { slug: "other" } })).toBe(false);
			expect(await entries.exists({ where: { id: b.id } })).toBe(false);
			const page = await entries.findPage({ limit: 1 });
			expect([page.items.length, page.total]).toEqual([1, 2]);
			const cursor = await entries.findCursor({ limit: 1 });
			const next = await entries.findCursor({ after: cursor.next as string });
			expect(ids([...cursor.items, ...next.items])).toEqual(own as never);
			const walked: { readonly id: IdValue }[] = [];
			await entries.forEachPage({ limit: 1 }, (items) => walked.push(...items));
			expect(ids(walked)).toEqual(own as never);
		});
	});

	it("a condition on the key of the scope only narrows (#352)", async () => {
		const { Entries } = await seeded();
		await within(Entries, "a", async (entries) => {
			const where = { projectId: "b" };
			expect(await entries.findMany({ where })).toEqual([]);
			expect(await entries.count({ where })).toBe(0);
			expect(await entries.exists({ where })).toBe(false);
			expect((await entries.findPage({ where })).total).toBe(0);
			expect((await entries.findCursor({ where })).items).toEqual([]);
			expect(await entries.findManyByProjectId("b")).toEqual([]);
			expect((await entries.findManyByProjectId("a")).length).toBe(2);
			expect(
				await entries.count({ where: { projectId: { in: ["a", "b"] } } }),
			).toBe(2);
			expect(await entries.count({ where: { projectId: { in: ["b"] } } })).toBe(
				0,
			);
		});
	});

	it("the planner sees the key of the scope (#352)", async () => {
		const Entries = repositoryOf({
			entity: Entry,
			actions: ["findMany", "findManyByKind", "explain", "create"],
			indexes: { byKind: { where: ["projectId", "kind"] } },
			scans: "reject",
			scope,
		});
		expect(await Entries.explain({ where: { kind: "post" } })).toEqual({
			access: "index",
			index: "byKind",
		});
		await within(Entries, "a", (entries) => entries.findManyByKind("post"));
	});

	it("an entity of another tenant held by a relation is missing (#352)", async () => {
		const provider = inMemoryProvider();
		class Note extends entityOf(
			blueprintOf((ctx) => ({ projectId: ctx.string, entry: Entry })),
			{ name: "Note" },
		) {}
		const Entries = entriesOf(provider);
		const Notes = repositoryOf({
			entity: Note,
			actions: ["create", "findMany"],
			relations: [Entries],
			provider,
			scope,
		});
		const foreign = await within(Entries, "b", (entries) =>
			entries.create({ slug: "x", kind: "post", views: 0 }),
		);
		const own = await within(Entries, "a", (entries) =>
			entries.create({ slug: "x", kind: "post", views: 0 }),
		);
		await expectFailure(
			within(Notes, "a", (notes) => notes.create({ entry: foreign })),
			RepositoryEntityNotFound,
		);
		await within(Notes, "a", (notes) => notes.create({ entry: own }));
		const [note] = await within(Notes, "a", (notes) => notes.findMany());
		expect(note?.entry.id).toBe(own.id);
	});
});

describe("scoped repositories: writes", () => {
	it("create fills the key and refuses another value (#352)", async () => {
		const { Entries, a, provider } = await seeded();
		expect(a.projectId).toBe("a");
		const values = { slug: "new", kind: "post", views: 0 };
		await expectFailure(
			within(Entries, "a", (entries) =>
				entries.create({ ...values, projectId: "b" }),
			),
			TenantMismatch,
		);
		await expectFailure(
			within(Entries, "a", (entries) =>
				entries.create(new Entry({ ...values, projectId: "b" })),
			),
			TenantMismatch,
		);
		const given = new Entry({ ...values, projectId: "a" });
		await within(Entries, "a", (entries) => entries.create(given));
		expect(await within(Entries, "b", (entries) => entries.count())).toBe(1);
		expect(provider.capabilities.scopes).toBe(true);
	});

	it("update, delete, restore and increment refuse another tenant's row (#352)", async () => {
		const { Entries, b } = await seeded();
		const writes: ((
			entries: typeof Entries,
			target: typeof b,
		) => Promise<unknown>)[] = [
			(entries, target) => entries.update(target),
			(entries, target) => entries.delete(target),
			(entries, target) => entries.delete(target.id),
			(entries, target) => entries.restore(target),
			(entries, target) => entries.restore(target.id),
			(entries, target) => entries.increment(target, { views: 1 }),
			(entries, target) => entries.increment(target.id, { views: 1 }),
			(entries, target) =>
				entries.increment(
					target.id,
					{ views: 1 },
					{ create: { slug: "s", kind: "k" } },
				),
		];
		for (const write of writes) {
			const error = within(Entries, "a", (entries) => write(entries, b));
			await expectFailure(error, TenantMismatch);
		}
		const stored = await within(Entries, "b", (entries) =>
			entries.findById(b.id),
		);
		expect([stored?.views, stored?.isDeleted]).toEqual([0, false]);
	});

	it("a hard delete refuses a row stored under another tenant (#352)", async () => {
		const provider = inMemoryProvider();
		const Entries = repositoryOf({
			entity: Entry,
			actions: ["create", "delete", "count"],
			provider,
			scope,
		});
		const b = await within(Entries, "b", (entries) =>
			entries.create({ slug: "x", kind: "post", views: 0 }),
		);
		// Says it is of "a", and its id is stored in "b".
		const forged = new Entry({
			id: b.id,
			projectId: "a",
			slug: "y",
			kind: "post",
			views: 0,
		} as never);
		await expectFailure(
			within(Entries, "a", (entries) => entries.delete(forged)),
			TenantMismatch,
		);
		expect(await within(Entries, "b", (entries) => entries.count())).toBe(1);
	});

	it("a refused write is a bug, answered with 500 (#352)", () => {
		const details = { key: "projectId", context: "projectId" };
		const source = "EntryRepository";
		expect(statusOf(new TenantMismatch({ source, details }))).toBe(500);
		expect(statusOf(new RepositoryScopeRequired({ source, details }))).toBe(
			500,
		);
	});

	it("an update never moves a row between tenants (#352)", async () => {
		const { Entries, a } = await seeded();
		a.change.projectId("b");
		for (const tenant of ["a", "b"]) {
			await expectFailure(
				within(Entries, tenant, (entries) => entries.update(a)),
				TenantMismatch,
			);
		}
		expect(
			(await within(Entries, "a", (entries) => entries.findById(a.id)))?.slug,
		).toBe("home");
	});

	it("increment cannot change a numeric key of the scope (#352)", async () => {
		class Counter extends entityOf(
			blueprintOf((ctx) => ({ tenant: ctx.integer, hits: ctx.integer })),
			{ name: "Counter", change: ["tenant", "hits"] },
		) {}
		const Counters = repositoryOf({
			entity: Counter,
			actions: ["create", "increment"],
			scope: { key: "tenant", context: "tenant" },
		});
		class Move extends useCaseOf({
			name: "Move",
			blueprint: Nothing,
			response: Nothing,
			context: blueprintOf((ctx) => ({ tenant: ctx.integer })),
			dependencies: { counters: Counters },
		}) {
			override async execute() {
				const { counters } = this.dependencies;
				const made = await counters.create({ hits: 0 });
				await counters.increment(made, { tenant: 1 });
				return {};
			}
		}
		await expectFailure(
			Move.run({}, { context: { tenant: 1 } }),
			InvalidRepositoryIncrement,
		);
	});

	it("increment creates in the tenant of the call (#352)", async () => {
		const { Entries, a } = await seeded();
		const id = a.id.replace(/.$/, (last) => (last === "0" ? "1" : "0"));
		const made = await within(Entries, "a", (entries) =>
			entries.increment(
				id,
				{ views: 2 },
				{ create: { slug: "inc", kind: "k" } },
			),
		);
		expect([made.projectId, made.views]).toEqual(["a", 2]);
	});

	it("soft delete and restore work inside the tenant (#352)", async () => {
		const { Entries, a } = await seeded();
		await within(Entries, "a", async (entries) => {
			await entries.delete(a.id);
			expect(await entries.count()).toBe(1);
			await entries.restore(a.id);
			expect(await entries.count()).toBe(2);
		});
	});

	it("a unique value is free in another tenant and taken in its own (#352)", async () => {
		const { Entries } = await seeded();
		const values = { slug: "home", kind: "post", views: 0 };
		const b = await within(Entries, "b", (entries) => entries.create(values));
		for (const tenant of ["a", "b"]) {
			await expectFailure(
				within(Entries, tenant, (entries) => entries.create(values)),
				RepositoryUniqueViolation,
			);
		}
		const found = await within(Entries, "b", (entries) =>
			entries.findBySlug("home"),
		);
		expect(found?.id).toBe(b.id);
	});
});

describe("scoped repositories: calls", () => {
	it("fail closed outside a call (#352)", async () => {
		const { Entries, a } = await seeded();
		const calls: (() => Promise<unknown>)[] = [
			() => Entries.findById(a.id),
			() => Entries.findMany(),
			() => Entries.count(),
			() => Entries.findPage(),
			() => Entries.findCursor(),
			() => Entries.exists(),
			() => Entries.create(a),
			() => Entries.update(a),
			() => Entries.delete(a),
			() => Entries.delete(a.id),
			() => Entries.restore(a.id),
			() => Entries.increment(a.id, { views: 1 }),
		];
		for (const call of calls) {
			await expectFailure(call(), RepositoryScopeRequired);
		}
	});

	it("a use case without the context key fails at declaration (#352)", () => {
		const Entries = entriesOf();
		const declare = (context: unknown, dependencies: object) => () =>
			useCaseOf({
				name: "Broken",
				blueprint: Nothing,
				response: Nothing,
				dependencies,
				...(context === undefined ? {} : { context }),
			} as never);
		expect(declare(undefined, { Entries })).toThrow(InvalidUseCaseDeclaration);
		expect(
			declare(
				blueprintOf((ctx) => ({ user: ctx.string })),
				{ Entries },
			),
		).toThrow('"Entries" needs the context key "projectId"');
		expect(
			declare(
				blueprintOf((ctx) => ({ projectId: ctx.optional.string })),
				{ Entries },
			),
		).toThrow(InvalidUseCaseDeclaration);
		abstract class Declared extends useCaseOf({
			name: "Child",
			blueprint: Nothing,
			response: Nothing,
			context: Tenant,
			dependencies: { Entries },
		}) {}
		class Child extends Declared {
			override async execute() {
				return {};
			}
		}
		// The context of a child is picked from that of its caller.
		expect(declare(undefined, { Child })).toThrow(InvalidUseCaseDeclaration);
		expect(declare(Tenant, { Child })).not.toThrow();
	});

	it("use cases calling use cases, extended and overridden methods keep the scope (#352)", async () => {
		const provider = inMemoryProvider();
		const Base = entriesOf(provider);
		class Custom extends RepositoryOf(Base) {
			all() {
				return this.findMany();
			}
			raw() {
				return this.provider.findMany(this.context, {});
			}
			rawInsert(data: object) {
				return this.provider.insert(this.context, data as never);
			}
			override count(query?: never) {
				return super.count(query);
			}
		}
		const Entries = new Custom();
		for (const tenant of ["a", "b"]) {
			await within(Entries, tenant, (entries) =>
				entries.create({ slug: "x", kind: "post", views: 0 }),
			);
		}
		await within(Entries, "a", async (entries) => {
			expect((await entries.all()).length).toBe(1);
			expect((await entries.raw()).length).toBe(1);
			expect(await entries.count()).toBe(1);
		});
		await expectFailure(
			within(Entries, "a", (entries) =>
				entries.rawInsert({ id: "1", projectId: "b", slug: "z" }),
			),
			TenantMismatch,
		);

		const Total = blueprintOf((ctx) => ({ total: ctx.integer }));
		class Child extends useCaseOf({
			name: "Child",
			blueprint: Nothing,
			response: Total,
			context: Tenant,
			dependencies: { Entries },
		}) {
			override async execute() {
				return { total: (await this.dependencies.Entries.all()).length };
			}
		}
		class Parent extends useCaseOf({
			name: "Parent",
			blueprint: Nothing,
			response: Total,
			context: Tenant,
			dependencies: { Child },
		}) {
			override async execute() {
				return this.dependencies.Child({});
			}
		}
		expect(await Parent.run({}, { context: { projectId: "a" } })).toEqual({
			total: 1,
		});
		expect(await Parent.run({}, { context: { projectId: "c" } })).toEqual({
			total: 0,
		});
	});

	it("a repository given in place of another keeps the scope (#352)", async () => {
		const { Entries, a } = await seeded();
		const Other = entriesOf();
		const found = await within(
			Other,
			"a",
			(entries) => entries.findMany(),
			Entries,
		);
		expect(found.length).toBe(2);
		expect(
			await within(Other, "b", (entries) => entries.findById(a.id), Entries),
		).toBeUndefined();
	});

	it("applications, transactions and steps keep the scope (#352)", async () => {
		const Entries = repositoryOf({
			entity: Entry,
			actions: ALL,
			deletion: "soft",
			scope,
		});
		const Item = blueprintOf(() => ({ item: Entry }));
		const Add = useCaseOf({
			name: "Add",
			blueprint: blueprintOf((ctx) => ({ slug: ctx.string })),
			response: Item,
			context: Tenant,
			dependencies: { entries: Entries },
			steps: [
				{
					build: Entry,
					values: {
						projectId: "$context.projectId",
						slug: "$input.slug",
						kind: "post",
						views: 0,
					},
					as: "built",
				},
				{ create: "entries", value: "$built", as: "item" },
				{ return: { item: "$item" } },
			],
		});
		const Count = useCaseOf({
			name: "Count",
			blueprint: Nothing,
			response: blueprintOf((ctx) => ({ total: ctx.integer })),
			context: Tenant,
			dependencies: { entries: Entries },
			steps: [
				{ find: "entries.count", args: [], as: "total" },
				{ return: { total: "$total" } },
			],
		});
		class AddThenFail extends useCaseOf({
			name: "AddThenFail",
			blueprint: Nothing,
			response: Nothing,
			context: Tenant,
			dependencies: { entries: Entries },
		}) {
			override async execute(): Promise<object> {
				const { entries } = this.dependencies;
				await entries.create({ slug: "gone", kind: "post", views: 0 });
				throw new Error(`seen ${await entries.count()}`);
			}
		}
		const Site = commandOf({
			name: "Site",
			context: Tenant,
			transaction: true,
			useCases: { add: Add, count: Count, fail: AddThenFail },
		});
		const app = applicationOf({
			name: "site",
			provider: inMemoryProvider(),
			entities: { Entry },
			repositories: { Entries },
			commands: { Site },
		});
		const { commands } = app;
		const as = (projectId: string) => ({ context: { projectId } });
		await commands.Site.run("add", { slug: "home" }, as("a"));
		await commands.Site.run("add", { slug: "home" }, as("b"));
		await expect(commands.Site.run("fail", {}, as("a"))).rejects.toThrow(
			/seen 2|AddThenFail/,
		);
		expect(await commands.Site.run("count", {}, as("a"))).toEqual({ total: 1 });
		await expectFailure(
			app.repositories.Entries.findMany(),
			RepositoryScopeRequired,
		);
		// `app.with` keeps the methods it does not replace in the tenant.
		const faked = app.with({
			repositories: { Entries: { findById: async () => undefined } },
		} as never) as unknown as typeof app;
		expect(await faked.commands.Site.run("count", {}, as("b"))).toEqual({
			total: 1,
		});
	});

	it("app.migrate walks every tenant and keeps each row in its own (#352)", async () => {
		const provider = inMemoryProvider();
		const Entries = entriesOf(provider);
		for (const tenant of ["a", "b"]) {
			await within(Entries, tenant, (entries) =>
				entries.create({ slug: "x", kind: "post", views: 0 }),
			);
		}
		class Newer extends entityOf(
			blueprintOf((ctx) => ({
				projectId: ctx.string,
				slug: ctx.string,
				kind: ctx.string,
				views: ctx.integer,
				note: ctx.string.with({ fill: "none" }),
			})),
			{ name: "Entry", unique: ["slug"] },
		) {}
		const Later = repositoryOf({
			entity: Newer,
			actions: ["findMany"],
			provider,
			scope,
		});
		const app = applicationOf({
			name: "later",
			entities: { Entry: Newer },
			repositories: { Later },
		});
		const report = await app.migrate({ mode: "apply" });
		expect(report.entities.Entry?.upgraded).toBe(2);
		for (const tenant of ["a", "b"]) {
			const rows = await within(app.repositories.Later, tenant, (later) =>
				later.findMany(),
			);
			expect(rows.map((row) => [row.projectId, row.note])).toEqual([
				[tenant, "none"],
			]);
		}
	});

	it("app.migrate goes through the scoped repository of an entity (#352)", async () => {
		const seen: unknown[] = [];
		const provider = wrapProvider(inMemoryProvider(), {
			around: ({ context }, next) => {
				seen.push(context.scope);
				return next();
			},
		});
		const of = (key?: "projectId" | "kind") =>
			repositoryOf({
				entity: Entry,
				actions: ["findMany"],
				provider,
				...(key === undefined ? {} : { scope: { key, context: key } }),
			} as never);
		const migrate = (...repositories: object[]) =>
			applicationOf({
				name: "mixed",
				entities: { Entry },
				repositories: Object.fromEntries(
					repositories.map((item, index) => [`R${index}`, item]),
				),
			} as never).migrate({ mode: "check" });
		for (const order of [
			[of(), of("projectId")],
			[of("projectId"), of()],
			[of("projectId"), of("projectId")],
		]) {
			seen.length = 0;
			await migrate(...order);
			expect(seen.length).toBeGreaterThan(0);
			expect(new Set(seen.map((item) => JSON.stringify(item)))).toEqual(
				new Set(['{"key":"projectId"}']),
			);
		}
		await expectFailure(
			migrate(of(), of("projectId"), of("kind")),
			InvalidSchemaMigration,
		);
	});

	it("expired rows stay out of reads and of other tenants (#352)", async () => {
		class Token extends entityOf(
			blueprintOf((ctx) => ({ projectId: ctx.string, hits: ctx.integer })),
			{ name: "Token", expires: { after: { days: 1 } }, change: ["hits"] },
		) {}
		const provider = inMemoryProvider();
		const Tokens = repositoryOf({
			entity: Token,
			actions: ["create", "count", "increment"],
			provider,
			scope,
		});
		const made = await within(Tokens, "a", (tokens) =>
			tokens.create({ hits: 0 }),
		);
		const context = { entity: Token, name: "TokenRepository", unique: ["id"] };
		const [row] = await provider.findMany(context as never, {});
		await provider.update(context as never, {
			...row,
			expiresAt: "2020-01-01T00:00:00.000Z",
		});
		expect(await within(Tokens, "a", (tokens) => tokens.count())).toBe(0);
		expect(
			await within(Tokens, "b", (tokens) =>
				tokens.count({ withExpired: true }),
			),
		).toBe(0);
		await expectFailure(
			within(Tokens, "b", (tokens) =>
				tokens.increment(made.id, { hits: 1 }, { create: {} }),
			),
			TenantMismatch,
		);
	});
});

describe("scoped repositories: parents", () => {
	class Project extends entityOf(
		blueprintOf((ctx) => ({ title: ctx.string })),
		{ name: "Project" },
	) {}
	class Folder extends entityOf(
		blueprintOf((ctx) => ({ projectId: ctx.string, title: ctx.string })),
		{ name: "Folder" },
	) {}
	class Doc extends entityOf(
		blueprintOf((ctx) => ({ projectId: ctx.string, folderId: ctx.string })),
		{ name: "Doc" },
	) {}

	function family(onDelete: "cascade" | "restrict", sharedFolders = false) {
		const Projects = repositoryOf({
			entity: Project,
			actions: ["create", "delete", "count"],
		});
		const Folders = repositoryOf({
			entity: Folder,
			actions: ["create", "delete", "count"],
			parents: { projectId: { repository: Projects, onDelete: "cascade" } },
			...(sharedFolders ? {} : { scope }),
		});
		const Docs = repositoryOf({
			entity: Doc,
			actions: ["create", "count"],
			parents: { folderId: { repository: Folders, onDelete } },
			scope,
		});
		return applicationOf({
			name: "family",
			provider: inMemoryProvider(),
			entities: { Project, Folder, Doc },
			repositories: { Projects, Folders, Docs },
		}).repositories;
	}

	it("a cascade stays in the tenant of a scoped parent (#352)", async () => {
		const { Folders, Docs } = family("cascade");
		const folder = await within(Folders, "a", (folders) =>
			folders.create({ title: "f" } as never),
		);
		for (const tenant of ["a", "b"]) {
			await within(Docs, tenant, (docs) =>
				docs.create({ folderId: folder.id }),
			);
		}
		await within(Folders, "a", (folders) => folders.delete(folder));
		expect(await within(Docs, "a", (docs) => docs.count())).toBe(0);
		expect(await within(Docs, "b", (docs) => docs.count())).toBe(1);
	});

	it("deleting the tenant itself cascades to its rows alone (#352)", async () => {
		const { Projects, Folders, Docs } = family("cascade");
		const [one, two] = [
			await Projects.create({ title: "1" }),
			await Projects.create({ title: "2" }),
		];
		for (const project of [one, two]) {
			const folder = await within(Folders, project.id, (folders) =>
				folders.create({ title: "f" } as never),
			);
			await within(Docs, project.id, (docs) =>
				docs.create({ folderId: folder.id }),
			);
		}
		await Projects.delete(one);
		expect(await Projects.count()).toBe(1);
		expect(await within(Docs, one.id, (docs) => docs.count())).toBe(0);
		expect(await within(Docs, two.id, (docs) => docs.count())).toBe(1);
		// A call of another tenant cannot delete it.
		await expectFailure(
			within(Projects, one.id, (projects) => projects.delete(two)),
			TenantMismatch,
		);
		expect(await Projects.count()).toBe(1);
	});

	it("a shared parent held by another tenant is not deleted (#352)", async () => {
		for (const [onDelete, error] of [
			["cascade", TenantMismatch],
			["restrict", RepositoryDeleteRestricted],
		] as const) {
			const { Folders, Docs } = family(onDelete, true);
			const folder = await Folders.create({ projectId: "s", title: "f" });
			await within(Docs, "b", (docs) => docs.create({ folderId: folder.id }));
			await expectFailure(
				within(Folders, "a", (folders) => folders.delete(folder)),
				error,
			);
			await expectFailure(Folders.delete(folder), RepositoryScopeRequired);
			expect(await Folders.count()).toBe(1);
			expect(await within(Docs, "b", (docs) => docs.count())).toBe(1);
		}
	});
});

describe("scoped repositories: declaration", () => {
	const declare = (given: unknown, provider?: IRepositoryProvider) => () =>
		repositoryOf({
			entity: Entry,
			actions: ["findMany"],
			scope: given,
			...(provider === undefined ? {} : { provider }),
		} as never);

	it("refuses a scope that is not valid (#352)", () => {
		for (const given of [
			null,
			"projectId",
			{ key: "projectId" },
			{ key: "nope", context: "projectId" },
			{ key: "id", context: "projectId" },
			{ key: "projectId", context: "not a name" },
			{ ...scope, extra: 1 },
		]) {
			expect(declare(given)).toThrow(InvalidRepositoryDeclaration);
		}
		class Loose extends entityOf(
			blueprintOf((ctx) => ({
				tenant: ctx.optional.string,
				flag: ctx.boolean,
				tags: ctx.listOf(ctx.string),
				nested: optionalOf(Tenant),
			})),
		) {}
		for (const key of ["tenant", "flag", "tags", "nested"] as const) {
			expect(() =>
				repositoryOf({
					entity: Loose,
					actions: ["findMany"],
					scope: { key, context: "tenant" },
				}),
			).toThrow(InvalidRepositoryDeclaration);
		}
	});

	it("refuses a provider that does not keep tenants apart (#352)", () => {
		const memory = inMemoryProvider();
		const { scopes: _scopes, ...capabilities } = memory.capabilities;
		const without = { ...memory, capabilities } as IRepositoryProvider;
		expect(declare(scope, without)).toThrow("capabilities.scopes");
		expect(
			declare(scope, wrapProvider(memory, { around: (_, next) => next() })),
		).not.toThrow();
		// Bound by an application to one that does not.
		const Entries = repositoryOf({
			entity: Entry,
			actions: ALL,
			deletion: "soft",
			scope,
		});
		expect(() =>
			applicationOf({
				name: "unsafe",
				provider: without,
				entities: { Entry },
				repositories: { Entries },
			}),
		).toThrow("capabilities.scopes");
	});

	it("infers the key and the context key (#352)", () => {
		const Entries = entriesOf();
		const key: "projectId" = Entries.scope.key;
		const context: "projectId" = Entries.scope.context;
		expect([key, context]).toEqual(["projectId", "projectId"]);
		const types = () => {
			// The key of the scope may be left out of `create`.
			Entries.create({ slug: "a", kind: "b", views: 0 });
			// @ts-expect-error any other required key may not
			Entries.create({ slug: "a", views: 0 });
			repositoryOf({
				entity: Entry,
				actions: ["findMany"],
				// @ts-expect-error not a key of the entity
				scope: { key: "nope", context: "projectId" },
			});
			// @ts-expect-error a repository without a scope needs every key
			repositoryOf({ entity: Entry, actions: ["create"] }).create({
				slug: "a",
				kind: "b",
				views: 0,
			});
		};
		expect(typeof types).toBe("function");
	});
});

describe("scoped repositories: refused before any effect", () => {
	class Folder extends entityOf(
		blueprintOf((ctx) => ({ projectId: ctx.string, title: ctx.string })),
		{ name: "Folder", change: ["title"] },
	) {}
	class Comment extends entityOf(
		blueprintOf((ctx) => ({ folderId: ctx.string })),
		{ name: "Comment" },
	) {}

	for (const deletion of ["hard", "soft"] as const) {
		for (const onDelete of ["cascade", "restrict"] as const) {
			it(`a refused ${deletion} delete leaves the children alone, with ${onDelete} (#352)`, async () => {
				const Folders = repositoryOf({
					entity: Folder,
					actions: ["create", "delete", "count"],
					deletion,
					scope,
				});
				const Comments = repositoryOf({
					entity: Comment,
					actions: ["create", "count"],
					parents: { folderId: { repository: Folders, onDelete } },
				});
				const app = applicationOf({
					name: "refused",
					provider: inMemoryProvider(),
					entities: { Folder, Comment },
					repositories: { Folders, Comments },
				}).repositories;
				const stored = await within(app.Folders, "b", (folders) =>
					folders.create({ title: "t" } as never),
				);
				await app.Comments.create({ folderId: stored.id });
				const claimed = new Folder({
					id: stored.id,
					projectId: "a",
					title: "t",
				} as never);
				await expectFailure(
					within(app.Folders, "a", (folders) => folders.delete(claimed)),
					TenantMismatch,
				);
				expect(claimed.isDeleted).toBe(false);
				expect(await app.Comments.count()).toBe(1);
				// Nor for an id stored nowhere.
				await expectFailure(
					within(app.Folders, "a", (folders) =>
						folders.delete(new Folder({ projectId: "a", title: "t" })),
					),
					RepositoryEntityNotFound,
				);
				expect(
					await within(app.Folders, "b", (folders) => folders.count()),
				).toBe(1);
			});
		}
	}

	it("a delete reaches a row already deleted or expired, of its tenant alone (#352)", async () => {
		const { Entries, a, b } = await seeded();
		for (const [entity, tenant] of [
			[a, "a"],
			[b, "b"],
		] as const) {
			await within(Entries, tenant, (entries) => entries.delete(entity));
		}
		await within(Entries, "a", (entries) => entries.delete(a));
		const { deletedAt: _, ...values } = b.toJSON() as Record<string, unknown>;
		await expectFailure(
			within(Entries, "a", (entries) =>
				entries.delete(new Entry({ ...values, projectId: "a" } as never)),
			),
			TenantMismatch,
		);
	});
});

describe("scoped repositories: replacements", () => {
	const actions = ["create", "count"] as const;
	const Total = blueprintOf((ctx) => ({ total: ctx.integer }));

	function setup() {
		const provider = inMemoryProvider();
		const Scoped = repositoryOf({ entity: Entry, actions, provider, scope });
		class Count extends useCaseOf({
			name: "Count",
			blueprint: Nothing,
			response: Total,
			context: blueprintOf((ctx) => ({
				projectId: ctx.string,
				kind: ctx.string,
			})),
			dependencies: { entries: Scoped },
		}) {
			override async execute({ entries } = this.dependencies) {
				return { total: await entries.count() };
			}
		}
		const app = applicationOf({
			name: "replaced",
			entities: { Entry },
			repositories: { Entries: Scoped },
			useCases: { Count },
		});
		/** Counts through `given` at each of the three entry points. */
		const entries = (given: unknown): (() => Promise<unknown>)[] => {
			const context = { projectId: "a", kind: "post" };
			return [
				() =>
					Count.run({}, { context, dependencies: { entries: given } } as never),
				() => Count.run({}, { context, replace: [[Scoped, given]] } as never),
				async () =>
					app
						.with({ repositories: { Entries: given } } as never)
						.run(Count, {}, { context }),
			];
		};
		return { provider, Scoped, entries };
	}

	it("refuse a repository that would not keep the scope (#352)", async () => {
		const { provider, entries } = setup();
		const Open = repositoryOf({ entity: Entry, actions, provider });
		const others = [
			Open,
			new (class extends RepositoryOf(Open) {})(),
			repositoryOf({
				entity: Entry,
				actions,
				provider,
				scope: { key: "kind", context: "projectId" },
			}),
			repositoryOf({
				entity: Entry,
				actions,
				provider,
				scope: { key: "projectId", context: "kind" },
			}),
		];
		for (const other of others) {
			const [execute, replace, withApp] = entries(other) as [
				() => Promise<unknown>,
				() => Promise<unknown>,
				() => Promise<unknown>,
			];
			await expectFailure(execute(), InvalidUseCaseDependencies);
			await expectFailure(execute(), InvalidRepositoryDeclaration);
			await expectFailure(replace(), InvalidUseCaseDependencies);
			await expectFailure(withApp(), InvalidApplicationDeclaration);
		}
	});

	it("refuse one whose relation would not keep it (#352)", async () => {
		const provider = inMemoryProvider();
		class Note extends entityOf(
			blueprintOf(() => ({ entry: Entry })),
			{ name: "Note" },
		) {}
		const notesOf = (Entries: object) =>
			repositoryOf({
				entity: Note,
				actions: ["count"],
				relations: [Entries as never],
				provider,
			});
		const Open = repositoryOf({ entity: Entry, actions, provider });
		await expectFailure(
			within(
				notesOf(entriesOf(provider)),
				"a",
				(notes) => notes.count(),
				notesOf(Open),
			),
			InvalidUseCaseDependencies,
		);
	});

	it("take a fake, and a repository of the same scope (#352)", async () => {
		const { entries } = setup();
		for (const call of entries({ count: async () => 7 })) {
			expect(await call()).toEqual({ total: 7 });
		}
		const Same = repositoryOf({ entity: Entry, actions, scope });
		await within(Same, "a", (same) =>
			same.create({ slug: "x", kind: "post", views: 0 }),
		);
		const [execute, replace] = entries(Same);
		expect(await execute?.()).toEqual({ total: 1 });
		expect(await replace?.()).toEqual({ total: 1 });
	});

	it("a class given in place keeps what it writes on itself (#352)", async () => {
		const { Scoped, entries } = setup();
		class Counting extends RepositoryOf(Scoped) {
			calls = 0;
			override count(query?: never) {
				this.calls++;
				return super.count(query);
			}
		}
		const fake = new Counting();
		const [execute, replace] = entries(fake);
		await execute?.();
		await replace?.();
		expect(fake.calls).toBe(2);
	});
});

describe("scoped repositories: the provider of a class", () => {
	it("gives only what keeps the tenants apart (#352)", async () => {
		const provider = inMemoryProvider();
		const Base = entriesOf(provider);
		class Custom extends RepositoryOf(Base) {
			async member(name: string) {
				return (this.provider as unknown as Record<string, unknown>)[name];
			}
			async inTransaction(name: string) {
				return this.provider.transaction?.(
					async (tx) => (tx as unknown as Record<string, unknown>)[name],
				);
			}
		}
		const Entries = new Custom();
		await within(Entries, "b", (entries) =>
			entries.create({ slug: "x", kind: "post", views: 0 }),
		);
		const error = within(Entries, "a", (entries) => entries.member("clear"));
		await expectFailure(error, InvalidRepositoryDeclaration);
		// The provider of a transaction in memory has no "clear" to refuse.
		expect(
			await within(Entries, "a", (entries) => entries.inTransaction("clear")),
		).toBeUndefined();
		const full = wrapProvider(
			Object.assign(Object.create(provider), {
				migrate: async () => ({ deferred: true }),
				close: async () => {},
			}) as IRepositoryProvider,
			{ around: (_operation, next) => next() },
		);
		const Wrapped = new (class extends RepositoryOf(entriesOf(full)) {
			async member(name: string) {
				return (this.provider as unknown as Record<string, unknown>)[name];
			}
		})();
		for (const name of ["migrate", "close", "clear"]) {
			await expectFailure(
				within(Wrapped, "a", (entries) => entries.member(name)),
				InvalidRepositoryDeclaration,
			);
		}
		await within(Wrapped, "a", async (entries) => {
			expect(await entries.member("absent")).toBeUndefined();
			expect(await entries.member("capabilities")).toBeDefined();
		});
		expect(await within(Entries, "b", (entries) => entries.count())).toBe(1);
	});
});
