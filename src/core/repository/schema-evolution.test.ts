import { describe, expect, test } from "bun:test";
import {
	diffSchemas,
	type RepositoryContext,
	type RepositoryData,
	SCHEMA_VERSION_KEY,
	type SchemaLock,
	type SchemaLockEntity,
	schemaLockOf,
} from "../../adapters";
import {
	applicationOf,
	blueprintOf,
	entityOf,
	InvalidEntitySchemaVersion,
	InvalidRepositoryData,
	InvalidStoredSchemaVersion,
	inMemoryProvider,
	listOf,
	providerFrom,
	providersOf,
	ReservedEntityKey,
	repositoryOf,
	SchemaLockMismatch,
} from "../../index";
import { InvalidSchemaMigration } from "../application/exceptions";
import { checksumOf } from "../application/migrate";
import type { Exception } from "../exception/exception";

/** The rows of `name` in `provider`, as stored. */
function contextOf(entity: object, name: string): RepositoryContext {
	return {
		entity,
		name: `${name}Repository`,
		unique: ["id"],
		indexes: {},
		env: {},
	} as unknown as RepositoryContext;
}

const createdAt = "2026-01-01T00:00:00.000Z";
let sequence = 0;
const idOf = () => {
	sequence += 1;
	return `0190a1b2-c3d4-7e5f-8a9b-${String(sequence).padStart(12, "0")}`;
};

// v1 of the issue, with rows already stored.
class EntryV1 extends entityOf(
	blueprintOf((ctx) => ({ title: ctx.text })),
	{ name: "Entry" },
) {}

describe("upcast on read", () => {
	test("a required key with fill is filled on read; the other rows are read as they are", async () => {
		const provider = inMemoryProvider();
		class Entry extends entityOf(
			blueprintOf((ctx) => ({
				title: ctx.text,
				locale: ctx.enumOf(["pt", "en"]).with({ fill: "pt" }),
			})),
			{ name: "Entry" },
		) {}
		const Entries = repositoryOf({
			entity: Entry,
			actions: ["findMany", "findById", "create"],
			provider,
		});
		const id = idOf();
		await provider.insert(contextOf(EntryV1, "Entry"), {
			id,
			createdAt,
			title: "Olá",
		});
		const [entry] = await Entries.findMany();
		expect(entry?.toJSON()).toMatchObject({ id, title: "Olá", locale: "pt" });
		// Without schemaVersion, writes store no version key.
		const created = await Entries.create({ title: "Hi", locale: "en" });
		const [stored] = await provider.findMany(contextOf(Entry, "Entry"), {
			where: { id: created.id },
		});
		expect(stored).not.toHaveProperty(SCHEMA_VERSION_KEY);
	});

	test("without fill, a new required key still fails as before", async () => {
		const provider = inMemoryProvider();
		class Entry extends entityOf(
			blueprintOf((ctx) => ({
				title: ctx.text,
				locale: ctx.enumOf(["pt", "en"]),
			})),
			{ name: "Entry" },
		) {}
		const Entries = repositoryOf({
			entity: Entry,
			actions: ["findMany"],
			provider,
		});
		await provider.insert(contextOf(EntryV1, "Entry"), {
			id: idOf(),
			createdAt,
			title: "Olá",
		});
		expect(Entries.findMany()).rejects.toBeInstanceOf(InvalidRepositoryData);
	});

	test("upgrade steps run from the stored version, then the automatic steps; writes store the version", async () => {
		const provider = inMemoryProvider();
		const calls: string[] = [];
		class Entry extends entityOf(
			blueprintOf((ctx) => ({
				title: ctx.text.with({ renamedFrom: "name" }),
				slug: ctx.text,
				tags: listOf(ctx.text),
				locale: ctx.enumOf(["pt", "en"]).with({ fill: "pt" }),
			})),
			{
				name: "Entry",
				schemaVersion: 3,
				upgrade: {
					2: (data) => {
						calls.push(`2:${Object.keys(data).sort().join(",")}`);
						return { ...data, slug: data.path };
					},
					3: (data) => {
						calls.push("3");
						return {
							...data,
							tags: String(data.tags ?? "")
								.split(",")
								.filter(Boolean),
						};
					},
				},
			},
		) {}
		const Entries = repositoryOf({
			entity: Entry,
			actions: ["findMany", "update", "create"],
			provider,
		});
		const raw = contextOf(Entry, "Entry");
		const v1 = idOf();
		const v2 = idOf();
		await provider.insert(raw, {
			id: v1,
			createdAt,
			name: "One",
			path: "one",
			tags: "a,b",
		});
		await provider.insert(raw, {
			id: v2,
			createdAt,
			[SCHEMA_VERSION_KEY]: 2,
			title: "Two",
			slug: "two",
			path: "old",
			tags: "c",
		});
		const entries = await Entries.findMany({
			orderBy: [{ key: "id", direction: "asc" }],
		});
		expect(entries.map((entry) => entry.toJSON())).toEqual([
			expect.objectContaining({
				id: v1,
				title: "One",
				slug: "one",
				tags: ["a", "b"],
				locale: "pt",
			}),
			expect.objectContaining({
				id: v2,
				title: "Two",
				slug: "two",
				tags: ["c"],
				locale: "pt",
			}),
		]);
		// The step of 2 got the stored data of v1, the version key left out.
		expect(calls).toEqual(["2:createdAt,id,name,path,tags", "3", "3"]);
		await Entries.update(entries[0] as Entry);
		const [stored] = await provider.findMany(raw, { where: { id: v1 } });
		expect(stored?.[SCHEMA_VERSION_KEY]).toBe(3);
		expect(stored).not.toHaveProperty("name");
		expect(stored).not.toHaveProperty("path");
		const created = await Entries.create({
			title: "New",
			slug: "new",
			tags: [],
			locale: "en",
		});
		const [fresh] = await provider.findMany(raw, {
			where: { id: created.id },
		});
		expect(fresh?.[SCHEMA_VERSION_KEY]).toBe(3);
	});

	test("nested blueprints, records and lists are brought up too", async () => {
		const provider = inMemoryProvider();
		class Entry extends entityOf(
			blueprintOf((ctx) => ({
				title: ctx.text,
				meta: blueprintOf((ctx) => ({
					lang: ctx.text.with({ fill: "pt" }),
					label: ctx.text.with({ renamedFrom: "caption" }),
				})),
				blocks: listOf(
					blueprintOf((ctx) => ({ kind: ctx.text.with({ fill: "p" }) })),
				),
			})),
			{ name: "Entry" },
		) {}
		const Entries = repositoryOf({
			entity: Entry,
			actions: ["findMany"],
			provider,
		});
		await provider.insert(contextOf(Entry, "Entry"), {
			id: idOf(),
			createdAt,
			title: "x",
			gone: true,
			meta: { caption: "c", old: 1 },
			blocks: [{}, { kind: "h1", stale: 2 }],
		});
		const [entry] = await Entries.findMany();
		expect(entry?.toJSON()).toMatchObject({
			title: "x",
			meta: { lang: "pt", label: "c" },
			blocks: [{ kind: "p" }, { kind: "h1" }],
		});
		expect(entry?.toJSON()).not.toHaveProperty("gone");
	});

	test("related entities are brought up when loaded", async () => {
		const provider = inMemoryProvider();
		class Author extends entityOf(
			blueprintOf((ctx) => ({
				name: ctx.text,
				bio: ctx.text.with({ fill: "none" }),
			})),
			{ name: "Author" },
		) {}
		class Post extends entityOf(
			blueprintOf((ctx) => ({ title: ctx.text, author: Author })),
			{ name: "Post" },
		) {}
		const Authors = repositoryOf({
			entity: Author,
			actions: ["findById"],
			provider,
		});
		const Posts = repositoryOf({
			entity: Post,
			actions: ["findMany"],
			provider,
			relations: [Authors],
		});
		const author = idOf();
		await provider.insert(contextOf(Author, "Author"), {
			id: author,
			createdAt,
			name: "Ana",
		});
		await provider.insert(contextOf(Post, "Post"), {
			id: idOf(),
			createdAt,
			title: "x",
			author,
		});
		const [post] = await Posts.findMany();
		expect(post?.author.bio).toBe("none");
	});

	test("a row stored by a newer version is rejected", async () => {
		const provider = inMemoryProvider();
		class Entry extends entityOf(
			blueprintOf((ctx) => ({ title: ctx.text })),
			{ name: "Entry", schemaVersion: 2 },
		) {}
		const Entries = repositoryOf({
			entity: Entry,
			actions: ["findMany"],
			provider,
		});
		await provider.insert(contextOf(Entry, "Entry"), {
			id: idOf(),
			createdAt,
			title: "x",
			[SCHEMA_VERSION_KEY]: 3,
		});
		const error = await Entries.findMany().catch((error: unknown) => error);
		expect(error).toBeInstanceOf(InvalidRepositoryData);
		expect((error as Exception).is(InvalidStoredSchemaVersion)).toBe(true);
	});
});

describe("entityOf schema options", () => {
	const blueprint = blueprintOf((ctx) => ({ title: ctx.text }));

	test("rejects an invalid schemaVersion, upgrade or previousNames", () => {
		expect(() => entityOf(blueprint, { schemaVersion: 0 })).toThrow(
			InvalidEntitySchemaVersion,
		);
		expect(() => entityOf(blueprint, { schemaVersion: 1.5 })).toThrow(
			InvalidEntitySchemaVersion,
		);
		expect(() =>
			entityOf(blueprint, { schemaVersion: 2, upgrade: { 3: (d) => d } }),
		).toThrow(InvalidEntitySchemaVersion);
		expect(() =>
			entityOf(blueprint, { schemaVersion: 2, upgrade: { 1: (d) => d } }),
		).toThrow(InvalidEntitySchemaVersion);
		expect(() =>
			entityOf(blueprint, {
				schemaVersion: 2,
				upgrade: { 2: "x" as never },
			}),
		).toThrow(InvalidEntitySchemaVersion);
		expect(() =>
			entityOf(blueprint, { name: "Entry", previousNames: ["Entry"] }),
		).toThrow(InvalidEntitySchemaVersion);
		expect(() =>
			entityOf(blueprint, { name: "Entry", previousNames: ["not a name"] }),
		).toThrow(InvalidEntitySchemaVersion);
	});

	test("$v is a reserved key only for an entity with a schemaVersion", () => {
		const withKey = blueprintOf((ctx) => ({ $v: ctx.text }));
		expect(() => entityOf(withKey, { schemaVersion: 1 })).toThrow(
			ReservedEntityKey,
		);
		expect(() => entityOf(withKey)).not.toThrow();
	});
});

/** The issue scenario, end to end: v1 rows, v2 with fill and a step, a rename. */
describe("app.migrate", () => {
	async function seeded() {
		const provider = inMemoryProvider();
		const raw = contextOf(EntryV1, "Entry");
		const ids = [idOf(), idOf(), idOf()];
		for (const [index, id] of ids.entries()) {
			await provider.insert(raw, {
				id,
				createdAt,
				title: `Entry ${index}`,
				...(index === 2 ? { draft: true } : {}),
			});
		}
		return { provider, raw, ids };
	}

	class Entry extends entityOf(
		blueprintOf((ctx) => ({
			title: ctx.text,
			slug: ctx.slug,
			locale: ctx.enumOf(["pt", "en"]).with({ fill: "pt" }),
		})),
		{
			name: "Entry",
			schemaVersion: 2,
			upgrade: {
				2: (data) => ({
					...data,
					slug: String(data.title).toLowerCase().replaceAll(" ", "-"),
				}),
			},
		},
	) {}
	const Entries = repositoryOf({
		entity: Entry,
		actions: ["findMany", "create"],
	});

	test("check reports, apply rewrites, a second apply finds everything up to date", async () => {
		const { provider, raw, ids } = await seeded();
		const app = applicationOf({
			name: "cms",
			entities: { Entry },
			repositories: { Entries },
			provider,
		});
		// Reads work before any backfill.
		expect(
			(await app.repositories.Entries.findMany()).map((e) => e.slug),
		).toEqual(["entry-0", "entry-1", "entry-2"]);

		const check = await app.migrate({ mode: "check", pageSize: 2 });
		expect(check).toEqual({
			mode: "check",
			destructive: false,
			entities: {
				Entry: {
					scanned: 3,
					upToDate: 0,
					upgraded: 3,
					removalPending: 0,
					invalid: [],
					movedFromPreviousNames: 0,
					removedKeys: ["draft"],
					deferred: false,
					alreadyApplied: false,
				},
			},
		});
		// check writes nothing.
		const [first] = await provider.findMany(raw, { where: { id: ids[0] } });
		expect(first).not.toHaveProperty(SCHEMA_VERSION_KEY);

		const applied = await app.migrate({ mode: "apply", pageSize: 2 });
		expect(applied.entities.Entry?.upgraded).toBe(3);
		const rows = await provider.findMany(raw, {
			orderBy: [{ key: "id", direction: "asc" }],
		});
		expect(rows.map((row) => row[SCHEMA_VERSION_KEY])).toEqual([2, 2, 2]);
		expect(rows[0]).toMatchObject({ slug: "entry-0", locale: "pt" });
		// Not destructive: the undeclared key stays stored.
		expect(rows[2]).toHaveProperty("draft", true);

		const again = await app.migrate({ mode: "apply" });
		expect(again.entities.Entry).toMatchObject({
			scanned: 3,
			upToDate: 2,
			upgraded: 0,
			removalPending: 1,
		});

		const destructive = await app.migrate({
			mode: "apply",
			destructive: true,
		});
		expect(destructive.entities.Entry?.upgraded).toBe(1);
		const [last] = await provider.findMany(raw, { where: { id: ids[2] } });
		expect(last).not.toHaveProperty("draft");
		const done = await app.migrate({ mode: "check" });
		expect(done.entities.Entry?.upToDate).toBe(3);
	});

	test("lists invalid rows and leaves them as they are", async () => {
		const { provider, raw, ids } = await seeded();
		await provider.update(raw, {
			id: ids[1] as string,
			createdAt,
			title: "",
		});
		class Strict extends entityOf(
			blueprintOf((ctx) => ({ title: ctx.text.with({ min: 1 }) })),
			{ name: "Entry", schemaVersion: 2 },
		) {}
		const app = applicationOf({
			name: "cms",
			entities: { Entry: Strict },
			repositories: {
				Entries: repositoryOf({ entity: Strict, actions: ["findMany"] }),
			},
			provider,
		});
		const report = await app.migrate({ mode: "apply" });
		expect(report.entities.Entry?.invalid.map((row) => row.id)).toEqual([
			ids[1] as string,
		]);
		expect(report.entities.Entry?.invalid[0]?.issues[0]?.path).toEqual([
			"title",
		]);
		const [kept] = await provider.findMany(raw, { where: { id: ids[1] } });
		expect(kept).not.toHaveProperty(SCHEMA_VERSION_KEY);
	});

	test("moves the rows of a previous name, and removes them only when destructive", async () => {
		const { provider, ids } = await seeded();
		class Article extends entityOf(
			blueprintOf((ctx) => ({ title: ctx.text })),
			{ name: "Article", previousNames: ["Entry"] },
		) {}
		const app = applicationOf({
			name: "cms",
			entities: { Article },
			repositories: {
				Articles: repositoryOf({ entity: Article, actions: ["findMany"] }),
			},
			provider,
		});
		const old = contextOf(EntryV1, "Entry");
		const current = contextOf(Article, "Article");
		const check = await app.migrate({ mode: "check" });
		expect(check.entities.Article?.movedFromPreviousNames).toBe(3);
		expect(await provider.count(current)).toBe(0);

		const applied = await app.migrate({ mode: "apply" });
		expect(applied.entities.Article?.movedFromPreviousNames).toBe(3);
		expect(await provider.count(current)).toBe(3);
		expect(await provider.count(old)).toBe(3);
		expect(
			(await app.repositories.Articles.findMany()).map((a) => a.id).sort(),
		).toEqual([...ids].sort());

		// Resumed: nothing moves twice.
		const again = await app.migrate({ mode: "apply" });
		expect(again.entities.Article?.movedFromPreviousNames).toBe(0);

		await app.migrate({ mode: "apply", destructive: true, pageSize: 1 });
		expect(await provider.count(old)).toBe(0);
		expect(await provider.count(current)).toBe(3);
	});

	describe("a previous name that is another entity of the application (#642)", () => {
		const blueprint = blueprintOf((ctx) => ({ title: ctx.text }));
		const User = entityOf(blueprint, { name: "User" });
		const Member = entityOf(blueprint, {
			name: "Member",
			previousNames: ["User"],
		});
		const actions = ["create", "findMany"] as const;

		test("app.migrate refuses to move its rows, before any write", async () => {
			const provider = inMemoryProvider();
			const base = applicationOf({
				name: "base",
				entities: { User },
				repositories: { Users: repositoryOf({ entity: User, actions }) },
				provider,
			});
			const app = applicationOf({
				name: "app",
				extends: [base],
				entities: { Member },
				repositories: { Members: repositoryOf({ entity: Member, actions }) },
			});
			await app.start({ register: false });
			await app.repositories.Users.create({ title: "a" });
			for (const destructive of [false, true]) {
				const error = await app
					.migrate({ mode: "apply", destructive })
					.catch((caught) => caught);
				expect(error).toBeInstanceOf(InvalidSchemaMigration);
				expect(error.message).toBe(
					'"User" is an entity of the application and a previous name of "Member", stored through the same provider: its rows would move to "Member". In a rename, remove "User" from the application, migrate, then remove the name from previousNames; if they are two entities, remove the name from previousNames.',
				);
			}
			expect(await app.repositories.Users.findMany()).toHaveLength(1);
			expect(await app.repositories.Members.findMany()).toHaveLength(0);
			// A check writes nothing, and says so.
			const check = await app.migrate({ mode: "check" });
			expect(check.entities.Member?.movedFromPreviousNames).toBe(1);
			expect(check.entities.Member?.notes).toEqual([
				expect.stringContaining('its rows would move to "Member"'),
			]);
			// Nor does the migration of another entity move them.
			await app.migrate({ mode: "apply", entities: ["User"] });
			await app.stop();
		});

		test("app.migrate runs when they are not in the same store", async () => {
			const Stores = providersOf({
				main: inMemoryProvider(),
				other: inMemoryProvider(),
			});
			const Members = repositoryOf({
				entity: Member,
				actions,
				provider: Stores.other,
			});
			const app = applicationOf({
				name: "two",
				entities: { User, Member },
				repositories: {
					Users: repositoryOf({ entity: User, actions, provider: Stores.main }),
					Members,
				},
				providers: Stores,
			});
			await app.repositories.Users.create({ title: "a" });
			const report = await app.migrate({ mode: "apply", destructive: true });
			expect(report.entities.Member?.movedFromPreviousNames).toBe(0);
			expect(await app.repositories.Users.findMany()).toHaveLength(1);
			// Without a repository, no row is stored under the name.
			const bare = applicationOf({
				name: "bare",
				entities: { User, Member },
				repositories: { Members },
				providers: Stores,
			});
			await bare.migrate({ mode: "apply", destructive: true });
		});
	});

	test("finds the rows already moved with one query per page", async () => {
		const { provider, ids } = await seeded();
		class Article extends entityOf(
			blueprintOf((ctx) => ({ title: ctx.text })),
			{ name: "Article", previousNames: ["Entry"] },
		) {}
		const calls: string[] = [];
		const counting = {
			...provider,
			capabilities: provider.capabilities,
			findOne(...args: Parameters<typeof provider.findOne>) {
				calls.push(`findOne ${args[0].name}`);
				return provider.findOne(...args);
			},
			findMany(...args: Parameters<typeof provider.findMany>) {
				calls.push(`findMany ${args[0].name}`);
				return provider.findMany(...args);
			},
		};
		const app = applicationOf({
			name: "cms",
			entities: { Article },
			repositories: {
				Articles: repositoryOf({ entity: Article, actions: ["findMany"] }),
			},
			provider: counting,
		});
		// One row is already there: it is not moved again.
		await provider.insert(contextOf(Article, "Article"), {
			id: ids[0] as string,
			createdAt,
			title: "moved",
		});
		const report = await app.migrate({ mode: "apply", pageSize: 2 });
		expect(report.entities.Article?.movedFromPreviousNames).toBe(2);
		expect(calls.filter((call) => call.startsWith("findOne"))).toEqual([]);
		// Two pages of the previous name, each checked with one query.
		expect(
			calls.filter((call) => call === "findMany ArticleRepository"),
		).toHaveLength(1 + 2);
	});

	test("a previous name equal to the record name of the class is rejected, and its rows survive", async () => {
		const provider = inMemoryProvider();
		// No `name`: the record name is the name of the class, "Post".
		class Post extends entityOf(
			blueprintOf((ctx) => ({ title: ctx.text })),
			{
				previousNames: ["Post"],
			},
		) {}
		const raw = contextOf(Post, "Post");
		for (const title of ["a", "b"]) {
			await provider.insert(raw, { id: idOf(), createdAt, title });
		}
		let error: unknown;
		try {
			const app = applicationOf({
				name: "cms",
				entities: { Post },
				repositories: {
					Posts: repositoryOf({
						entity: Post,
						actions: ["findMany"],
						provider,
					}),
				},
			});
			await app.migrate({ mode: "apply", destructive: true });
		} catch (caught) {
			error = caught;
		}
		expect(error instanceof InvalidEntitySchemaVersion).toBe(true);
		expect(await provider.count(raw)).toBe(2);
	});

	test("in apply, gives each provider the plan of its entity", async () => {
		const plans: unknown[] = [];
		const { provider } = await seeded();
		const recording = {
			...provider,
			capabilities: provider.capabilities,
			async migrate(context: RepositoryContext, plan: unknown) {
				plans.push([context.name, context.schema, plan]);
			},
		};
		const v1 = applicationOf({
			name: "cms",
			entities: { Entry: EntryV1 },
			repositories: {
				Entries: repositoryOf({ entity: EntryV1, actions: ["findMany"] }),
			},
		});
		const lock = schemaLockOf(v1.describe());
		const app = applicationOf({
			name: "cms",
			entities: { Entry },
			repositories: { Entries },
			provider: recording,
		});
		await app.migrate({ mode: "check", lock });
		expect(plans).toEqual([]);
		await app.migrate({ mode: "apply", lock });
		expect(plans).toEqual([
			[
				"EntryRepository",
				{ version: 2, key: "$v", previousNames: [] },
				{
					entity: "Entry",
					destructive: false,
					changes: diffSchemas(lock, schemaLockOf(app.describe())),
				},
			],
		]);
		await app.migrate({ mode: "apply" });
		expect((plans[1] as unknown[])[2]).toEqual({
			entity: "Entry",
			destructive: false,
			changes: [],
		});
	});

	test("skips the backfill of an entity whose provider deferred its migration", async () => {
		const { provider, raw, ids } = await seeded();
		const deferring = {
			...provider,
			capabilities: provider.capabilities,
			async update(): Promise<void> {
				throw new Error("no such column: $v");
			},
			async migrate() {
				return { deferred: true } as const;
			},
		};
		const Providers = providersOf({ main: deferring });
		const app = applicationOf({
			name: "cms",
			entities: { Entry },
			repositories: { Entries },
			providers: Providers,
			provider: Providers.main,
		});
		const report = await app.migrate({ mode: "apply" });
		expect(report.entities.Entry).toMatchObject({
			deferred: true,
			scanned: 0,
			upgraded: 0,
		});
		const [first] = await provider.findMany(raw, { where: { id: ids[0] } });
		expect(first).not.toHaveProperty(SCHEMA_VERSION_KEY);
		// check never calls migrate, so it is never deferred.
		const check = await app.migrate({ mode: "check" });
		expect(check.entities.Entry?.deferred).toBe(false);
		expect(check.entities.Entry?.upgraded).toBe(3);
	});

	test("gives a provider the repositories of the application beside the one it migrates", async () => {
		const { provider } = await seeded();
		const given: unknown[] = [];
		const Providers = providersOf({
			main: {
				...provider,
				capabilities: provider.capabilities,
				async migrate(...args: unknown[]) {
					given.push(args[2]);
				},
			},
		});
		const app = applicationOf({
			name: "cms",
			entities: { Entry },
			repositories: { Entries },
			providers: Providers,
			provider: Providers.main,
		});
		await app.migrate({ mode: "apply" });
		expect(given).toEqual([
			[expect.objectContaining({ entity: Entry, unique: expect.any(Array) })],
		]);
	});

	test("reports the notes of a provider on what it left undone", async () => {
		const notes = ['removed "slug": the table has no column "slug".'];
		for (const [result, expected] of [
			[{ notes }, { deferred: false, notes }],
			[{ deferred: true, notes } as const, { deferred: true, notes }],
			[{ notes: [] }, { deferred: false }],
			[undefined, { deferred: false }],
		] as const) {
			const { provider } = await seeded();
			const Providers = providersOf({
				main: {
					...provider,
					capabilities: provider.capabilities,
					async migrate() {
						return result;
					},
				},
			});
			const app = applicationOf({
				name: "cms",
				entities: { Entry },
				repositories: { Entries },
				providers: Providers,
				provider: Providers.main,
			});
			const { Entry: report } = (await app.migrate({ mode: "apply" })).entities;
			expect(report).toMatchObject(expected);
			expect(report?.notes).toEqual(
				"notes" in expected ? expected.notes : undefined,
			);
		}
	});

	test("reports the rows a provider holds in a legacy layout, before and after apply moves them", async () => {
		const { provider } = await seeded();
		let left = 2;
		const adopting = {
			...provider,
			capabilities: provider.capabilities,
			async migrate() {
				left = 0;
			},
			async legacyRemaining() {
				return left;
			},
		};
		for (const made of [false, true]) {
			left = 2;
			const app = applicationOf({
				name: "cms",
				entities: { Entry },
				repositories: { Entries },
				provider: made ? providerFrom(() => adopting) : adopting,
			});
			if (made) await app.start();
			const check = await app.migrate({ mode: "check" });
			expect(check.entities.Entry?.legacyRemaining).toBe(2);
			const apply = await app.migrate({ mode: "apply" });
			expect(apply.entities.Entry?.legacyRemaining).toBe(0);
			if (made) await app.stop();
		}
		// A provider without it: the report has no such count.
		const plain = applicationOf({
			name: "cms",
			entities: { Entry },
			repositories: { Entries },
			provider,
		});
		const report = await plain.migrate({ mode: "check" });
		expect(report.entities.Entry).not.toHaveProperty("legacyRemaining");
	});

	describe("the migration journal", () => {
		/** A provider over `provider` counting the plans given to `migrate`. */
		function counting(
			provider: ReturnType<typeof inMemoryProvider>,
			migrate: () => Promise<
				undefined | { readonly deferred: true }
			> = async () => undefined,
		) {
			const plans: unknown[] = [];
			return {
				plans,
				provider: {
					...provider,
					capabilities: provider.capabilities,
					async migrate(_: RepositoryContext, plan: unknown) {
						plans.push(plan);
						return migrate();
					},
				},
			};
		}
		const lockOfV1 = () =>
			schemaLockOf(
				applicationOf({
					name: "cms",
					entities: { Entry: EntryV1 },
					repositories: {
						Entries: repositoryOf({ entity: EntryV1, actions: ["findMany"] }),
					},
				}).describe(),
			);

		test("records an applied plan and skips it on the next run, whose backfill still runs", async () => {
			const seed = await seeded();
			const { plans, provider } = counting(seed.provider);
			const app = applicationOf({
				name: "cms",
				entities: { Entry },
				repositories: { Entries },
				provider,
			});
			const lock = lockOfV1();
			const first = await app.migrate({ mode: "apply", lock });
			expect(plans).toHaveLength(1);
			expect(first.entities.Entry?.alreadyApplied).toBe(false);
			expect(first.entities.Entry?.upgraded).toBe(3);
			const plan = {
				entity: "Entry",
				changes: diffSchemas(lock, schemaLockOf(app.describe())),
				destructive: false,
			};
			expect(
				await provider.journal.applied(
					"Entry",
					await checksumOf(plan, lock.entities.Entry as SchemaLockEntity),
				),
			).toBe(true);

			const second = await app.migrate({ mode: "apply", lock });
			expect(plans).toHaveLength(1);
			expect(second.entities.Entry).toMatchObject({
				alreadyApplied: true,
				scanned: 3,
				upgraded: 0,
			});

			// Another plan (destructive) has another checksum.
			const destructive = await app.migrate({
				mode: "apply",
				lock,
				destructive: true,
			});
			expect(plans).toHaveLength(2);
			expect(destructive.entities.Entry?.alreadyApplied).toBe(false);
		});

		test("check, and a plan without changes, never read nor write the journal", async () => {
			const seed = await seeded();
			const calls: string[] = [];
			const journal = {
				async applied() {
					calls.push("applied");
					return false;
				},
				async record() {
					calls.push("record");
				},
			};
			const { plans, provider } = counting(seed.provider);
			const app = applicationOf({
				name: "cms",
				entities: { Entry },
				repositories: { Entries },
				provider: { ...provider, journal },
			});
			await app.migrate({ mode: "check", lock: lockOfV1() });
			await app.migrate({ mode: "apply" });
			expect(calls).toEqual([]);
			expect(plans).toHaveLength(1);
			await app.migrate({ mode: "apply", lock: lockOfV1() });
			expect(calls).toEqual(["applied", "record"]);
		});

		test("reaches the journal of a provider made on start", async () => {
			const seed = await seeded();
			const app = applicationOf({
				name: "cms",
				entities: { Entry },
				repositories: { Entries },
				provider: providerFrom(() => seed.provider),
			});
			await app.start();
			const lock = lockOfV1();
			await app.migrate({ mode: "apply", lock });
			const again = await app.migrate({ mode: "apply", lock });
			expect(again.entities.Entry?.alreadyApplied).toBe(true);
			await app.stop();
		});

		test("a deferred plan is not recorded", async () => {
			const seed = await seeded();
			const { plans, provider } = counting(seed.provider, async () => ({
				deferred: true,
			}));
			const app = applicationOf({
				name: "cms",
				entities: { Entry },
				repositories: { Entries },
				provider,
			});
			const lock = lockOfV1();
			await app.migrate({ mode: "apply", lock });
			const again = await app.migrate({ mode: "apply", lock });
			expect(plans).toHaveLength(2);
			expect(again.entities.Entry).toMatchObject({
				deferred: true,
				alreadyApplied: false,
			});
		});

		test("a provider without a journal gets the plan on every run", async () => {
			const seed = await seeded();
			const { plans, provider } = counting(seed.provider);
			const app = applicationOf({
				name: "cms",
				entities: { Entry },
				repositories: { Entries },
				provider: { ...provider, journal: undefined },
			});
			const lock = lockOfV1();
			await app.migrate({ mode: "apply", lock });
			const again = await app.migrate({ mode: "apply", lock });
			expect(plans).toHaveLength(2);
			expect(again.entities.Entry?.alreadyApplied).toBe(false);
		});

		test("a journal without applied or record is refused", async () => {
			const seed = await seeded();
			const app = applicationOf({
				name: "cms",
				entities: { Entry },
				repositories: { Entries },
				provider: {
					...seed.provider,
					journal: { applied: async () => false } as never,
				},
			});
			let error: unknown;
			try {
				await app.migrate({ mode: "apply", lock: lockOfV1() });
			} catch (caught) {
				error = caught;
			}
			expect(error instanceof InvalidSchemaMigration).toBe(true);
		});

		test("the checksum is the SHA-256 of the plan and the shape it starts from, as canonical JSON", async () => {
			const plan = {
				entity: "Entry",
				destructive: false,
				changes: [{ key: "slug", entity: "Entry", change: "added-required" }],
			};
			const reordered = {
				changes: [{ change: "added-required", entity: "Entry", key: "slug" }],
				destructive: false,
				entity: "Entry",
			};
			const expected = new Bun.CryptoHasher("sha256")
				.update(
					'{"from":null,"plan":{"changes":[{"change":"added-required","entity":"Entry","key":"slug"}],"destructive":false,"entity":"Entry"}}',
				)
				.digest("hex");
			expect(await checksumOf(plan as never)).toBe(expected);
			expect(await checksumOf(reordered as never)).toBe(expected);
			// The same changes from another shape are another plan.
			const from = lockOfV1().entities.Entry as SchemaLockEntity;
			const other = { ...from, schemaVersion: from.schemaVersion + 1 };
			expect(await checksumOf(plan as never, from)).not.toBe(expected);
			expect(await checksumOf(plan as never, from)).not.toBe(
				await checksumOf(plan as never, other),
			);
			expect(await checksumOf(plan as never, from)).toBe(
				await checksumOf(reordered as never, structuredClone(from)),
			);
		});

		test("a plan applied again after another one is applied again: a key dropped, then added back", async () => {
			const seed = await seeded();
			const { plans, provider } = counting(seed.provider);
			const app = applicationOf({
				name: "cms",
				entities: { Entry },
				repositories: { Entries },
				provider,
			});
			const lock = lockOfV1();
			const current = schemaLockOf(app.describe());
			// Another starting shape, with a plan of its own in between.
			const entry = current.entities.Entry as SchemaLockEntity;
			const [key, field] = Object.entries(entry.fields)[0] as [
				string,
				{ schema: object },
			];
			const between: SchemaLock = {
				...current,
				entities: {
					...current.entities,
					Entry: {
						...entry,
						fields: {
							...entry.fields,
							[key]: {
								...field,
								schema: { ...field.schema, description: "old" },
							} as never,
						},
					},
				},
			};
			await app.migrate({ mode: "apply", lock });
			await app.migrate({ mode: "apply", lock: between });
			expect(plans).toHaveLength(2);
			const again = await app.migrate({ mode: "apply", lock });
			expect(plans).toHaveLength(3);
			expect(again.entities.Entry?.alreadyApplied).toBe(false);
			// Now the last one, it is skipped.
			const rerun = await app.migrate({ mode: "apply", lock });
			expect(plans).toHaveLength(3);
			expect(rerun.entities.Entry?.alreadyApplied).toBe(true);
		});

		test("clear(entity) empties the journal of that entity only", async () => {
			const provider = inMemoryProvider();
			const entry = (entity: string) => ({
				entity,
				plan: { entity, changes: [], destructive: false },
				checksum: "a".repeat(64),
				appliedAt: "2026-01-01T00:00:00.000Z",
			});
			await provider.journal.record(entry("Entry"));
			await provider.journal.record(entry("Other"));
			await provider.clear("Entry");
			expect(await provider.journal.applied("Entry", "a".repeat(64))).toBe(
				false,
			);
			expect(await provider.journal.applied("Other", "a".repeat(64))).toBe(
				true,
			);
			await provider.journal.record(entry("Entry"));
			await provider.clear(EntryV1);
			expect(await provider.journal.applied("Entry", "a".repeat(64))).toBe(
				false,
			);
			await provider.clear();
			expect(await provider.journal.applied("Other", "a".repeat(64))).toBe(
				false,
			);
		});
	});

	test("rewrites a versioned entity at the version it read, which it keeps", async () => {
		const provider = inMemoryProvider();
		class Doc extends entityOf(
			blueprintOf((ctx) => ({ title: ctx.text.with({ fill: "untitled" }) })),
			{ name: "Doc", versioned: true, schemaVersion: 2 },
		) {}
		const raw = contextOf(Doc, "Doc");
		const id = idOf();
		await provider.insert(raw, { id, createdAt, version: 4 });
		const app = applicationOf({
			name: "docs",
			entities: { Doc },
			repositories: {
				Docs: repositoryOf({ entity: Doc, actions: ["findMany"] }),
			},
			provider,
		});
		const report = await app.migrate({ mode: "apply" });
		expect(report.entities.Doc?.upgraded).toBe(1);
		const [stored] = await provider.findMany(raw, { where: { id } });
		expect(stored).toMatchObject({
			title: "untitled",
			version: 4,
			[SCHEMA_VERSION_KEY]: 2,
		});
	});

	test("rejects invalid options", async () => {
		const app = applicationOf({
			name: "cms",
			entities: { Entry },
			repositories: { Entries },
		});
		for (const options of [
			{ mode: "run" },
			{ mode: "check", pageSize: 0 },
			{ mode: "check", entities: ["Missing"] },
			{ mode: "check", lock: {} },
		]) {
			expect(app.migrate(options as never)).rejects.toThrow();
		}
	});
});

test("the scenario of #28, end to end", async () => {
	const provider = inMemoryProvider();
	const appOf = (entity: object, previous?: boolean) =>
		applicationOf({
			name: "cms",
			entities: { [previous ? "Article" : "Entry"]: entity },
			repositories: {
				Entries: repositoryOf({
					entity: entity as typeof EntryV1,
					actions: ["findMany", "create"],
				}),
			},
			provider,
		} as never) as unknown as {
			describe(): never;
			start(options: object): Promise<unknown>;
			stop(): Promise<void>;
			migrate(options: object): Promise<{
				entities: Record<string, Record<string, unknown>>;
			}>;
			repositories: {
				Entries: {
					findMany(): Promise<{ toJSON(): Record<string, unknown> }[]>;
					create(input: object): Promise<unknown>;
				};
			};
		};

	// v1, with rows written by its repository, and its lock committed.
	const v1 = appOf(EntryV1);
	await v1.repositories.Entries.create({ title: "Olá" });
	await v1.repositories.Entries.create({ title: "Hello" });
	const lock = schemaLockOf(v1.describe());

	// v2: a required locale with a fill, and a slug from an upgrade step.
	class EntryV2 extends entityOf(
		blueprintOf((ctx) => ({
			title: ctx.text,
			slug: ctx.slug,
			locale: ctx.enumOf(["pt", "en"]).with({ fill: "pt" }),
		})),
		{
			name: "Entry",
			schemaVersion: 2,
			upgrade: {
				2: (data) => ({
					...data,
					slug: String(data.title)
						.toLowerCase()
						.replace(/[^a-z]/g, "x"),
				}),
			},
		},
	) {}
	const v2 = appOf(EntryV2);
	await v2.start({ register: false, lock });
	const read = await v2.repositories.Entries.findMany();
	expect(read.map((entry) => entry.toJSON().locale)).toEqual(["pt", "pt"]);
	expect(read.map((entry) => entry.toJSON().slug)).toEqual(["olx", "hello"]);
	const changes = diffSchemas(lock, schemaLockOf(v2.describe()));
	expect(changes.every((change) => change.satisfied)).toBe(true);
	expect((await v2.migrate({ mode: "check" })).entities.Entry?.upgraded).toBe(
		2,
	);
	await v2.migrate({ mode: "apply", lock });
	expect((await v2.migrate({ mode: "check" })).entities.Entry?.upToDate).toBe(
		2,
	);
	await v2.stop();
	const lock2 = schemaLockOf(v2.describe());

	// v3: renamed to Article; without previousNames start fails.
	class Lost extends entityOf(
		blueprintOf((ctx) => ({
			title: ctx.text,
			slug: ctx.slug,
			locale: ctx.enumOf(["pt", "en"]),
		})),
		{ name: "Article", schemaVersion: 2 },
	) {}
	expect(
		appOf(Lost, true).start({ register: false, lock: lock2 }),
	).rejects.toBeInstanceOf(SchemaLockMismatch);
	class Article extends entityOf(
		blueprintOf((ctx) => ({
			title: ctx.text,
			slug: ctx.slug,
			locale: ctx.enumOf(["pt", "en"]),
		})),
		{ name: "Article", schemaVersion: 2, previousNames: ["Entry"] },
	) {}
	const v3 = appOf(Article, true);
	await v3.start({ register: false, lock: lock2 });
	const moved = await v3.migrate({ mode: "apply", destructive: true });
	expect(moved.entities.Article?.movedFromPreviousNames).toBe(2);
	expect(
		(await v3.repositories.Entries.findMany()).map((a) => a.toJSON().title),
	).toEqual(["Olá", "Hello"]);
	await v3.stop();
});

describe("app.start({ lock })", () => {
	const v1 = applicationOf({
		name: "cms",
		entities: { Entry: EntryV1 },
		repositories: {
			Entries: repositoryOf({ entity: EntryV1, actions: ["findMany"] }),
		},
	});
	const lock = schemaLockOf(v1.describe());

	test("fails when an entity of the lock is renamed without previousNames", async () => {
		class Article extends entityOf(
			blueprintOf((ctx) => ({ title: ctx.text })),
			{ name: "Article" },
		) {}
		const app = applicationOf({ name: "cms", entities: { Article } });
		expect(app.start({ register: false, lock })).rejects.toBeInstanceOf(
			SchemaLockMismatch,
		);
		class Renamed extends entityOf(
			blueprintOf((ctx) => ({ title: ctx.text })),
			{ name: "Article", previousNames: ["Entry"] },
		) {}
		const renamed = applicationOf({
			name: "cms",
			entities: { Article: Renamed },
		});
		await renamed.start({ register: false, lock });
		await renamed.stop();
	});

	test("fails when the code's schemaVersion is lower than the lock's", async () => {
		class V3 extends entityOf(
			blueprintOf((ctx) => ({ title: ctx.text })),
			{
				name: "Entry",
				schemaVersion: 3,
			},
		) {}
		const locked = schemaLockOf(
			applicationOf({ name: "cms", entities: { Entry: V3 } }).describe(),
		);
		class V2 extends entityOf(
			blueprintOf((ctx) => ({ title: ctx.text })),
			{
				name: "Entry",
				schemaVersion: 2,
			},
		) {}
		const app = applicationOf({ name: "cms", entities: { Entry: V2 } });
		const error = await app
			.start({ register: false, lock: locked })
			.catch((error: unknown) => error);
		expect(error).toBeInstanceOf(SchemaLockMismatch);
		expect(
			(error as { details: { problems: string[] } }).details.problems,
		).toEqual([
			'The schemaVersion of "Entry" (2) is lower than the lock\'s (3).',
		]);
	});
});

describe("increment of a renamed key", () => {
	for (const versioned of [false, true]) {
		test(`adds to the value stored under the old key${versioned ? " (versioned)" : ""}`, async () => {
			const provider = inMemoryProvider();
			class Page extends entityOf(
				blueprintOf((ctx) => ({
					hits: ctx.integer.with({ renamedFrom: "views" }),
				})),
				{ name: "Page", change: ["hits"], versioned },
			) {}
			const Pages = repositoryOf({
				entity: Page,
				actions: ["increment", "findById"],
				provider,
			});
			const raw = contextOf(Page, "Page");
			const id = idOf();
			await provider.insert(raw, {
				id,
				createdAt,
				views: 40,
				...(versioned ? { version: 1 } : {}),
			});
			const page = await Pages.increment(id, { hits: 1 });
			expect(page.hits).toBe(41);
			expect((await Pages.findById(id))?.hits).toBe(41);
			const [stored] = await provider.findMany(raw, { where: { id } });
			expect(stored).not.toHaveProperty("views");
			expect(stored?.hits).toBe(41);
		});
	}
});

// Keeps the helper types honest.
export type { RepositoryData };
