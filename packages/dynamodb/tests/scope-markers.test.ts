import { describe, expect, test } from "bun:test";
import {
	applicationOf,
	blueprintOf,
	entityOf,
	InvalidRepositoryDeclaration,
	RepositoryUniqueViolation,
	repositoryOf,
	useCaseOf,
} from "@afora/core";
import type { RepositoryContext } from "@afora/core/adapters";
import { scopedUniquePk, uniquePk } from "../src/encoding";
import { dynamoDbProvider } from "../src/index";
import { miniDynamo } from "./support";

class Account extends entityOf(
	blueprintOf((ctx) => ({
		tenantId: ctx.string,
		email: ctx.string,
		visits: ctx.optionalOf(ctx.number),
	})),
	{ name: "Account" },
) {}

const NAME = "AccountRepository";
const base = {
	entity: Account,
	name: NAME,
	unique: ["id", "email"],
	env: {},
} as unknown as RepositoryContext;
const scoped = (value?: string, key = "tenantId"): RepositoryContext => ({
	...base,
	scope: { key, ...(value === undefined ? {} : { value }) },
});
const row = (
	id: string,
	tenantId: string,
	email: string,
	more: object = {},
) => ({
	id,
	tenantId,
	email,
	...more,
});

const setup = (
	options: Partial<Parameters<typeof dynamoDbProvider>[0]> = {},
) => {
	const dynamo = miniDynamo();
	/** Another instance of the application, over the same table. */
	const instance = () =>
		dynamoDbProvider({
			table: "t",
			client: dynamo.client,
			retry: { attempts: 4, baseDelayMs: 0 },
			...options,
		});
	const provider = instance();
	const increment = (
		context: RepositoryContext,
		id: string,
		more?: object,
	): Promise<unknown> =>
		(provider.increment as NonNullable<typeof provider.increment>)(
			context,
			id,
			{ visits: 1 },
			more,
		);
	return { dynamo, provider, instance, increment };
};

const failure = (promise: Promise<unknown>): Promise<unknown> =>
	promise.then(
		() => undefined,
		(error: unknown) => error,
	);
const reasonOf = (error: unknown): string => {
	expect(error).toBeInstanceOf(InvalidRepositoryDeclaration);
	return (error as { details: { reason: string } }).details.reason;
};
const one = { where: { tenantId: "one", email: "x" } };
/** The partition of the markers of `email` in a tenant. */
const at = (tenant: string, key = "tenantId") =>
	scopedUniquePk(NAME, "email", { key, tenant });

describe("a repository without a scope over the rows of one with it", () => {
	test("its writes of those rows are refused, and write nothing (#352)", async () => {
		const { dynamo, provider, increment } = setup();
		await provider.insert(scoped("one"), row("a", "one", "x"));
		const before = dynamo.items("t");
		const expired = { ...base, expiry: { key: "expiresAt" } };
		for (const write of [
			() => provider.update(base, row("a", "one", "x", { visits: 1 })),
			() => provider.update(base, row("a", "one", "y")),
			() => provider.remove(base, "a"),
			() => increment(base, "a"),
			() => increment(expired, "a", { create: row("a", "one", "z") }),
		])
			expect(reasonOf(await failure(write()))).toContain("scope");
		expect(dynamo.items("t")).toEqual(before);
		expect(
			await failure(provider.insert(scoped("one"), row("b", "one", "x"))),
		).toBeInstanceOf(RepositoryUniqueViolation);
	});

	test("it reads them by id, listing and count, not by a unique key (#352)", async () => {
		const { provider } = setup();
		await provider.insert(scoped("one"), row("a", "one", "x"));
		expect((await provider.findOne(base, { where: { id: "a" } }))?.id).toBe(
			"a",
		);
		expect(await provider.count(base)).toBe(1);
		expect((await provider.findMany(base)).length).toBe(1);
		expect(await provider.findOne(base, { where: { email: "x" } })).toBe(
			undefined,
		);
	});
});

describe("a repository with data that becomes scoped", () => {
	test("its writes and reads by a unique key are refused until the markers are moved (#352)", async () => {
		const { dynamo, provider, instance, increment } = setup();
		await provider.insert(base, row("a", "one", "x"));
		const before = dynamo.items("t");
		for (const call of [
			() => provider.findOne(scoped("one"), one),
			() => provider.findMany(scoped("one"), one),
			() => provider.count(scoped("one"), one),
			() => provider.insert(scoped("one"), row("b", "one", "x")),
			() => provider.update(scoped("one"), row("a", "one", "x")),
			() => provider.remove(scoped("one"), "a"),
			() => increment(scoped("one"), "a"),
		]) {
			const reason = reasonOf(await failure(call()));
			expect(reason).toContain("app.migrate");
			expect(reason).toContain('"email"');
			expect(reason).not.toContain("x@");
		}
		expect(dynamo.items("t")).toEqual(before);
		// What does not go through the markers is not stopped.
		const where = { tenantId: "one" };
		expect(await provider.count(scoped("one"), { where })).toBe(1);

		// Moved by another instance, the same one goes on.
		await instance().migrate(scoped());
		expect((await provider.findOne(scoped("one"), one))?.id).toBe("a");
		expect(
			await failure(provider.insert(scoped("one"), row("b", "one", "x"))),
		).toBeInstanceOf(RepositoryUniqueViolation);
		await provider.insert(scoped("two"), row("c", "two", "x"));
	});

	test("the check is one query for each unique key, once for each provider (#352)", async () => {
		const { dynamo, provider } = setup();
		const context = (value: string) => ({
			...scoped(value),
			unique: ["id", "email", "visits", "tenantId"],
		});
		await Promise.all(
			["a", "b", "c"].map((id) =>
				provider.insert(context(id), row(id, id, id)),
			),
		);
		// Not that of the scope key, whose markers have no tenant.
		expect(dynamo.counts.QueryCommand).toBe(2);
		await provider.findOne(context("a"), {
			where: { tenantId: "a", email: "a" },
		});
		await provider.remove(context("a"), "a");
		expect(dynamo.counts.QueryCommand).toBe(2);
		// A repository without a scope makes none.
		const other = setup();
		await other.provider.insert(base, row("a", "one", "x"));
		await other.provider.findOne(base, { where: { email: "x" } });
		expect(other.dynamo.counts.QueryCommand).toBe(undefined);
	});

	test("app.migrate moves the markers with no change of shape, and again changes nothing (#352)", async () => {
		const { dynamo, provider } = setup();
		class Entry extends entityOf(
			blueprintOf((ctx) => ({ projectId: ctx.string, slug: ctx.string })),
			{ name: "Entry", unique: ["slug"] },
		) {}
		const Before = repositoryOf({
			entity: Entry,
			provider,
			actions: ["create"],
		});
		await Before.create({ projectId: "p1", slug: "home" });
		await Before.create({ projectId: "p2", slug: "about" });
		const Entries = repositoryOf({
			entity: Entry,
			provider,
			actions: ["create", "findBySlug"],
			scope: { key: "projectId", context: "projectId" },
		});
		class Find extends useCaseOf({
			name: "Find",
			blueprint: blueprintOf((ctx) => ({ slug: ctx.string })),
			response: blueprintOf((ctx) => ({ found: ctx.boolean })),
			context: blueprintOf((ctx) => ({ projectId: ctx.string })),
			dependencies: { entries: Entries },
		}) {
			override async execute() {
				const { entries } = this.dependencies;
				return {
					found: (await entries.findBySlug(this.input.slug)) !== undefined,
				};
			}
		}
		const app = applicationOf({
			name: "cms",
			entities: { Entry },
			repositories: { Entries },
			useCases: { Find },
		});
		const find = async (projectId: string) =>
			(await app.run(Find, { slug: "home" }, { context: { projectId } })).found;
		expect(await failure(find("p1"))).toBeDefined();
		await app.migrate({ mode: "apply" });
		expect(await find("p1")).toBe(true);
		expect(await find("p2")).toBe(false);
		const moved = dynamo.items("t");
		expect(
			moved.some(({ pk }) => String(pk).startsWith("U#EntryRepository")),
		).toBe(false);
		await app.migrate({ mode: "apply" });
		expect(dynamo.items("t")).toEqual(moved);
	});

	test("a row without the tenant is left to the write that fills it (#352)", async () => {
		const { dynamo, provider } = setup();
		await provider.insert(base, { id: "a", email: "x" });
		await provider.migrate(scoped());
		expect(dynamo.get("t", uniquePk(NAME, "email"), '"x"')?.id).toBe("a");
		// As the backfill of app.migrate writes it, after the provider.
		await provider.update(scoped(), row("a", "one", "x"));
		expect((await provider.findOne(scoped("one"), one))?.id).toBe("a");
	});

	test("a marker left by a row that is gone, or that moved, does not stop it for good (#352)", async () => {
		const { dynamo, provider } = setup();
		await provider.insert(scoped("one"), row("a", "one", "x"));
		const pk = uniquePk(NAME, "email");
		dynamo.put("t", { pk, sk: '"old"', id: "a" });
		dynamo.put("t", { pk, sk: '"gone"', id: "z" });
		await provider.migrate(scoped());
		expect(dynamo.items("t").filter((item) => item.pk === pk)).toEqual([]);
	});

	test("a value two rows of one tenant hold names the key and the rows, not the value (#352)", async () => {
		const { dynamo, provider } = setup();
		await provider.insert(scoped(), row("b", "one", "secret@x"));
		await provider.insert(base, row("a", "one", "secret@x"));
		const error = (await failure(provider.migrate(scoped()))) as Error & {
			details: unknown;
		};
		expect(error.name).toBe("DynamoDbDuplicateInTenant");
		expect(error.details).toEqual({ key: "email", ids: ["a", "b"] });
		expect(`${error.message}${JSON.stringify(error.details)}`).not.toContain(
			"secret",
		);
		// Solved by hand, it goes on.
		await provider.update(scoped(), row("b", "one", "other@x"));
		await provider.migrate(scoped());
		expect(dynamo.get("t", at("one"), '"secret@x"')?.id).toBe("a");
	});
});

describe("a row written back by a version without scopes", () => {
	const writtenBack = async () => {
		const kit = setup();
		await kit.provider.insert(scoped("one"), row("a", "one", "x"));
		const item = kit.dynamo.get("t", `E#${NAME}`, "a");
		// The entity without its tenant in `m`; its marker stays.
		kit.dynamo.put("t", { ...item, m: '{"email":"\\"x\\""}' });
		return kit;
	};

	test("repairs itself when it is updated, with the same value or another (#352)", async () => {
		for (const email of ["x", "y"]) {
			const { dynamo, provider } = await writtenBack();
			await provider.update(scoped("one"), row("a", "one", email));
			expect(dynamo.items("t").map(({ pk, sk }) => [pk, sk])).toEqual([
				[`E#${NAME}`, "a"],
				[at("one"), `"${email}"`],
			]);
		}
	});

	test("leaves no marker when it is removed, and is repaired by migrate (#352)", async () => {
		const removed = await writtenBack();
		await removed.provider.remove(scoped("one"), "a");
		expect(removed.dynamo.items("t")).toEqual([]);
		const { dynamo, provider } = await writtenBack();
		await provider.migrate(scoped());
		expect(dynamo.get("t", `E#${NAME}`, "a")?.m).toContain("one");
	});

	test("does not take the marker of another row (#352)", async () => {
		const { dynamo, provider } = await writtenBack();
		dynamo.put("t", { pk: at("one"), sk: '"x"', id: "b" });
		expect(
			await failure(provider.update(scoped("one"), row("a", "one", "x"))),
		).toBeInstanceOf(RepositoryUniqueViolation);
		await provider.remove(scoped("one"), "a");
		expect(dynamo.get("t", at("one"), '"x"')?.id).toBe("b");
	});
});

describe("a scope whose key changes", () => {
	const org = (id: string, tenant: string, orgId: string, email: string) =>
		row(id, tenant, email, { orgId });

	test("a write of a row of the old scope is refused, and migrate moves it (#352)", async () => {
		const { dynamo, provider } = setup();
		// The tenants of one scope are values of the other, crossed.
		await provider.insert(scoped("1"), org("a", "1", "2", "x"));
		await provider.insert(scoped("2"), org("b", "2", "1", "x"));
		const before = dynamo.items("t");
		for (const write of [
			() => provider.update(scoped("2", "orgId"), org("a", "1", "2", "y")),
			() => provider.remove(scoped("2", "orgId"), "a"),
		])
			expect(reasonOf(await failure(write()))).toContain("app.migrate");
		expect(dynamo.items("t")).toEqual(before);
		await provider.migrate(scoped(undefined, "orgId"));
		for (const [orgId, id] of [
			["1", "b"],
			["2", "a"],
		] as const)
			expect(
				(
					await provider.findOne(scoped(orgId, "orgId"), {
						where: { orgId, email: "x" },
					})
				)?.id,
			).toBe(id);
		expect(dynamo.items("t").length).toBe(4);
	});
});

describe("the option legacy with a scope", () => {
	const legacy = {
		entityPk: () => "E#Account",
		markerSk: (value: unknown) => String(value),
	};
	const seeded = () => {
		const kit = setup({ legacy });
		for (const data of [
			row("a", "one", "x"),
			row("b", "two", "y"),
			row("c", "two", "z"),
		]) {
			kit.dynamo.put("t", { pk: "E#Account", sk: data.id, data });
			kit.dynamo.put("t", {
				pk: "U#Account#email",
				sk: data.email,
				id: data.id,
			});
		}
		return kit;
	};

	test("reads and writes keep to the tenant, and a write moves its row (#352)", async () => {
		const { dynamo, provider, increment } = seeded();
		expect((await provider.findOne(scoped("one"), one))?.id).toBe("a");
		const other = { where: { tenantId: "two", email: "x" } };
		expect(await provider.findOne(scoped("two"), other)).toBe(undefined);
		const before = dynamo.items("t");
		for (const write of [
			() => provider.update(scoped("one"), row("b", "one", "q")),
			() => provider.remove(scoped("one"), "b"),
			() => increment(scoped("one"), "b"),
		])
			expect(await failure(write())).toMatchObject({ name: "TenantMismatch" });
		// A legacy marker has no tenant: it holds its value in every one.
		expect(
			await failure(provider.insert(scoped("two"), row("n", "two", "x"))),
		).toBeInstanceOf(RepositoryUniqueViolation);
		expect(dynamo.items("t")).toEqual(before);
		await increment(scoped("one"), "a");
		await provider.update(scoped("two"), row("b", "two", "y2"));
		await provider.remove(scoped("two"), "c");
		expect(dynamo.items("t").map(({ pk, sk }) => [pk, sk])).toEqual([
			[`E#${NAME}`, "a"],
			[`E#${NAME}`, "b"],
			[at("one"), '"x"'],
			[at("two"), '"y2"'],
		]);
		await provider.insert(scoped("two"), row("n", "two", "x"));
	});

	test("migrate moves every row to the markers of its tenant (#352)", async () => {
		const { dynamo, provider } = seeded();
		await provider.migrate(scoped());
		expect(await provider.legacyRemaining?.(scoped())).toBe(0);
		expect(dynamo.items("t").map(({ pk, sk }) => [pk, sk])).toEqual([
			[`E#${NAME}`, "a"],
			[`E#${NAME}`, "b"],
			[`E#${NAME}`, "c"],
			[at("one"), '"x"'],
			[at("two"), '"y"'],
			[at("two"), '"z"'],
		]);
	});
});

describe("a page filtered by the tenant", () => {
	const filled = (rows: number, tenantOf: (n: number) => string) => {
		const kit = setup();
		for (let n = 0; n < rows; n++) {
			const id = String(n).padStart(6, "0");
			kit.dynamo.put("t", {
				pk: `E#${NAME}`,
				sk: id,
				data: row(id, tenantOf(n), id),
				m: "",
			});
		}
		const page = async (tenantId: string, limit: number, after?: string) =>
			(
				await kit.provider.findMany(scoped(tenantId), {
					where: { tenantId },
					limit,
					orderBy: [{ key: "id" }],
					...(after === undefined ? {} : { after: [after] }),
				})
			).map(({ id }) => id as string);
		return { ...kit, page };
	};

	test("a small tenant in a large table takes few requests: 10, where there were 250 (#352)", async () => {
		const { dynamo, page } = filled(5000, (n) =>
			n === 4999 ? "small" : "big",
		);
		expect(await page("small", 20)).toEqual(["004999"]);
		expect(dynamo.counts.QueryCommand).toBe(10);
	});

	test("pages follow one another without a gap or a repeated row (#352)", async () => {
		const { page } = filled(700, (n) => (n % 7 === 0 ? "one" : "two"));
		const seen: string[] = [];
		for (let after: string | undefined; ; ) {
			const ids = await page("one", 9, after);
			seen.push(...ids);
			if (ids.length < 9) break;
			after = ids.at(-1);
		}
		expect(seen).toEqual(
			Array.from({ length: 100 }, (_, n) => String(n * 7).padStart(6, "0")),
		);
	});

	test("a page with nothing filtered out reads its rows alone (#352)", async () => {
		const { dynamo, page } = filled(100, () => "one");
		expect((await page("one", 10)).length).toBe(10);
		expect(dynamo.counts.QueryCommand).toBe(1);
	});
});
