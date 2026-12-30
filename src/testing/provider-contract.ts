import {
	type IRepositoryProvider,
	type MigrationJournal,
	type ProviderQuery,
	type RepositoryContext,
	type RepositoryData,
	SCHEMA_VERSION_KEY,
	type SchemaLock,
	schemaLockOf,
} from "../adapters";
import {
	applicationOf,
	blueprintOf,
	entityOf,
	RepositoryConcurrencyConflict,
	RepositoryEntityNotFound,
	type RepositoryQuery,
	RepositoryUniqueViolation,
	repositoryOf,
	Serial,
	TenantMismatch,
} from "../index";
import { aggregateCases } from "./aggregate-contract";
import { encryptionCases } from "./encryption-contract";
import { localizedCases } from "./localized-contract";
import { manyCases } from "./many-contract";
import { patchCases } from "./patch-contract";
import { choiceCases, rangeCases } from "./query-contract";
import { searchCases } from "./search-contract";
import { textCases } from "./text-contract";

/** The parts of a test runner the kit uses; `bun:test`, vitest and jest fit. */
export interface ContractRunner {
	describe(name: string, body: () => void): void;
	it(name: string, body: () => unknown): void;
	expect(value: unknown): {
		toBe(expected: unknown): unknown;
		toEqual(expected: unknown): unknown;
	};
}

/**
 * What {@link providerContract} takes: which optional groups of cases to run,
 * each defaulting to what the provider advertises in `capabilities`, except the
 * schema evolution ones.
 */
export interface ProviderContractOptions {
	/**
	 * Run the transaction cases. Defaults to `provider.capabilities?.transactions`.
	 */
	readonly transactions?: boolean;
	/**
	 * Run the cases of `after`, which `findCursor` gives to `findMany`. Defaults
	 * to `provider.capabilities?.keyset`.
	 */
	readonly keyset?: boolean;
	/**
	 * Run the cases of `group`, which a read with `include` gives to `findMany`.
	 * Defaults to `provider.capabilities?.groups`.
	 */
	readonly groups?: boolean;
	/**
	 * Run the cases of declared indexes (`context.indexes`, `query.index`).
	 * Defaults to `provider.capabilities?.indexes`.
	 */
	readonly indexes?: boolean;
	/**
	 * Run the cases of these operators of `where`, over the entity `Accounts`
	 * with the keys `group`, `n` and `age` (integers), `name` and `expiresAt`.
	 * Defaults to `provider.capabilities?.operators`.
	 */
	readonly operators?: readonly string[];
	/**
	 * Run the cases of an expected `version` on `update`. Defaults to
	 * `provider.capabilities?.versioning`.
	 */
	readonly versioning?: boolean;
	/** Run the cases of `increment`. Defaults to `provider.capabilities?.atomic`. */
	readonly atomic?: boolean;
	/**
	 * Run the cases of `where` and `orderBy` over one language of a localized
	 * field. Their entity is named `LocalizedAccounts`, with the keys `id`, an
	 * integer `group` and two of JSON, `title` and `rank`. Defaults to
	 * `provider.capabilities?.localized`.
	 *
	 * @experimental
	 */
	readonly localized?: boolean;
	/** Run the cases of `patch`. Defaults to `provider.capabilities?.patch`. */
	readonly patch?: boolean;
	/**
	 * Run the case of a `patch` of a unique key; `false` for a provider that
	 * refuses one.
	 *
	 * @default true
	 */
	readonly patchUniqueKeys?: boolean;
	/** Run the cases of expired records. Defaults to `provider.capabilities?.expiry`. */
	readonly expiry?: boolean;
	/**
	 * Run the cases of ids the database assigns (`Serial`): `insert` without
	 * an `id` gives `{ id }`. Their entity is named `Serials`, with the keys
	 * `email` and `name` and an integer `id` the store assigns (an
	 * auto-increment, serial or identity column). Defaults to
	 * `provider.capabilities?.generatedIds`.
	 */
	readonly generatedIds?: boolean;
	/**
	 * Run the cases of scoped repositories (`context.scope`). Their entity is
	 * named `ScopedAccounts`, with the keys `tenantId`, `email` (unique in
	 * each tenant, not in the table), `name`, `visits`, `version`,
	 * `deletedAt` and `expiresAt`; the cases of `increment` and of an expected
	 * version also need `capabilities.atomic` and `capabilities.versioning`.
	 * Defaults to `provider.capabilities?.scopes`.
	 */
	readonly scopes?: boolean;
	/**
	 * Run the cases of sequences (`context.sequences`). Their entity is named
	 * `NumberedAccounts`, with the keys `tenantId`, `parentId`, `name`,
	 * `deletedAt` and an integer `number`, absent in some rows; a store with a
	 * fixed schema also needs the counters of the provider. Defaults to
	 * `provider.capabilities?.sequences`.
	 */
	readonly sequences?: boolean;
	/**
	 * Run the cases of schema evolution, through repositories and
	 * `app.migrate` over the basic methods: an old row read back upgraded,
	 * the backfill in check and apply, rows moved from a previous name.
	 * Their entities are named `Accounts` (and `One`, the
	 * previous name), with the keys of the other cases; `createdAt` and
	 * `updatedAt` are never written.
	 *
	 * @default true
	 */
	readonly schemaEvolution?: boolean;
	/**
	 * Run the schema evolution cases that store the version key
	 * (`SCHEMA_VERSION_KEY`, `"$v"`) in rows, for an entity declared with
	 * `schemaVersion`. A provider with a fixed set of columns needs one for
	 * it (or maps `context.schema.key` to its own).
	 *
	 * @default true
	 */
	readonly schemaVersionKey?: boolean;
	/**
	 * Run the cases of the migration journal (`provider.journal`): a plan
	 * is applied once recorded, by entity and checksum, only the last plan
	 * recorded for an entity counts as applied, and `app.migrate` records an
	 * applied plan and skips it on the next run. Defaults to
	 * whether the provider has a `journal`.
	 */
	readonly journal?: boolean;
	/**
	 * Run the cases of `encrypted` keys, through repositories and
	 * `app.migrate`: what is stored is never in clear, a key is replaced, a
	 * table in clear is encrypted. Their entity is named `Accounts`, with the
	 * keys of the other cases, `name` being the encrypted one.
	 *
	 * @default true
	 * @experimental
	 */
	readonly encryption?: boolean;
}

type GatedCapability =
	| "groups"
	| "versioning"
	| "atomic"
	| "patch"
	| "expiry"
	| "generatedIds"
	| "scopes"
	| "sequences";

type Row = Record<string, unknown>;

/** A fresh entity class with `Serial` ids and its context, named `Serials`. */
function serialContextOf(): RepositoryContext {
	class Numbered extends entityOf(
		blueprintOf((ctx) => ({ email: ctx.string, name: ctx.string })),
		{ id: Serial },
	) {}
	return {
		entity: Numbered,
		name: "Serials",
		unique: ["id", "email"],
		env: {},
	} as unknown as RepositoryContext;
}

/**
 * The context of a scoped repository over one fresh entity class, by
 * tenant; without one, as `app.migrate` gives it.
 */
function scopedContextsOf(): (tenant?: string) => RepositoryContext {
	class ScopedAccount extends entityOf(
		blueprintOf((ctx) => ({
			tenantId: ctx.string,
			email: ctx.string,
			name: ctx.string,
		})),
		{ name: "ScopedAccounts" },
	) {}
	return (tenant) =>
		({
			entity: ScopedAccount,
			name: "ScopedAccounts",
			unique: ["id", "email"],
			scope: {
				key: "tenantId",
				...(tenant === undefined ? {} : { value: tenant }),
			},
			env: {},
		}) as unknown as RepositoryContext;
}

/**
 * The contexts of an entity whose `number` is counted per `parentId`: of a
 * plain repository, of one scoped to a tenant, and of one that declares no
 * sequence yet, over the same rows.
 */
function numberedContextsOf() {
	class NumberedAccount extends entityOf(
		blueprintOf((ctx) => ({
			tenantId: ctx.string,
			parentId: ctx.string,
			name: ctx.string,
			number: ctx.sequence({ per: "parentId" }),
		})),
		{ name: "NumberedAccounts" },
	) {}
	const before = {
		entity: NumberedAccount,
		name: "NumberedAccounts",
		unique: ["id"],
		env: {},
	} as unknown as RepositoryContext;
	const plain: RepositoryContext = {
		...before,
		sequences: { number: { per: "parentId" } },
	};
	return {
		before,
		plain,
		scoped: (value: string): RepositoryContext => ({
			...plain,
			scope: { key: "tenantId", value },
		}),
	};
}

/** A fresh entity class (providers may key tables by it) and its context. */
function contextOf(name = "Accounts"): RepositoryContext {
	class Account extends entityOf(
		blueprintOf((ctx) => ({ email: ctx.string, name: ctx.string })),
	) {}
	return {
		entity: Account,
		name,
		unique: ["id", "email"],
		env: {},
	} as unknown as RepositoryContext;
}

let sequence = 0;
function row(overrides: Row = {}): Row {
	sequence += 1;
	const id = `id-${String(sequence).padStart(4, "0")}`;
	return { id, email: `${id}@example.com`, name: id, ...overrides };
}

/** A row whose id an entity accepts (a UUID v7), ascending as they are made. */
function evolvedRow(overrides: Row = {}): Row {
	sequence += 1;
	const id = `0190a1b2-c3d4-7e5f-8a9b-${String(sequence).padStart(12, "0")}`;
	return { ...row(), id, email: `${sequence}@example.com`, ...overrides };
}

async function failure(promise: Promise<unknown>): Promise<unknown> {
	try {
		await promise;
	} catch (error) {
		return error;
	}
	return undefined;
}

const ids = (rows: readonly RepositoryData[]) => rows.map((r) => r.id);

/** The `increment` of a provider that advertises `capabilities.atomic`. */
function increment(
	provider: IRepositoryProvider,
): NonNullable<IRepositoryProvider["increment"]> {
	if (!provider.increment) {
		throw new Error("the provider advertises atomic but has no increment");
	}
	return provider.increment.bind(provider);
}

/**
 * Registers the behavior every `IRepositoryProvider` v2 must have. Pass the
 * `describe`, `it` and `expect` of your runner and a factory of fresh, empty
 * providers (called once per case).
 */
export function providerContract(
	runner: ContractRunner,
	makeProvider: () => IRepositoryProvider | Promise<IRepositoryProvider>,
	options: ProviderContractOptions = {},
): void {
	const { describe, it, expect } = runner;

	async function fixture() {
		const provider = await makeProvider();
		const context = contextOf();
		const seed = async (...rows: Row[]) => {
			for (const data of rows) await provider.insert(context, data);
		};
		return { provider, context, seed };
	}

	/** An `it` that only runs when the provider has `capability`. */
	const gated =
		(capability: GatedCapability) =>
		(name: string, body: () => Promise<void>) =>
			it(name, async () => {
				const enabled =
					options[capability] ??
					(await makeProvider()).capabilities?.[capability];
				if (enabled === true) await body();
			});

	describe("provider contract", () => {
		describe("writes and reads", () => {
			it("inserts and finds by id, empty provider counts zero", async () => {
				const { provider, context } = await fixture();
				expect(await provider.count(context)).toBe(0);
				expect(await provider.findOne(context)).toBe(undefined);
				expect(await provider.findMany(context)).toEqual([]);
				const data = row({ age: 30 });
				await provider.insert(context, data);
				expect(await provider.count(context)).toBe(1);
				expect(
					await provider.findOne(context, { where: { id: data.id } }),
				).toEqual(data);
				expect(await provider.findMany(context)).toEqual([data]);
			});

			it("findOne is undefined when nothing matches", async () => {
				const { provider, context, seed } = await fixture();
				await seed(row());
				expect(
					await provider.findOne(context, { where: { id: "missing" } }),
				).toBe(undefined);
				expect(
					await provider.findMany(context, { where: { id: "missing" } }),
				).toEqual([]);
			});

			it("update replaces the stored value", async () => {
				const { provider, context, seed } = await fixture();
				const data = row({ name: "Ana" });
				await seed(data);
				await provider.update(context, { ...data, name: "Bia" });
				expect(
					await provider.findOne(context, { where: { id: data.id } }),
				).toEqual({ ...data, name: "Bia" });
				expect(await provider.count(context)).toBe(1);
			});

			it("gives a JSON value back as it was stored, a text that looks like JSON included", async () => {
				for (const address of [
					"7",
					"1e3",
					"true",
					"null",
					"123456789012345678901",
					'{"city":"Rio"}',
					'"quoted"',
					"",
					7,
					true,
					{ city: "7", list: ["null", 1, null, { zip: "1e3" }] },
				]) {
					const { provider, context, seed } = await fixture();
					const data = row({ address });
					await seed(data);
					const where = { id: data.id };
					expect(await provider.findOne(context, { where })).toEqual(data);
					const [read] = await provider.findMany(context);
					expect(read).toEqual(data);
					// The whole row written as it was read.
					await provider.update(context, { ...read, name: "changed" } as Row);
					expect(await provider.findOne(context, { where })).toEqual({
						...data,
						name: "changed",
					});
				}
			});

			it("remove deletes the row", async () => {
				const { provider, context, seed } = await fixture();
				const [a, b] = [row(), row()];
				await seed(a, b);
				await provider.remove(context, a.id as string);
				expect(ids(await provider.findMany(context))).toEqual([b.id]);
				expect(await provider.count(context)).toBe(1);
			});

			it("update and remove of an unknown id throw RepositoryEntityNotFound", async () => {
				const { provider, context, seed } = await fixture();
				await seed(row());
				const updated = await failure(provider.update(context, row()));
				expect(updated instanceof RepositoryEntityNotFound).toBe(true);
				const removed = await failure(provider.remove(context, "missing"));
				expect(removed instanceof RepositoryEntityNotFound).toBe(true);
				expect(await provider.count(context)).toBe(1);
			});

			it("keeps tables of different contexts apart", async () => {
				const provider = await makeProvider();
				const [one, two] = [contextOf("One"), contextOf("Two")];
				await provider.insert(one, row());
				expect(await provider.count(one)).toBe(1);
				expect(await provider.count(two)).toBe(0);
			});
		});

		describe("unique keys", () => {
			it("insert throws RepositoryUniqueViolation for a repeated id", async () => {
				const { provider, context, seed } = await fixture();
				const data = row();
				await seed(data);
				const error = await failure(
					provider.insert(context, { ...row(), id: data.id }),
				);
				expect(error instanceof RepositoryUniqueViolation).toBe(true);
				expect((error as { details: { key: string } }).details.key).toBe("id");
				expect(await provider.count(context)).toBe(1);
			});

			it("insert throws for a repeated unique key", async () => {
				const { provider, context, seed } = await fixture();
				await seed(row({ email: "a@example.com" }));
				const error = await failure(
					provider.insert(context, row({ email: "a@example.com" })),
				);
				expect(error instanceof RepositoryUniqueViolation).toBe(true);
				expect((error as { details: { key: string } }).details.key).toBe(
					"email",
				);
				expect(await provider.count(context)).toBe(1);
			});

			it("update throws when taking the unique value of another row", async () => {
				const { provider, context, seed } = await fixture();
				const [a, b] = [row({ email: "a@example.com" }), row()];
				await seed(a, b);
				const error = await failure(
					provider.update(context, { ...b, email: "a@example.com" }),
				);
				expect(error instanceof RepositoryUniqueViolation).toBe(true);
				expect((error as { details: { key: string } }).details.key).toBe(
					"email",
				);
				expect(
					await provider.findOne(context, { where: { id: b.id } }),
				).toEqual(b);
			});

			it("update may keep the unique values of its own row", async () => {
				const { provider, context, seed } = await fixture();
				const data = row({ email: "a@example.com" });
				await seed(data);
				await provider.update(context, { ...data, name: "Other" });
				expect(
					await provider.findOne(context, { where: { id: data.id } }),
				).toEqual({ ...data, name: "Other" });
			});

			it("update clears a value that is left out", async () => {
				const { provider, context, seed } = await fixture();
				const data = row({ deletedAt: "2024-01-01T00:00:00.000Z" });
				await seed(data);
				const { deletedAt: _deletedAt, ...alive } = data;
				await provider.update(context, alive);
				expect(
					await provider.findOne(context, { where: { id: data.id } }),
				).toEqual(alive);
			});

			it("soft-deleted rows keep occupying unique values", async () => {
				const { provider, context, seed } = await fixture();
				await seed(
					row({
						email: "a@example.com",
						deletedAt: "2024-01-01T00:00:00.000Z",
					}),
				);
				const inserted = await failure(
					provider.insert(context, row({ email: "a@example.com" })),
				);
				expect(inserted instanceof RepositoryUniqueViolation).toBe(true);
				const other = row();
				await seed(other);
				const updated = await failure(
					provider.update(context, { ...other, email: "a@example.com" }),
				);
				expect(updated instanceof RepositoryUniqueViolation).toBe(true);
			});
		});

		describe("where", () => {
			it("matches scalars by equality", async () => {
				const { provider, context, seed } = await fixture();
				const [a, b, c] = [
					row({ age: 20, name: "Ana", active: true }),
					row({ age: 30, name: "Bia", active: false }),
					row({ age: 30, name: "Cy", active: true }),
				];
				await seed(a, b, c);
				const find = (where: Row) => provider.findMany(context, { where });
				expect(ids(await find({ age: 30 }))).toEqual([b.id, c.id]);
				expect(ids(await find({ name: "Ana" }))).toEqual([a.id]);
				expect(ids(await find({ active: false }))).toEqual([b.id]);
				expect(ids(await find({ age: 31 }))).toEqual([]);
				expect(ids(await find({}))).toEqual([a.id, b.id, c.id]);
			});

			it("matches structured values by structure", async () => {
				const { provider, context, seed } = await fixture();
				const [a, b] = [
					row({ address: { city: "Rio", zip: "1" }, tags: ["x", "y"] }),
					row({ address: { city: "Rio", zip: "2" }, tags: ["y", "x"] }),
				];
				await seed(a, b);
				const find = (where: Row) => provider.findMany(context, { where });
				expect(ids(await find({ address: { city: "Rio", zip: "1" } }))).toEqual(
					[a.id],
				);
				expect(ids(await find({ address: { city: "Rio" } }))).toEqual([]);
				expect(ids(await find({ tags: ["y", "x"] }))).toEqual([b.id]);
				expect(ids(await find({ tags: ["x"] }))).toEqual([]);
			});

			it("matches membership with in", async () => {
				const { provider, context, seed } = await fixture();
				const [a, b, c] = [row({ age: 1 }), row({ age: 2 }), row({ age: 3 })];
				await seed(a, b, c);
				const find = (where: Row) => provider.findMany(context, { where });
				expect(ids(await find({ age: { in: [1, 3] } }))).toEqual([a.id, c.id]);
				expect(ids(await find({ id: { in: [b.id, "missing"] } }))).toEqual([
					b.id,
				]);
				expect(ids(await find({ age: { in: [] } }))).toEqual([]);
				expect(
					await provider.count(context, { where: { age: { in: [] } } }),
				).toBe(0);
				expect(
					await provider.findOne(context, { where: { age: { in: [] } } }),
				).toBe(undefined);
			});

			it("SEC-46: a missing value (undefined or null) matches no row, also inside in", async () => {
				const { provider, context, seed } = await fixture();
				const [a, b] = [row({ age: 20 }), row({ name: "Bia" })];
				await seed(a, b);
				for (const missing of [undefined, null]) {
					const where = { age: missing };
					expect(ids(await provider.findMany(context, { where }))).toEqual([]);
					expect(await provider.findOne(context, { where })).toBe(undefined);
					expect(await provider.count(context, { where })).toBe(0);
					expect(
						ids(
							await provider.findMany(context, {
								where: { age: { in: [missing] } },
							}),
						),
					).toEqual([]);
					expect(
						ids(
							await provider.findMany(context, {
								where: { age: { in: [missing, 20] } },
							}),
						),
					).toEqual([a.id]);
				}
			});

			it("ANDs conditions on several keys", async () => {
				const { provider, context, seed } = await fixture();
				const [a, b, c] = [
					row({ age: 30, name: "Ana" }),
					row({ age: 30, name: "Bia" }),
					row({ age: 20, name: "Bia" }),
				];
				await seed(a, b, c);
				const find = (where: Row) => provider.findMany(context, { where });
				expect(ids(await find({ age: 30, name: "Bia" }))).toEqual([b.id]);
				expect(
					ids(await find({ age: { in: [20, 30] }, name: { in: ["Bia"] } })),
				).toEqual([b.id, c.id]);
				expect(ids(await find({ age: 20, name: "Ana" }))).toEqual([]);
			});
		});

		describe("orderBy", () => {
			const order = async (
				rows: Row[],
				orderBy: RepositoryQuery["orderBy"],
			) => {
				const { provider, context, seed } = await fixture();
				await seed(...rows);
				return ids(await provider.findMany(context, { orderBy }));
			};

			it("is ascending by default and descending on request", async () => {
				const [a, b, c] = [row({ age: 2 }), row({ age: 3 }), row({ age: 1 })];
				expect(await order([a, b, c], [{ key: "age" }])).toEqual([
					c.id,
					a.id,
					b.id,
				]);
				expect(
					await order([a, b, c], [{ key: "age", direction: "asc" }]),
				).toEqual([c.id, a.id, b.id]);
				expect(
					await order([a, b, c], [{ key: "age", direction: "desc" }]),
				).toEqual([b.id, a.id, c.id]);
			});

			it("sorts numbers numerically", async () => {
				const [a, b, c] = [
					row({ age: 10 }),
					row({ age: 9 }),
					row({ age: 100 }),
				];
				expect(await order([a, b, c], [{ key: "age" }])).toEqual([
					b.id,
					a.id,
					c.id,
				]);
			});

			it("sorts strings by code point", async () => {
				const [lower, upper, wide, emoji] = [
					row({ name: "a" }),
					row({ name: "Z" }),
					row({ name: "ｚ" }),
					row({ name: "\u{1F600}" }),
				];
				expect(
					await order([emoji, lower, wide, upper], [{ key: "name" }]),
				).toEqual([upper.id, lower.id, wide.id, emoji.id]);
			});

			it("puts missing values first when ascending and last when descending", async () => {
				const [a, b, c] = [row({ age: 2 }), row(), row({ age: 1 })];
				expect(await order([a, b, c], [{ key: "age" }])).toEqual([
					b.id,
					c.id,
					a.id,
				]);
				expect(
					await order([a, b, c], [{ key: "age", direction: "desc" }]),
				).toEqual([a.id, c.id, b.id]);
			});

			it("keeps the insertion order of ties", async () => {
				const [a, b, c, d] = [
					row({ group: 1 }),
					row({ group: 0 }),
					row({ group: 1 }),
					row({ group: 0 }),
				];
				expect(await order([a, b, c, d], [{ key: "group" }])).toEqual([
					b.id,
					d.id,
					a.id,
					c.id,
				]);
				expect(
					await order([a, b, c, d], [{ key: "group", direction: "desc" }]),
				).toEqual([a.id, c.id, b.id, d.id]);
			});

			it("sorts by several keys in turn", async () => {
				const [a, b, c, d] = [
					row({ group: 1, name: "b" }),
					row({ group: 0, name: "z" }),
					row({ group: 1, name: "a" }),
					row({ group: 0, name: "y" }),
				];
				expect(
					await order(
						[a, b, c, d],
						[{ key: "group" }, { key: "name", direction: "desc" }],
					),
				).toEqual([b.id, d.id, a.id, c.id]);
				expect(
					await order(
						[a, b, c, d],
						[{ key: "group", direction: "desc" }, { key: "name" }],
					),
				).toEqual([c.id, a.id, d.id, b.id]);
			});
		});

		describe("limit and offset", () => {
			const seeded = async () => {
				const f = await fixture();
				const rows = [1, 2, 3, 4, 5].map((n) => row({ n }));
				await f.seed(...rows);
				return { ...f, rows };
			};
			const byN = [{ key: "n" }] as const;

			it("limit takes the first rows, offset skips rows before it", async () => {
				const { provider, context, rows } = await seeded();
				const find = (limit?: number, offset?: number) =>
					provider.findMany(context, { orderBy: byN, limit, offset }).then(ids);
				expect(await find(2)).toEqual([rows[0]?.id, rows[1]?.id]);
				expect(await find(undefined, 3)).toEqual([rows[3]?.id, rows[4]?.id]);
				expect(await find(2, 1)).toEqual([rows[1]?.id, rows[2]?.id]);
				expect(await find(10, 4)).toEqual([rows[4]?.id]);
				expect(await find(2, 5)).toEqual([]);
			});

			it("limit 0 returns nothing", async () => {
				const { provider, context } = await seeded();
				expect(await provider.findMany(context, { limit: 0 })).toEqual([]);
				expect(await provider.findOne(context, { limit: 0 })).toBe(undefined);
			});

			it("findOne returns the first row after the offset", async () => {
				const { provider, context, rows } = await seeded();
				expect(
					(await provider.findOne(context, { orderBy: byN, offset: 2 }))?.id,
				).toBe(rows[2]?.id);
				expect(
					await provider.findOne(context, { orderBy: byN, offset: 5 }),
				).toBe(undefined);
			});

			it("count ignores order, limit and offset", async () => {
				const { provider, context } = await seeded();
				expect(
					await provider.count(context, {
						orderBy: [{ key: "n", direction: "desc" }],
						limit: 1,
						offset: 3,
					}),
				).toBe(5);
				expect(
					await provider.count(context, {
						where: { n: { in: [1, 2] } },
						limit: 0,
						offset: 9,
					}),
				).toBe(2);
			});
		});

		describe("withDeleted", () => {
			const deletedAt = "2024-01-01T00:00:00.000Z";
			const seeded = async () => {
				const f = await fixture();
				const [live, gone] = [row({ n: 1 }), row({ n: 2, deletedAt })];
				await f.seed(live, gone);
				return { ...f, live, gone };
			};

			it("excludes deleted rows by default", async () => {
				const { provider, context, live, gone } = await seeded();
				expect(ids(await provider.findMany(context))).toEqual([live.id]);
				expect(
					ids(await provider.findMany(context, { withDeleted: false })),
				).toEqual([live.id]);
				expect(await provider.count(context)).toBe(1);
				expect(
					await provider.findOne(context, { where: { id: gone.id } }),
				).toBe(undefined);
			});

			it("includes them with withDeleted", async () => {
				const { provider, context, live, gone } = await seeded();
				const query = { withDeleted: true };
				expect(ids(await provider.findMany(context, query))).toEqual([
					live.id,
					gone.id,
				]);
				expect(await provider.count(context, query)).toBe(2);
				expect(
					await provider.findOne(context, {
						where: { id: gone.id },
						withDeleted: true,
					}),
				).toEqual(gone);
			});
		});

		describe("copies", () => {
			it("does not share data with the caller on write", async () => {
				const { provider, context } = await fixture();
				const data = row({ address: { city: "Rio" }, tags: ["x"] });
				await provider.insert(context, data);
				(data.address as Row).city = "SP";
				(data.tags as string[]).push("y");
				const stored = await provider.findOne(context, {
					where: { id: data.id },
				});
				expect(stored?.address).toEqual({ city: "Rio" });
				expect(stored?.tags).toEqual(["x"]);
			});

			it("does not share data with the caller on read", async () => {
				const { provider, context, seed } = await fixture();
				const data = row({ address: { city: "Rio" }, tags: ["x"] });
				await seed(data);
				const one = (await provider.findOne(context, {
					where: { id: data.id },
				})) as Row;
				(one.address as Row).city = "SP";
				one.name = "changed";
				const many = await provider.findMany(context);
				((many[0] as Row).tags as string[]).push("y");
				const stored = await provider.findOne(context, {
					where: { id: data.id },
				});
				expect(stored).toEqual(data);
			});
		});

		describe("groups", () => {
			const groups = gated("groups");
			const seeded = async () => {
				const f = await fixture();
				const [a, b, c, d, e] = [
					row({ group: 1, n: 1, name: "a" }),
					row({ group: 1, n: 3, name: "b" }),
					row({ group: 1, n: 2, name: "c" }),
					row({ group: 2, n: 5, name: "d" }),
					row({ group: 3, n: 6, name: "e" }),
				] as [Row, Row, Row, Row, Row];
				await f.seed(a, b, c, d, e);
				const find = (query: ProviderQuery) =>
					f.provider.findMany(f.context, {
						where: { group: { in: [1, 2, 9] } },
						...query,
					});
				return { ...f, a, b, c, d, find };
			};

			groups("gives at most limit rows of each value, in order", async () => {
				const { find, a, b, c, d } = await seeded();
				const orderBy = [{ key: "n", direction: "desc" }] as const;
				const of = async (limit: number) =>
					ids(await find({ orderBy, group: { key: "group", limit } }));
				expect(await of(2)).toEqual([d.id, b.id, c.id]);
				expect(await of(1)).toEqual([d.id, b.id]);
				expect(await of(9)).toEqual([d.id, b.id, c.id, a.id]);
				expect(await of(0)).toEqual([]);
			});

			groups("limits after where and without deleted rows", async () => {
				const { provider, context, find, a, b, c, d } = await seeded();
				await provider.update(context, {
					...b,
					deletedAt: "2026-01-01T00:00:00.000Z",
				});
				const orderBy = [{ key: "n", direction: "desc" }] as const;
				const group = { key: "group", limit: 1 };
				expect(ids(await find({ orderBy, group }))).toEqual([d.id, c.id]);
				expect(ids(await find({ orderBy, group, withDeleted: true }))).toEqual([
					d.id,
					b.id,
				]);
				const where = { group: { in: [1, 2] }, name: "a" };
				expect(ids(await find({ orderBy, group, where }))).toEqual([a.id]);
			});

			groups("counts the rows of each value that has any", async () => {
				const { find } = await seeded();
				const counted = await find({ group: { key: "group", count: true } });
				expect(
					[...counted].sort((x, y) => Number(x.group) - Number(y.group)),
				).toEqual([
					{ group: 1, count: 3 },
					{ group: 2, count: 1 },
				]);
			});
		});

		describe("keyset", () => {
			const keyset = (name: string, body: () => Promise<void>) =>
				it(name, async () => {
					const enabled =
						options.keyset ?? (await makeProvider()).capabilities?.keyset;
					if (enabled === true) await body();
				});
			const seeded = async () => {
				const f = await fixture();
				// By id: a, b, c, d, e, f; `n` is missing on b and e, tied on c and d.
				const [a, b, c, d, e, g] = [
					row({ n: 1, group: 1, name: "Gil" }),
					row({ group: 1, name: "Érico" }),
					row({ n: 2, group: 2, name: "Ana" }),
					row({ n: 2, group: 1, name: "ana" }),
					row({ group: 2, name: "Bia" }),
					row({ n: 3, group: 2, name: "Zoe" }),
				] as [Row, Row, Row, Row, Row, Row];
				await f.seed(a, b, c, d, e, g);
				const find = (query: ProviderQuery) =>
					f.provider.findMany(f.context, query).then(ids);
				return { ...f, a, b, c, d, e, g, find };
			};
			const by = (key: string, direction: "asc" | "desc" = "asc") =>
				[{ key, direction }, { key: "id" }] as const;

			keyset(
				"gives the rows strictly after the position, ascending",
				async () => {
					const { find, a, c, d, g } = await seeded();
					const orderBy = by("n");
					expect(await find({ orderBy, after: [1, a.id] })).toEqual([
						c.id,
						d.id,
						g.id,
					]);
					// Between two rows tied on the first key, the next key decides.
					expect(await find({ orderBy, after: [2, c.id] })).toEqual([
						d.id,
						g.id,
					]);
					expect(await find({ orderBy, after: [3, g.id] })).toEqual([]);
				},
			);

			keyset("follows a descending order", async () => {
				const { find, a, c, d, g } = await seeded();
				const orderBy = by("n", "desc");
				expect(
					await find({
						orderBy,
						after: [3, g.id],
						where: { n: { in: [1, 2] } },
					}),
				).toEqual([c.id, d.id, a.id]);
				expect(
					await find({
						orderBy,
						after: [2, d.id],
						where: { n: { in: [1, 2] } },
					}),
				).toEqual([a.id]);
			});

			keyset(
				"missing values are first ascending and last descending",
				async () => {
					const { find, a, b, c, d, e, g } = await seeded();
					expect(
						await find({ orderBy: by("n"), after: [undefined, b.id] }),
					).toEqual([e.id, a.id, c.id, d.id, g.id]);
					expect(
						await find({ orderBy: by("n"), after: [undefined, e.id] }),
					).toEqual([a.id, c.id, d.id, g.id]);
					expect(
						await find({ orderBy: by("n", "desc"), after: [1, a.id] }),
					).toEqual([b.id, e.id]);
					expect(
						await find({ orderBy: by("n", "desc"), after: [undefined, b.id] }),
					).toEqual([e.id]);
					expect(
						await find({ orderBy: by("n", "desc"), after: [undefined, e.id] }),
					).toEqual([]);
				},
			);

			keyset("compares strings by code point", async () => {
				const { find, a, b, c, d, e, g } = await seeded();
				// Ana < Bia < Gil < Zoe < ana < Érico
				expect(
					await find({ orderBy: by("name"), after: ["Bia", e.id] }),
				).toEqual([a.id, g.id, d.id, b.id]);
				expect(
					await find({ orderBy: by("name", "desc"), after: ["ana", d.id] }),
				).toEqual([g.id, a.id, e.id, c.id]);
			});

			keyset(
				"combines with where, withDeleted and limit; count ignores it",
				async () => {
					const { provider, context, find, a, b, d } = await seeded();
					const orderBy = [{ key: "id" }] as const;
					expect(
						await find({
							orderBy,
							after: [a.id],
							where: { group: 1 },
							limit: 1,
						}),
					).toEqual([b.id]);
					expect(
						await find({ orderBy, after: [b.id], where: { group: 1 } }),
					).toEqual([d.id]);
					await provider.update(context, {
						...d,
						deletedAt: "2024-01-01T00:00:00.000Z",
					});
					expect(
						await find({ orderBy, after: [b.id], where: { group: 1 } }),
					).toEqual([]);
					expect(
						await find({
							orderBy,
							after: [b.id],
							where: { group: 1 },
							withDeleted: true,
						}),
					).toEqual([d.id]);
					expect(
						await provider.count(context, {
							orderBy,
							after: [b.id],
						} as RepositoryQuery),
					).toBe(5);
				},
			);
		});

		describe("indexes", () => {
			const indexed = (name: string, body: () => Promise<void>) =>
				it(name, async () => {
					const enabled =
						options.indexes ?? (await makeProvider()).capabilities?.indexes;
					if (enabled === true) await body();
				});
			const seeded = async () => {
				const f = await fixture();
				const context: RepositoryContext = {
					...f.context,
					indexes: {
						byGroup: { where: ["group"], orderBy: "n" },
						byName: { where: ["name"] },
					},
				};
				const rows = [
					row({ n: 3, group: 1, name: "Gil" }),
					row({ group: 1, name: "Érico" }),
					row({ n: 2, group: 2, name: "Ana" }),
					row({ n: 2, group: 1, name: "Ana" }),
					row({ n: 1, group: 1, name: "Bia" }),
					row({ n: 4, group: 2, name: "Zoe" }),
				];
				for (const data of rows) await f.provider.insert(context, data);
				await f.provider.update(context, {
					...(rows[4] as Row),
					deletedAt: "2024-01-01T00:00:00.000Z",
				});
				return { ...f, context };
			};

			indexed("an indexed query gives what the scan gives", async () => {
				const { provider, context } = await seeded();
				const queries: [string, ProviderQuery][] = [
					["byGroup", { where: { group: 1 } }],
					[
						"byGroup",
						{
							where: { group: 1 },
							orderBy: [{ key: "n" }, { key: "id" }],
						},
					],
					[
						"byGroup",
						{
							where: { group: 1, name: "Ana" },
							orderBy: [{ key: "n", direction: "desc" }, { key: "id" }],
							limit: 2,
							offset: 1,
						},
					],
					[
						"byGroup",
						{
							where: { group: 1 },
							orderBy: [{ key: "n" }, { key: "id" }],
							withDeleted: true,
						},
					],
					["byName", { where: { name: "Ana" }, orderBy: [{ key: "id" }] }],
				];
				for (const [index, query] of queries) {
					expect(
						ids(await provider.findMany(context, { ...query, index })),
					).toEqual(ids(await provider.findMany(context, query)));
					expect(
						await provider.count(context, {
							...query,
							index,
						} as RepositoryQuery),
					).toBe(await provider.count(context, query));
					expect(
						(
							await provider.findOne(context, {
								...query,
								index,
							} as RepositoryQuery)
						)?.id,
					).toBe((await provider.findOne(context, query))?.id);
				}
			});

			indexed(
				"an index on a key whose value must stay private serves its lookup and leaks nothing",
				async () => {
					const { provider, context: base } = await fixture();
					// Stands for a sensitive key: the provider knows only its name.
					const context: RepositoryContext = {
						...base,
						indexes: { byEmail: { where: ["email"] } },
					};
					const value = "private-value@example.com";
					const data = row({ email: value });
					await provider.insert(context, data);
					await provider.insert(context, row());
					const query: ProviderQuery = { where: { email: value } };
					expect(
						ids(
							await provider.findMany(context, { ...query, index: "byEmail" }),
						),
					).toEqual([data.id]);
					const error = await failure(
						provider.insert(context, row({ email: value })),
					);
					expect(error instanceof RepositoryUniqueViolation).toBe(true);
					const { message, details } = error as {
						message: string;
						details: unknown;
					};
					expect(
						JSON.stringify({ message, details, error }).includes(value),
					).toBe(false);
				},
			);
		});

		describe("operators", () => {
			const kit = {
				expect,
				it,
				makeProvider,
				row,
				failure,
				serves: (provider: IRepositoryProvider, operator: string) =>
					(
						options.operators ??
						provider.capabilities?.operators ??
						[]
					).includes(operator),
				keyset: (provider: IRepositoryProvider) =>
					(options.keyset ?? provider.capabilities?.keyset) === true,
			} satisfies Parameters<typeof rangeCases>[0];
			rangeCases(kit);
			choiceCases(kit);
			textCases(kit);
			aggregateCases(kit);
			searchCases(kit);
			localizedCases({
				...kit,
				it: (name, body) =>
					it(name, async () => {
						const enabled =
							options.localized ??
							(await makeProvider()).capabilities?.localized;
						if (enabled === true) await body();
					}),
			});
		});

		const withTransactions = async () => {
			const enabled =
				options.transactions ??
				(await makeProvider()).capabilities?.transactions;
			return enabled === true;
		};

		describe("transactions", () => {
			const transactional = (name: string, body: () => Promise<void>) =>
				it(name, async () => {
					if (!(await withTransactions())) return;
					await body();
				});

			const open = async () => {
				const f = await fixture();
				const transaction = f.provider.transaction?.bind(f.provider);
				if (!transaction) {
					throw new Error("the provider advertises transactions but has none");
				}
				return { ...f, transaction };
			};

			transactional(
				"concurrent transactions that lock one row keep a limit",
				async () => {
					const { provider, context, seed, transaction } = await open();
					if (provider.capabilities?.locks !== true) return;
					const [parent, limit] = [row({ name: "parent" }), 3];
					await seed(parent);
					const add = () =>
						transaction(async (tx) => {
							const held = await tx.findOne(context, {
								where: { id: parent.id },
								lock: true,
							});
							expect(held).toEqual(parent);
							const where = { name: "child" };
							if ((await tx.count(context, { where })) >= limit) return false;
							await tx.insert(context, row(where));
							return true;
						});
					const added = await Promise.all(Array.from({ length: 8 }, add));
					expect(added.filter((made) => made).length).toBe(limit);
					expect(
						await provider.count(context, { where: { name: "child" } }),
					).toBe(limit);
				},
			);

			transactional(
				"commits the writes when the callback resolves",
				async () => {
					const { provider, context, seed, transaction } = await open();
					const [a, b] = [row({ name: "a" }), row()];
					await seed(a);
					const result = await transaction(async (tx) => {
						await tx.insert(context, b);
						await tx.update(context, { ...a, name: "changed" });
						expect(await tx.count(context)).toBe(2);
						return "done";
					});
					expect(result).toBe("done");
					expect(ids(await provider.findMany(context))).toEqual([a.id, b.id]);
					expect(
						(await provider.findOne(context, { where: { id: a.id } }))?.name,
					).toBe("changed");
				},
			);

			transactional(
				"rolls back every write when the callback rejects",
				async () => {
					const { provider, context, seed, transaction } = await open();
					const [a, b] = [row({ name: "a" }), row()];
					await seed(a, b);
					const boom = new Error("boom");
					const error = await failure(
						transaction(async (tx) => {
							await tx.insert(context, row());
							await tx.update(context, { ...a, name: "changed" });
							await tx.remove(context, b.id as string);
							throw boom;
						}),
					);
					expect(error).toBe(boom);
					expect(await provider.findMany(context)).toEqual([a, b]);
				},
			);

			transactional("rolls back after a failed write inside", async () => {
				const { provider, context, seed, transaction } = await open();
				const a = row({ email: "a@example.com" });
				await seed(a);
				const error = await failure(
					transaction(async (tx) => {
						await tx.insert(context, row());
						await tx.insert(context, row({ email: "a@example.com" }));
					}),
				);
				expect(error instanceof RepositoryUniqueViolation).toBe(true);
				expect(await provider.findMany(context)).toEqual([a]);
			});

			transactional("does not lose writes made outside meanwhile", async () => {
				const { provider, context, transaction } = await open();
				const [inside, outside] = [row(), row()];
				let release: () => void = () => {};
				const gate = new Promise<void>((resolve) => {
					release = resolve;
				});
				let started: () => void = () => {};
				const entered = new Promise<void>((resolve) => {
					started = resolve;
				});
				const running = failure(
					transaction(async (tx) => {
						await tx.insert(context, inside);
						started();
						await gate;
						throw new Error("rollback");
					}),
				);
				await entered;
				const writing = provider.insert(context, outside);
				release();
				await running;
				await writing;
				expect(ids(await provider.findMany(context))).toEqual([outside.id]);
			});

			transactional(
				"rejects the scoped provider after the callback",
				async () => {
					const { context, transaction } = await open();
					let scoped: IRepositoryProvider | undefined;
					await transaction(async (tx) => {
						scoped = tx;
					});
					const error = await failure(
						(scoped as IRepositoryProvider).insert(context, row()),
					);
					expect(error instanceof Error).toBe(true);
					const read = await failure(
						(scoped as IRepositoryProvider).count(context),
					);
					expect(read instanceof Error).toBe(true);
				},
			);

			transactional("treats a nested transaction as a savepoint", async () => {
				const { provider, context, transaction } = await open();
				const [outer, kept, dropped] = [row(), row(), row()];
				await transaction(async (tx) => {
					expect(typeof tx.transaction).toBe("function");
					await tx.insert(context, outer);
					await tx.transaction?.(async (inner) => {
						await inner.insert(context, kept);
					});
					const error = await failure(
						tx.transaction?.(async (inner) => {
							await inner.insert(context, dropped);
							throw new Error("inner");
						}) ?? Promise.resolve(),
					);
					expect((error as Error).message).toBe("inner");
					expect(ids(await tx.findMany(context))).toEqual([outer.id, kept.id]);
				});
				expect(ids(await provider.findMany(context))).toEqual([
					outer.id,
					kept.id,
				]);
			});

			transactional(
				"rolls the outer back even if an inner one committed",
				async () => {
					const { provider, context, transaction } = await open();
					await failure(
						transaction(async (tx) => {
							await tx.transaction?.(async (inner) => {
								await inner.insert(context, row());
							});
							throw new Error("outer");
						}),
					);
					expect(await provider.count(context)).toBe(0);
				},
			);

			transactional(
				"SEC-80: a write of the scope around is kept when a nested transaction open beside it rolls back",
				async () => {
					const { provider, context, transaction } = await open();
					const [undone, beside, nested] = [row(), row(), row()];
					await transaction(async (tx) => {
						const wrote = Promise.withResolvers<void>();
						const go = Promise.withResolvers<void>();
						const failing = failure(
							tx.transaction?.(async (inner) => {
								await inner.insert(context, undone);
								wrote.resolve();
								await go.promise;
								throw new Error("inner");
							}) ?? Promise.resolve(),
						);
						await wrote.promise;
						const writing = [
							tx.insert(context, beside),
							tx.transaction?.((inner) => inner.insert(context, nested)),
						];
						// Time for a provider that does not wait to write them.
						await new Promise((resolve) => setTimeout(resolve, 10));
						go.resolve();
						expect(((await failing) as Error).message).toBe("inner");
						await Promise.all(writing);
					});
					expect(ids(await provider.findMany(context)).sort()).toEqual(
						[beside.id, nested.id].sort(),
					);
				},
			);

			transactional(
				"SEC-81: a write made outside just before a transaction that rolls back is kept",
				async () => {
					const { provider, context, transaction } = await open();
					// The transaction begins at each point of the write.
					for (let ticks = 0; ticks < 12; ticks++) {
						const outside = row();
						const writing = provider.insert(context, outside);
						for (let tick = 0; tick < ticks; tick++) await null;
						const error = await failure(
							transaction(async (tx) => {
								await tx.count(context);
								throw new Error("rollback");
							}),
						);
						expect((error as Error).message).toBe("rollback");
						await writing;
						expect(
							(
								await provider.findOne(context, {
									where: { id: outside.id },
								})
							)?.id,
						).toBe(outside.id);
					}
				},
			);
		});

		describe("versioning", () => {
			const versioned = gated("versioning");

			versioned(
				"update writes with the expected version, and throws RepositoryConcurrencyConflict with a stale one",
				async () => {
					const { provider, context, seed } = await fixture();
					const data = row({ version: 1 });
					await seed(data);
					await provider.update(
						context,
						{ ...data, name: "Bia", version: 2 },
						{ expectedVersion: 1 },
					);
					const stale = await failure(
						provider.update(
							context,
							{ ...data, name: "Caio", version: 2 },
							{ expectedVersion: 1 },
						),
					);
					expect(stale instanceof RepositoryConcurrencyConflict).toBe(true);
					const { details } = stale as {
						details: { id: unknown; expected: unknown };
					};
					expect([details.id, details.expected]).toEqual([data.id, 1]);
					expect(
						await provider.findOne(context, { where: { id: data.id } }),
					).toEqual({ ...data, name: "Bia", version: 2 });
				},
			);

			versioned(
				"two updates with the same expected version: exactly one succeeds",
				async () => {
					const { provider, context, seed } = await fixture();
					const data = row({ version: 1 });
					await seed(data);
					const results = await Promise.allSettled(
						["Bia", "Caio"].map((name) =>
							provider.update(
								context,
								{ ...data, name, version: 2 },
								{ expectedVersion: 1 },
							),
						),
					);
					const rejected = results.filter(
						(result) => result.status === "rejected",
					) as PromiseRejectedResult[];
					expect(rejected.length).toBe(1);
					expect(
						rejected[0]?.reason instanceof RepositoryConcurrencyConflict,
					).toBe(true);
					const stored = await provider.findOne(context, {
						where: { id: data.id },
					});
					expect(stored?.version).toBe(2);
				},
			);

			versioned(
				"update without an expected version ignores the stored one",
				async () => {
					const { provider, context, seed } = await fixture();
					const data = row({ version: 3 });
					await seed(data);
					await provider.update(context, { ...data, name: "Bia", version: 1 });
					expect(
						await provider.findOne(context, { where: { id: data.id } }),
					).toEqual({ ...data, name: "Bia", version: 1 });
				},
			);

			versioned(
				"a row stored without a version counts as version 1, once (#263)",
				async () => {
					const { provider, context, seed } = await fixture();
					const data = row();
					await seed(data);
					const wrong = await failure(
						provider.update(
							context,
							{ ...data, name: "Bia", version: 3 },
							{ expectedVersion: 2 },
						),
					);
					expect(wrong instanceof RepositoryConcurrencyConflict).toBe(true);
					await provider.update(
						context,
						{ ...data, name: "Bia", version: 2 },
						{ expectedVersion: 1 },
					);
					const stale = await failure(
						provider.update(
							context,
							{ ...data, name: "Caio", version: 2 },
							{ expectedVersion: 1 },
						),
					);
					expect(stale instanceof RepositoryConcurrencyConflict).toBe(true);
					expect(
						await provider.findOne(context, { where: { id: data.id } }),
					).toEqual({ ...data, name: "Bia", version: 2 });
				},
			);

			versioned(
				"two updates of a row stored without a version: exactly one succeeds (#263)",
				async () => {
					const { provider, context, seed } = await fixture();
					const data = row();
					await seed(data);
					const results = await Promise.allSettled(
						["Bia", "Caio"].map((name) =>
							provider.update(
								context,
								{ ...data, name, version: 2 },
								{ expectedVersion: 1 },
							),
						),
					);
					const rejected = results.filter(
						(result) => result.status === "rejected",
					) as PromiseRejectedResult[];
					expect(rejected.length).toBe(1);
					expect(
						rejected[0]?.reason instanceof RepositoryConcurrencyConflict,
					).toBe(true);
				},
			);

			versioned("an unknown id is still RepositoryEntityNotFound", async () => {
				const { provider, context } = await fixture();
				const error = await failure(
					provider.update(context, row({ version: 2 }), {
						expectedVersion: 1,
					}),
				);
				expect(error instanceof RepositoryEntityNotFound).toBe(true);
			});
		});

		describe("atomic", () => {
			const atomic = gated("atomic");
			const increment = (
				provider: IRepositoryProvider,
				...args: Parameters<NonNullable<IRepositoryProvider["increment"]>>
			) =>
				(provider.increment as NonNullable<typeof provider.increment>)(...args);

			atomic(
				"increment adds the deltas, stores set and gives the row",
				async () => {
					const { provider, context, seed } = await fixture();
					const data = row({ visits: 2, age: 30 });
					await seed(data);
					const stored = await increment(
						provider,
						context,
						data.id as string,
						{ visits: 3, age: -1, n: 5 },
						{ set: { name: "Bia" } },
					);
					const expected = { ...data, visits: 5, age: 29, n: 5, name: "Bia" };
					expect(stored).toEqual(expected);
					expect(
						await provider.findOne(context, { where: { id: data.id } }),
					).toEqual(expected);
				},
			);

			atomic("N concurrent increments sum to N", async () => {
				const { provider, context, seed } = await fixture();
				const data = row({ visits: 0 });
				await seed(data);
				await Promise.all(
					Array.from({ length: 25 }, () =>
						increment(provider, context, data.id as string, { visits: 1 }),
					),
				);
				const stored = await provider.findOne(context, {
					where: { id: data.id },
				});
				expect(stored?.visits).toBe(25);
			});

			atomic(
				"a missing id is RepositoryEntityNotFound without create, and inserted with it",
				async () => {
					const { provider, context } = await fixture();
					const data = row({ visits: 1 });
					const missing = await failure(
						increment(provider, context, data.id as string, { visits: 1 }),
					);
					expect(missing instanceof RepositoryEntityNotFound).toBe(true);
					expect(await provider.count(context)).toBe(0);
					const created = await increment(
						provider,
						context,
						data.id as string,
						{ visits: 1 },
						{ create: data, set: { name: "Bia" } },
					);
					expect(created).toEqual(data);
					const again = await increment(
						provider,
						context,
						data.id as string,
						{ visits: 1 },
						{ create: data },
					);
					expect(again.visits).toBe(2);
					expect(await provider.count(context)).toBe(1);
				},
			);

			atomic("concurrent increments with create lose nothing", async () => {
				const { provider, context } = await fixture();
				const data = row({ visits: 1 });
				await Promise.all(
					Array.from({ length: 10 }, () =>
						increment(
							provider,
							context,
							data.id as string,
							{ visits: 1 },
							{ create: data },
						),
					),
				);
				const stored = await provider.findOne(context, {
					where: { id: data.id },
				});
				expect(stored?.visits).toBe(10);
			});

			atomic("soft-deleted rows are not incremented", async () => {
				const { provider, context, seed } = await fixture();
				const data = row({ visits: 1, deletedAt: "2024-01-01T00:00:00.000Z" });
				await seed(data);
				const error = await failure(
					increment(provider, context, data.id as string, { visits: 1 }),
				);
				expect(error instanceof RepositoryEntityNotFound).toBe(true);
				const stored = await provider.findOne(context, {
					where: { id: data.id },
					withDeleted: true,
				});
				expect(stored?.visits).toBe(1);
			});

			atomic(
				"an increment of version makes an update with the old one conflict",
				async () => {
					const { provider, context, seed } = await fixture();
					if (
						(options.versioning ?? provider.capabilities?.versioning) !== true
					)
						return;
					const data = row({ visits: 0, version: 1 });
					await seed(data);
					const stored = await increment(provider, context, data.id as string, {
						visits: 1,
						version: 1,
					});
					expect(stored.version).toBe(2);
					const error = await failure(
						provider.update(
							context,
							{ ...data, name: "Bia", version: 2 },
							{ expectedVersion: 1 },
						),
					);
					expect(error instanceof RepositoryConcurrencyConflict).toBe(true);
					expect(
						(await provider.findOne(context, { where: { id: data.id } }))
							?.visits,
					).toBe(1);
				},
			);

			atomic(
				"an expired row counts as absent: not found, or replaced by create",
				async () => {
					const provider = await makeProvider();
					if ((options.expiry ?? provider.capabilities?.expiry) !== true)
						return;
					const now = "2026-06-01T12:00:00.000Z";
					const context = {
						...contextOf(),
						expiry: { key: "expiresAt" },
					} as RepositoryContext;
					const window = row({
						visits: 7,
						expiresAt: "2026-06-01T11:00:00.000Z",
					});
					const live = row({
						visits: 1,
						expiresAt: "2026-06-01T13:00:00.000Z",
					});
					await provider.insert(context, window);
					await provider.insert(context, live);
					const missing = await failure(
						increment(
							provider,
							context,
							window.id as string,
							{ visits: 1 },
							{
								now,
							},
						),
					);
					expect(missing instanceof RepositoryEntityNotFound).toBe(true);
					const fresh = {
						id: window.id,
						email: window.email,
						name: "fresh",
						visits: 1,
						expiresAt: "2026-06-01T13:00:00.000Z",
					};
					const created = await increment(
						provider,
						context,
						window.id as string,
						{ visits: 1 },
						{ create: fresh, set: { name: "incremented" }, now },
					);
					expect(created).toEqual(fresh);
					const again = await increment(
						provider,
						context,
						window.id as string,
						{ visits: 1 },
						{ create: fresh, set: { name: "incremented" }, now },
					);
					expect([again.visits, again.name]).toEqual([2, "incremented"]);
					const counted = await increment(
						provider,
						context,
						live.id as string,
						{ visits: 1 },
						{ create: { ...live, visits: 100 }, now },
					);
					expect(counted.visits).toBe(2);
				},
			);
		});

		describe("expiry", () => {
			const expiring = gated("expiry");
			const NOW = "2026-06-01T12:00:00.000Z";
			const seeded = async () => {
				const provider = await makeProvider();
				const context = {
					...contextOf(),
					expiry: { key: "expiresAt" },
				} as RepositoryContext;
				// By id: expired, expiring exactly now, never (no date), later.
				const [past, edge, never, future] = [
					row({ n: 1, expiresAt: "2026-05-01T00:00:00.000Z" }),
					row({ n: 2, expiresAt: NOW }),
					row({ n: 3 }),
					row({ n: 4, expiresAt: "2026-07-01T00:00:00.000Z" }),
				] as [Row, Row, Row, Row];
				for (const data of [past, edge, never, future])
					await provider.insert(context, data);
				return { provider, context, past, edge, never, future };
			};

			expiring(
				"reads leave out rows whose date is at or before now",
				async () => {
					const { provider, context, past, edge, never, future } =
						await seeded();
					const query = { now: NOW };
					expect(ids(await provider.findMany(context, query))).toEqual([
						never.id,
						future.id,
					]);
					expect(await provider.count(context, query)).toBe(2);
					expect(
						await provider.findOne(context, {
							...query,
							where: { id: past.id },
						}),
					).toBe(undefined);
					expect(
						await provider.findOne(context, {
							...query,
							where: { id: edge.id },
						}),
					).toBe(undefined);
					expect(
						(
							await provider.findOne(context, {
								...query,
								where: { id: future.id },
							})
						)?.id,
					).toBe(future.id);
					expect(
						ids(
							await provider.findMany(context, {
								...query,
								where: { id: { in: [past.id, never.id] } },
							}),
						),
					).toEqual([never.id]);
				},
			);

			expiring("a row without a date never expires", async () => {
				const { provider, context, never } = await seeded();
				const later = { now: "2999-01-01T00:00:00.000Z" };
				expect(ids(await provider.findMany(context, later))).toEqual([
					never.id,
				]);
				expect(await provider.count(context, later)).toBe(1);
			});

			expiring("withExpired gives the expired rows too", async () => {
				const { provider, context, past, edge, never, future } = await seeded();
				const query = { now: NOW, withExpired: true };
				expect(ids(await provider.findMany(context, query))).toEqual([
					past.id,
					edge.id,
					never.id,
					future.id,
				]);
				expect(await provider.count(context, query)).toBe(4);
				expect(
					(
						await provider.findOne(context, {
							...query,
							where: { id: past.id },
						})
					)?.id,
				).toBe(past.id);
			});

			expiring(
				"leaves expired rows out of a read after a position",
				async () => {
					const enabled =
						options.keyset ?? (await makeProvider()).capabilities?.keyset;
					if (enabled !== true) return;
					const { provider, context, past, edge, never, future } =
						await seeded();
					const orderBy = [{ key: "n" }, { key: "id" }] as const;
					expect(
						ids(
							await provider.findMany(context, {
								now: NOW,
								orderBy,
								after: [0, ""],
							}),
						),
					).toEqual([never.id, future.id]);
					expect(
						ids(
							await provider.findMany(context, {
								now: NOW,
								orderBy,
								after: [1, past.id],
								withExpired: true,
							}),
						),
					).toEqual([edge.id, never.id, future.id]);
				},
			);

			expiring("unique keys still count expired rows", async () => {
				const { provider, context, past } = await seeded();
				const error = await failure(
					provider.insert(context, row({ email: past.email })),
				);
				expect(error instanceof RepositoryUniqueViolation).toBe(true);
				expect((error as { details: { key: string } }).details.key).toBe(
					"email",
				);
				expect(
					await provider.count(context, { now: NOW, withExpired: true }),
				).toBe(4);
			});

			expiring("an entity that does not expire ignores now", async () => {
				const { provider, context, seed } = await fixture();
				const data = row({ expiresAt: "2000-01-01T00:00:00.000Z" });
				await seed(data);
				expect(ids(await provider.findMany(context, { now: NOW }))).toEqual([
					data.id,
				]);
				expect(await provider.count(context, { now: NOW })).toBe(1);
			});
		});

		describe("writes over many rows", () => {
			manyCases({
				expect,
				it,
				makeProvider,
				contextOf: () => contextOf(),
				scopedContextsOf,
				row,
				has: (provider, capability) =>
					(options[capability] ?? provider.capabilities?.[capability]) === true,
			});
		});

		describe("patch", () => {
			patchCases({
				expect,
				it: gated("patch"),
				makeProvider,
				contextOf: () => contextOf(),
				scopedContextsOf,
				row,
				failure,
				has: (provider, capability) =>
					(options[capability] ?? provider.capabilities?.[capability]) === true,
				uniqueKeys: options.patchUniqueKeys !== false,
			});
		});

		describe("encrypted keys", () => {
			encryptionCases({
				expect,
				it: (name, body) =>
					it(name, async () => {
						if (options.encryption !== false) await body();
					}),
				makeProvider,
				row: evolvedRow,
				failure,
			});
		});

		describe("generated ids", () => {
			const generated = gated("generatedIds");
			const numbered = async () => {
				const provider = await makeProvider();
				const context = serialContextOf();
				const insert = async (overrides: Row = {}) => {
					const { id: _, ...data } = row(overrides);
					const result = await provider.insert(context, data);
					return (result as { readonly id?: unknown } | undefined)?.id;
				};
				return { provider, context, insert };
			};

			generated(
				"an insert without an id gives the one assigned, a positive integer, increasing",
				async () => {
					const { provider, context, insert } = await numbered();
					const first = await insert({ name: "Ana" });
					const second = await insert({ name: "Bia" });
					expect(Number.isSafeInteger(first) && (first as number) > 0).toBe(
						true,
					);
					expect((second as number) > (first as number)).toBe(true);
					const found = await provider.findOne(context, {
						where: { id: second },
					});
					expect([found?.id, found?.name]).toEqual([second, "Bia"]);
					expect(await provider.count(context)).toBe(2);
				},
			);

			generated(
				"unique keys still hold, and a rejected insert stores nothing",
				async () => {
					const { provider, context, insert } = await numbered();
					await insert({ email: "ana@example.com" });
					const error = await failure(insert({ email: "ana@example.com" }));
					expect(error instanceof RepositoryUniqueViolation).toBe(true);
					expect(await provider.count(context)).toBe(1);
				},
			);

			generated("integer ids order and page by cursor", async () => {
				const { provider, context, insert } = await numbered();
				const made: unknown[] = [];
				for (let index = 0; index < 12; index++) made.push(await insert());
				const orderBy = [{ key: "id" }] as const;
				expect(ids(await provider.findMany(context, { orderBy }))).toEqual(
					made,
				);
				expect(
					ids(
						await provider.findMany(context, {
							orderBy: [{ key: "id", direction: "desc" }],
							limit: 3,
						}),
					),
				).toEqual(made.slice(-3).reverse());
			});

			generated("a cursor over integer ids compares numbers", async () => {
				const { provider, context, insert } = await numbered();
				const keyset = options.keyset ?? provider.capabilities?.keyset === true;
				if (!keyset) return;
				const made: unknown[] = [];
				for (let index = 0; index < 12; index++) made.push(await insert());
				const orderBy = [{ key: "id" }] as const;
				// 9 and 10 compare as numbers, not as text.
				expect(
					ids(
						await provider.findMany(context, {
							orderBy,
							after: [made[8]],
							limit: 2,
						}),
					),
				).toEqual(made.slice(9, 11));
			});
		});

		describe("scopes", () => {
			const scoped = gated("scopes");
			const tenants = async () => {
				const provider = await makeProvider();
				const of = scopedContextsOf();
				const [one, two, every] = [of("one"), of("two"), of()];
				const a = row({ tenantId: "one", email: "a@example.com", visits: 1 });
				const b = row({ tenantId: "two", email: "b@example.com", visits: 1 });
				await provider.insert(one, a);
				await provider.insert(two, b);
				const stored = async () =>
					provider.findMany(every, {
						orderBy: [{ key: "id" }],
						withDeleted: true,
						withExpired: true,
					});
				return { provider, one, two, every, a, b, stored };
			};
			/** Expects `write` to throw `TenantMismatch` and to change nothing. */
			const refused = async (
				{ stored }: Awaited<ReturnType<typeof tenants>>,
				write: () => Promise<unknown>,
			) => {
				const before = await stored();
				const error = await failure(write());
				expect(error instanceof TenantMismatch).toBe(true);
				expect(await stored()).toEqual(before);
			};

			scoped("a unique value is free in another tenant", async () => {
				const { provider, two, a, b, stored } = await tenants();
				const same = row({ tenantId: "two", email: a.email });
				await provider.insert(two, same);
				expect(ids(await stored())).toEqual([a.id, b.id, same.id]);
				const where = { tenantId: "two", email: a.email };
				expect((await provider.findOne(two, { where }))?.id).toBe(same.id);
				expect(await provider.count(two, { where })).toBe(1);
			});

			scoped("a unique value is taken in its own tenant", async () => {
				const { provider, one, two, a, b, stored } = await tenants();
				const repeated = await failure(
					provider.insert(one, row({ tenantId: "one", email: a.email })),
				);
				expect(repeated instanceof RepositoryUniqueViolation).toBe(true);
				expect((repeated as { details: { key: string } }).details.key).toBe(
					"email",
				);
				const c = row({ tenantId: "two" });
				await provider.insert(two, c);
				const taken = await failure(
					provider.update(two, { ...c, email: b.email }),
				);
				expect(taken instanceof RepositoryUniqueViolation).toBe(true);
				// Free in "two", as only "one" holds it.
				await provider.update(two, { ...c, email: a.email });
				expect(ids(await stored())).toEqual([a.id, b.id, c.id]);
			});

			scoped("concurrent inserts keep one value in each tenant", async () => {
				const { provider, one, two } = await tenants();
				const insert = (context: RepositoryContext, tenantId: string) =>
					failure(
						provider.insert(context, row({ tenantId, email: "c@example.com" })),
					);
				const errors = await Promise.all([
					insert(one, "one"),
					insert(one, "one"),
					insert(two, "two"),
					insert(two, "two"),
				]);
				expect(errors.filter((error) => error === undefined).length).toBe(2);
				expect(
					errors.filter((error) => error instanceof RepositoryUniqueViolation)
						.length,
				).toBe(2);
			});

			scoped("an id is unique in every tenant", async () => {
				const { provider, two, a } = await tenants();
				const error = await failure(
					provider.insert(two, { ...row({ tenantId: "two" }), id: a.id }),
				);
				expect(error instanceof RepositoryUniqueViolation).toBe(true);
				expect((error as { details: { key: string } }).details.key).toBe("id");
			});

			scoped("update refuses the row of another tenant", async () => {
				const kit = await tenants();
				const { provider, one, b } = kit;
				await refused(kit, () => provider.update(one, { ...b, name: "taken" }));
				// Nor a value that says the row is of the tenant of the call.
				await refused(kit, () =>
					provider.update(one, { ...b, tenantId: "one" }),
				);
			});

			scoped("remove refuses the row of another tenant", async () => {
				const kit = await tenants();
				const { provider, one, two, a, b, stored } = kit;
				await refused(kit, () => provider.remove(one, b.id as string));
				await provider.remove(two, b.id as string);
				expect(ids(await stored())).toEqual([a.id]);
			});

			scoped(
				"writes of its own tenant, and of a missing id, are as ever",
				async () => {
					const { provider, one, a } = await tenants();
					await provider.update(one, { ...a, name: "changed" });
					expect(
						(await provider.findOne(one, { where: { id: a.id } }))?.name,
					).toBe("changed");
					for (const write of [
						() => provider.update(one, row({ tenantId: "one" })),
						() => provider.remove(one, "missing"),
					]) {
						expect(
							(await failure(write())) instanceof RepositoryEntityNotFound,
						).toBe(true);
					}
				},
			);

			scoped("a read is narrowed by its where alone", async () => {
				// A repository reads a row to write by its id, and refuses it itself.
				const { provider, one, b } = await tenants();
				expect((await provider.findOne(one, { where: { id: b.id } }))?.id).toBe(
					b.id,
				);
				const where = { id: b.id, tenantId: "one" };
				expect(await provider.findOne(one, { where })).toBe(undefined);
				expect(await provider.findMany(one, { where })).toEqual([]);
				expect(await provider.count(one, { where })).toBe(0);
			});

			scoped("without a value, writes reach every tenant", async () => {
				const { provider, every, a, b, stored } = await tenants();
				await provider.update(every, { ...a, name: "x" });
				await provider.update(every, { ...b, name: "x" });
				expect((await stored()).map((data) => data.name)).toEqual(["x", "x"]);
				await provider.insert(
					every,
					row({ tenantId: "three", email: a.email }),
				);
				const error = await failure(
					provider.insert(every, row({ tenantId: "one", email: a.email })),
				);
				expect(error instanceof RepositoryUniqueViolation).toBe(true);
			});

			scoped(
				"a value of another type than the key is another tenant",
				async () => {
					// A database may compare "1" and 1 as equal: the provider must not.
					const provider = await makeProvider();
					const { capabilities } = provider;
					const base = scopedContextsOf()();
					const typed = (key: string, value: string | number) =>
						({
							...base,
							unique: ["id"],
							scope: { key, value },
						}) as RepositoryContext;
					const data = row({ tenantId: "1", visits: 1, version: 1 });
					const id = data.id as string;
					await provider.insert(typed("tenantId", "1"), data);
					for (const [key, value, counter] of [
						["visits", "1", "version"],
						["tenantId", 1, "visits"],
					] as const) {
						const context = typed(key, value);
						const where = { [key]: value };
						expect(await provider.findOne(context, { where })).toBe(undefined);
						expect(await provider.findMany(context, { where })).toEqual([]);
						expect(await provider.count(context, { where })).toBe(0);
						const writes = [
							() => provider.update(context, { ...data, name: "taken" }),
							() => provider.remove(context, id),
							...((options.atomic ?? capabilities?.atomic)
								? [() => increment(provider)(context, id, { [counter]: 1 })]
								: []),
						];
						for (const write of writes) {
							expect((await failure(write())) instanceof TenantMismatch).toBe(
								true,
							);
						}
					}
					const stored = await provider.findOne(typed("tenantId", "1"), {
						where: { id },
					});
					expect([stored?.name, stored?.visits, stored?.version]).toEqual([
						data.name,
						1,
						1,
					]);
				},
			);

			scoped("holds inside a transaction", async () => {
				if (!(await withTransactions())) return;
				const kit = await tenants();
				const { provider, one, a, b } = kit;
				const transaction = provider.transaction?.bind(provider);
				if (!transaction) throw new Error("the provider has no transaction");
				await refused(kit, () =>
					transaction(async (tx) => {
						await tx.update(one, { ...a, name: "changed" });
						await tx.remove(one, b.id as string);
					}),
				);
			});

			const also =
				(capability: GatedCapability) =>
				(name: string, body: () => Promise<void>) =>
					scoped(name, async () => {
						const enabled =
							options[capability] ??
							(await makeProvider()).capabilities?.[capability];
						if (enabled === true) await body();
					});

			also("versioning")(
				"another tenant's row is refused before its version is compared",
				async () => {
					const kit = await tenants();
					const { provider, one, b } = kit;
					await refused(kit, () =>
						provider.update(one, { ...b, version: 8 }, { expectedVersion: 7 }),
					);
				},
			);

			also("atomic")(
				"increment refuses the row of another tenant",
				async () => {
					const kit = await tenants();
					const { provider, one, a, b } = kit;
					const id = b.id as string;
					const create = { ...row({ tenantId: "one" }), id, visits: 1 };
					await refused(kit, () => increment(provider)(one, id, { visits: 1 }));
					await refused(kit, () =>
						increment(provider)(one, id, { visits: 1 }, { create }),
					);
					const own = await increment(provider)(one, a.id as string, {
						visits: 2,
					});
					expect(own.visits).toBe(3);
				},
			);

			also("atomic")(
				"increment refuses another tenant's row that is deleted or expired",
				async () => {
					const kit = await tenants();
					const { provider, two, b } = kit;
					const id = b.id as string;
					const past = "2024-01-01T00:00:00.000Z";
					const one: RepositoryContext = {
						...kit.one,
						expiry: { key: "expiresAt" },
					};
					for (const gone of [{ deletedAt: past }, { expiresAt: past }]) {
						await provider.update(two, { ...b, ...gone });
						const create = { ...row({ tenantId: "one" }), id, visits: 1 };
						await refused(kit, () =>
							increment(provider)(
								one,
								id,
								{ visits: 1 },
								{ create, now: "2025-01-01T00:00:00.000Z" },
							),
						);
					}
				},
			);

			also("atomic")(
				"increment creates a unique value another tenant holds",
				async () => {
					const { provider, two, a } = await tenants();
					const data = row({ tenantId: "two", email: a.email, visits: 1 });
					const { id } = data as { readonly id: string };
					expect(
						(
							await increment(provider)(
								two,
								id,
								{ visits: 1 },
								{ create: data },
							)
						).tenantId,
					).toBe("two");
				},
			);
		});

		describe("sequences", () => {
			const sequenced = gated("sequences");
			const numbered = async () => {
				const provider = await makeProvider();
				const contexts = numberedContextsOf();
				/** Inserts a row and gives the number the provider assigned. */
				const insert = async (
					overrides: Row = {},
					context = contexts.plain,
					through: IRepositoryProvider = provider,
				) => {
					const { email: _, ...data } = row({
						tenantId: "one",
						parentId: "a",
						...overrides,
					});
					const result = (await through.insert(context, data)) as
						| { readonly sequences?: Readonly<Record<string, number>> }
						| undefined;
					return result?.sequences?.number;
				};
				return { provider, ...contexts, insert };
			};
			const transactional = (provider: IRepositoryProvider) =>
				options.transactions ?? provider.capabilities?.transactions === true;

			sequenced(
				"numbers the rows of each parent from 1, and stores the number",
				async () => {
					const { provider, plain, insert } = await numbered();
					const given = [
						await insert(),
						await insert(),
						await insert({ parentId: "b" }),
						await insert({ id: "last" }),
					];
					expect(given).toEqual([1, 2, 1, 3]);
					const found = await provider.findOne(plain, {
						where: { id: "last" },
					});
					expect(found?.number).toBe(3);
				},
			);

			sequenced("concurrent inserts get consecutive numbers", async () => {
				const { insert } = await numbered();
				const given = await Promise.all(
					Array.from({ length: 12 }, (_, index) =>
						insert({ parentId: index % 2 === 0 ? "a" : "b" }),
					),
				);
				for (const parity of [0, 1]) {
					const own = given.filter((_, index) => index % 2 === parity);
					expect(own.sort((a, b) => Number(a) - Number(b))).toEqual([
						1, 2, 3, 4, 5, 6,
					]);
				}
			});

			sequenced("each tenant of a scope has its own numbers", async () => {
				const { scoped, insert } = await numbered();
				const [one, two] = [scoped("one"), scoped("two")];
				expect([
					await insert({}, one),
					await insert({}, one),
					await insert({ tenantId: "two" }, two),
					await insert({}, one),
				]).toEqual([1, 2, 1, 3]);
			});

			sequenced(
				"counted per the key of a scope, repositories with it and without share the numbers",
				async () => {
					const { plain, scoped, insert } = await numbered();
					const sequences = { number: { per: "tenantId" } };
					const all = { ...plain, sequences };
					const one = { ...scoped("one"), sequences };
					expect([
						await insert({}, one),
						await insert({}, all),
						await insert({}, one),
						await insert({ tenantId: "two" }, all),
					]).toEqual([1, 2, 3, 1]);
				},
			);

			sequenced("the number of a removed row is not given again", async () => {
				const { provider, plain, insert } = await numbered();
				await insert();
				await insert({ id: "removed" });
				await provider.remove(plain, "removed");
				expect(await insert()).toBe(3);
			});

			sequenced(
				"the first number follows the highest one stored before the sequence",
				async () => {
					const { before, insert } = await numbered();
					await insert({ number: 4 }, before);
					await insert({ number: 7, deletedAt: "2026-01-01" }, before);
					await insert({}, before);
					await insert({ number: 20, parentId: "b" }, before);
					expect(await insert()).toBe(8);
					expect(await insert({ parentId: "b" })).toBe(21);
					expect(await insert({ parentId: "c" })).toBe(1);
				},
			);

			sequenced(
				"a row that comes with a number keeps it, and the next is higher",
				async () => {
					const { insert } = await numbered();
					await insert();
					expect(await insert({ number: 5 })).toBe(5);
					expect(await insert({ number: 3 })).toBe(3);
					expect(await insert()).toBe(6);
				},
			);

			sequenced(
				"a rejected insert repeats no number, and leaves no gap with transactions",
				async () => {
					const { provider, insert } = await numbered();
					await insert({ id: "taken" });
					const error = await failure(insert({ id: "taken" }));
					expect(error instanceof RepositoryUniqueViolation).toBe(true);
					const next = await insert();
					expect(transactional(provider) ? next === 2 : Number(next) > 1).toBe(
						true,
					);
				},
			);

			sequenced("a transaction rolled back leaves no gap", async () => {
				const { provider, plain, insert } = await numbered();
				if (!transactional(provider)) return;
				await insert();
				await failure(
					(provider.transaction as NonNullable<typeof provider.transaction>)(
						async (child) => {
							expect(await insert({}, plain, child)).toBe(2);
							expect(await insert({ parentId: "b" }, plain, child)).toBe(1);
							throw new Error("rolled back");
						},
					),
				);
				expect(await insert()).toBe(2);
				expect(await insert({ parentId: "b" })).toBe(1);
			});
		});

		describe("schema evolution", () => {
			const evolving =
				(key: boolean) => (name: string, body: () => Promise<void>) =>
					it(name, async () => {
						if (options.schemaEvolution === false) return;
						if (key && options.schemaVersionKey === false) return;
						await body();
					});
			const always = evolving(false);
			const keyed = evolving(true);

			/** The context a repository of `entity` named `name` gives its provider. */
			const contextFor = (entity: object, name: string) =>
				({
					entity,
					name: `${name}Repository`,
					unique: ["id", "email"],
					indexes: {},
					env: {},
				}) as unknown as RepositoryContext;

			/** v2 of the accounts: `age` filled, `visits` renamed from `n`. */
			const accountsOf = (
				options: {
					readonly schemaVersion?: number;
					readonly previousNames?: readonly string[];
				} = {},
			) =>
				class Accounts extends entityOf(
					blueprintOf((ctx) => ({
						email: ctx.string,
						name: ctx.string,
						age: ctx.integer.with({ fill: 18 }),
						visits: ctx.integer.with({ renamedFrom: "n" }),
						active: ctx.optionalOf(ctx.boolean),
					})),
					{
						name: "Accounts",
						unique: ["email"],
						...(options.schemaVersion === undefined
							? {}
							: {
									schemaVersion: options.schemaVersion,
									upgrade: {
										2: (data) => ({ ...data, active: true }),
									},
								}),
						...(options.previousNames === undefined
							? {}
							: { previousNames: options.previousNames }),
					},
				) {};

			async function setup(entity: ReturnType<typeof accountsOf>) {
				const provider = await makeProvider();
				const Accounts = repositoryOf({
					entity,
					actions: ["findMany"],
					provider,
				});
				const app = applicationOf({
					name: "contract",
					entities: { Accounts: entity },
					repositories: { Accounts },
				} as never) as unknown as {
					migrate(options: object): Promise<{
						entities: Record<string, Record<string, unknown>>;
					}>;
				};
				const context = contextFor(entity, "Accounts");
				const old = [evolvedRow({ n: 3 }), evolvedRow({ n: 5 })];
				for (const data of old) await provider.insert(context, data);
				const read = async () =>
					(await Accounts.findMany()).map((account) => account.toJSON());
				return { provider, app, context, old, read };
			}

			always(
				"reads a row of an older shape back in the current one",
				async () => {
					const { old, read } = await setup(accountsOf());
					const [first] = await read();
					expect(first?.id).toBe(old[0]?.id);
					expect([first?.age, first?.visits]).toEqual([18, 3]);
					expect(Object.hasOwn(first ?? {}, "n")).toBe(false);
				},
			);

			keyed("reads a row of an older version through upgrade", async () => {
				const { read } = await setup(accountsOf({ schemaVersion: 2 }));
				const [first] = await read();
				expect([first?.age, first?.visits, first?.active]).toEqual([
					18,
					3,
					true,
				]);
			});

			always(
				"the backfill reports in check and rewrites in apply",
				async () => {
					const { provider, app, context, old } = await setup(accountsOf());
					const check = await app.migrate({ mode: "check", pageSize: 1 });
					expect([
						check.entities.Accounts?.scanned,
						check.entities.Accounts?.upgraded,
					]).toEqual([2, 2]);
					const untouched = await provider.findOne(context, {
						where: { id: old[0]?.id },
					});
					expect(untouched?.n).toBe(3);

					await app.migrate({ mode: "apply", pageSize: 1 });
					const stored = await provider.findOne(context, {
						where: { id: old[0]?.id },
					});
					expect([stored?.age, stored?.visits]).toEqual([18, 3]);
					expect(stored?.n ?? undefined).toBe(undefined);
					const again = await app.migrate({ mode: "check" });
					expect(again.entities.Accounts?.upToDate).toBe(2);
				},
			);

			keyed("the backfill stores the schema version", async () => {
				const { provider, app, context, old } = await setup(
					accountsOf({ schemaVersion: 2 }),
				);
				await app.migrate({ mode: "apply" });
				const stored = await provider.findOne(context, {
					where: { id: old[1]?.id },
				});
				expect([stored?.[SCHEMA_VERSION_KEY], stored?.active]).toEqual([
					2,
					true,
				]);
				const again = await app.migrate({ mode: "check" });
				expect(again.entities.Accounts?.upToDate).toBe(2);
			});

			always("the backfill moves the rows of a previous name", async () => {
				const entity = accountsOf({ previousNames: ["One"] });
				const provider = await makeProvider();
				const Accounts = repositoryOf({
					entity,
					actions: ["findMany"],
					provider,
				});
				const app = applicationOf({
					name: "contract",
					entities: { Accounts: entity },
					repositories: { Accounts },
				} as never) as unknown as {
					migrate(options: object): Promise<{
						entities: Record<string, Record<string, unknown>>;
					}>;
				};
				class One extends entityOf(
					blueprintOf((ctx) => ({ email: ctx.string, name: ctx.string })),
					{ name: "One" },
				) {}
				const previous = contextFor(One, "One");
				const current = contextFor(entity, "Accounts");
				const old = [evolvedRow({ n: 1 }), evolvedRow({ n: 2 })];
				for (const data of old) await provider.insert(previous, data);

				const check = await app.migrate({ mode: "check" });
				expect(check.entities.Accounts?.movedFromPreviousNames).toBe(2);
				expect(await provider.count(current)).toBe(0);

				await app.migrate({ mode: "apply", pageSize: 1 });
				expect(await provider.count(current)).toBe(2);
				expect(await provider.count(previous)).toBe(2);
				expect(
					(await Accounts.findMany()).map((account) => account.visits),
				).toEqual([1, 2]);

				await app.migrate({ mode: "apply", destructive: true, pageSize: 1 });
				expect(await provider.count(previous)).toBe(0);
				expect(await provider.count(current)).toBe(2);
			});

			describe("journal", () => {
				const journaled = (name: string, body: () => Promise<void>) =>
					it(name, async () => {
						const enabled =
							options.journal ??
							typeof (await makeProvider()).journal === "object";
						if (enabled) await body();
					});
				const checksum = (digit: string) => digit.repeat(64);

				journaled(
					"a plan is applied once recorded, by entity and checksum",
					async () => {
						const provider = await makeProvider();
						const journal = provider.journal as MigrationJournal;
						const plan = {
							entity: "Accounts",
							changes: [],
							destructive: false,
						};
						expect(await journal.applied("Accounts", checksum("a"))).toBe(
							false,
						);
						const entry = {
							entity: "Accounts",
							plan,
							checksum: checksum("a"),
							appliedAt: "2026-01-01T00:00:00.000Z",
						};
						await journal.record(entry);
						// Recording it again changes nothing.
						await journal.record(entry);
						expect(await journal.applied("Accounts", checksum("a"))).toBe(true);
						expect(await journal.applied("Accounts", checksum("b"))).toBe(
							false,
						);
						expect(await journal.applied("One", checksum("a"))).toBe(false);
					},
				);

				journaled(
					"only the last plan recorded for an entity counts as applied",
					async () => {
						const provider = await makeProvider();
						const journal = provider.journal as MigrationJournal;
						const entry = (digit: string, at: string) => ({
							entity: "Accounts",
							plan: { entity: "Accounts", changes: [], destructive: false },
							checksum: checksum(digit),
							appliedAt: at,
						});
						await journal.record(entry("a", "2026-01-01T00:00:00.000Z"));
						// Another plan after it: a key dropped after it was added.
						await journal.record(entry("b", "2026-01-01T00:00:00.000Z"));
						expect(await journal.applied("Accounts", checksum("b"))).toBe(true);
						expect(await journal.applied("Accounts", checksum("a"))).toBe(
							false,
						);
						// The first one again, the key added back: the last again.
						await journal.record(entry("a", "2026-01-02T00:00:00.000Z"));
						expect(await journal.applied("Accounts", checksum("a"))).toBe(true);
						expect(await journal.applied("Accounts", checksum("b"))).toBe(
							false,
						);
					},
				);

				journaled(
					"app.migrate records an applied plan and skips it on the next run",
					async () => {
						const { app } = await setup(accountsOf());
						const current = schemaLockOf(
							(app as unknown as { describe(): never }).describe(),
						);
						// A lock where a key had a description: a plan of one change
						// with nothing to apply to the store.
						const accounts = current.entities
							.Accounts as SchemaLock["entities"][string];
						const email = accounts.fields.email as { schema: object };
						const lock: SchemaLock = {
							...current,
							entities: {
								...current.entities,
								Accounts: {
									...accounts,
									fields: {
										...accounts.fields,
										email: {
											...email,
											schema: { ...email.schema, description: "old" },
										} as never,
									},
								},
							},
						};
						const first = await app.migrate({ mode: "apply", lock });
						expect(first.entities.Accounts?.alreadyApplied).toBe(false);
						const second = await app.migrate({ mode: "apply", lock });
						expect(second.entities.Accounts?.alreadyApplied).toBe(true);
						expect(second.entities.Accounts?.upgraded).toBe(0);
						const destructive = await app.migrate({
							mode: "apply",
							lock,
							destructive: true,
						});
						expect(destructive.entities.Accounts?.alreadyApplied).toBe(false);
					},
				);
			});
		});
	});
}
