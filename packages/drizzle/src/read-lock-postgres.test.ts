import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import {
	blueprintOf,
	commandOf,
	ExceptionLayers,
	entityOf,
	exceptionOf,
	RepositoryDeadlock,
	repositoryOf,
	useCaseOf,
} from "@afora/core";
import type { IRepositoryProvider } from "@afora/core/adapters";
import { SQL } from "bun";
import { drizzle } from "drizzle-orm/bun-sql";
import { drizzleProvider, drizzleTableOf } from "./index";

/**
 * Two transactions at once need a server: these cases run when
 * `AFORA_POSTGRES_URL` names one, in a schema of their own.
 */
const url = process.env.AFORA_POSTGRES_URL;
const schema = `afora_lock_test_${process.pid}`;
const LIMIT = 3;

class Owner extends entityOf(
	blueprintOf((ctx) => ({ tenantId: ctx.string, name: ctx.string })),
	{ name: "Owner", change: ["name"] },
) {}
class Space extends entityOf(
	blueprintOf((ctx) => ({ ownerId: ctx.string })),
	{
		name: "Space",
	},
) {}
const LimitReached = exceptionOf({
	layer: ExceptionLayers.UseCase,
	name: "LimitReached",
	message: "The limit was reached.",
});

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe.skipIf(url === undefined)("lock on a Postgres server", () => {
	let client: SQL;
	let provider: ReturnType<typeof drizzleProvider>;

	beforeAll(async () => {
		client = new SQL(
			url as string,
			{ max: 8, connection: { search_path: schema } } as never,
		);
		await client.unsafe(`CREATE SCHEMA ${schema}`);
		const keys = `id text PRIMARY KEY, "createdAt" text, "updatedAt" text, "deletedAt" text`;
		await client.unsafe(
			`CREATE TABLE ${schema}.owner (${keys}, "tenantId" text, name text)`,
		);
		await client.unsafe(
			`CREATE TABLE ${schema}.space (${keys}, "ownerId" text)`,
		);
		provider = drizzleProvider({
			db: drizzle({ client }),
			tables: {
				Owner: drizzleTableOf(Owner, { dialect: "postgres" }),
				Space: drizzleTableOf(Space, { dialect: "postgres" }),
			},
		});
	});
	afterAll(async () => {
		await client?.unsafe(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
		await client?.close();
	});

	const ownersOver = (over: IRepositoryProvider) =>
		repositoryOf({
			entity: Owner,
			provider: over,
			actions: ["create", "findById", "update"],
		});

	it("concurrent calls against a limit store exactly the limit, with no unique key (#606)", async () => {
		const Owners = ownersOver(provider);
		const Spaces = repositoryOf({
			entity: Space,
			provider,
			actions: ["create", "count"],
		});
		class AddSpace extends useCaseOf({
			name: "AddSpace",
			blueprint: blueprintOf((ctx) => ({ id: ctx.string })),
			response: blueprintOf(() => ({})),
			dependencies: { owners: Owners, spaces: Spaces },
			errors: [LimitReached],
			strictSteps: true,
			steps: [
				{
					find: "owners.findById",
					args: ["$input.id"],
					lock: true,
					as: "owner",
				},
				{ ensure: "exists", value: "$owner", error: LimitReached },
				{
					find: "spaces.count",
					args: [{ where: { ownerId: "$input.id" } }],
					as: "used",
				},
				{
					ensure: "lessThan",
					value: "$used",
					other: LIMIT,
					error: LimitReached,
				},
				{ build: Space, values: { ownerId: "$input.id" }, as: "space" },
				{ create: "spaces", value: "$space" },
				{ return: {} },
			],
		}) {}
		const Adding = commandOf({
			name: "Adding",
			transaction: true,
			useCases: { add: AddSpace },
		});
		const { id } = await Owners.create({ tenantId: "a", name: "Ana" });
		const calls = await Promise.allSettled(
			Array.from({ length: 24 }, () => Adding.run("add", { id })),
		);
		const refused = calls.filter((call) => call.status === "rejected");
		expect(refused).toHaveLength(24 - LIMIT);
		for (const { reason } of refused)
			expect(String(reason.message)).toBe("The limit was reached.");
		expect(await Spaces.count({ where: { ownerId: id } })).toBe(LIMIT);
	});

	/** Holds the row `id` until `release`, then writes `name` to it and commits. */
	const holding = async (id: string, name: string) => {
		const held = Promise.withResolvers<void>();
		const release = Promise.withResolvers<void>();
		const context = { entity: Owner, name: "Owner", unique: ["id"], env: {} };
		const done = provider.transaction?.(async (tx) => {
			const row = await tx.findOne(context as never, {
				where: { id },
				lock: true,
			});
			held.resolve();
			await release.promise;
			await tx.update(context as never, { ...row, name });
		});
		await held.promise;
		return { release: release.resolve, done };
	};

	const readOf = (scope?: { key: "tenantId"; context: string }) => {
		const Owners = repositoryOf({
			entity: Owner,
			provider,
			actions: ["findById"],
			...(scope === undefined ? {} : { scope }),
		} as never) as unknown as ReturnType<typeof ownersOver>;
		class Read extends useCaseOf({
			name: "Read",
			blueprint: blueprintOf((ctx) => ({ id: ctx.string })),
			context: blueprintOf((ctx) => ({ tenantId: ctx.string })),
			response: blueprintOf((ctx) => ({ name: ctx.optional.string })),
			dependencies: { owners: Owners },
		}) {
			override async execute({ owners = this.dependencies.owners } = {}) {
				const owner = await owners.findById(this.input.id, { lock: true });
				return { name: owner?.name };
			}
		}
		const Reading = commandOf({
			name: "Reading",
			transaction: true,
			context: blueprintOf((ctx) => ({ tenantId: ctx.string })),
			useCases: { read: Read },
		});
		return (id: string, tenantId: string) =>
			Reading.run("read", { id }, { context: { tenantId } });
	};

	it("waits for who holds the row, and gives it as they left it (#606)", async () => {
		const { id } = await ownersOver(provider).create({
			tenantId: "a",
			name: "before",
		});
		const { release, done } = await holding(id, "after");
		let settled = false;
		const read = readOf()(id, "a").finally(() => {
			settled = true;
		});
		await sleep(100);
		expect(settled).toBe(false);
		release();
		await done;
		expect(await read).toEqual({ name: "after" });
	});

	it("a scoped repository neither gives nor waits for a row of another tenant (#606)", async () => {
		const { id } = await ownersOver(provider).create({
			tenantId: "a",
			name: "Ana",
		});
		const { release, done } = await holding(id, "Ana");
		const read = readOf({ key: "tenantId", context: "tenantId" });
		expect(
			await Promise.race([read(id, "b"), sleep(2000).then(() => "waited")]),
		).toEqual({});
		release();
		await done;
		expect(await read(id, "a")).toEqual({ name: "Ana" });
	});

	it("two calls that lock two rows in opposite orders: one ends with RepositoryDeadlock, which retry can name (#606)", async () => {
		const Owners = ownersOver(provider);
		const made = await Promise.all(
			["one", "two"].map((name) => Owners.create({ tenantId: "a", name })),
		);
		const [one, two] = made.map(({ id }) => id) as [string, string];
		const lockBoth = (retry: boolean) => {
			/** Both calls hold their first row before either asks for its second. */
			const both = Promise.withResolvers<void>();
			let waiting = 0;
			const meet = async () => {
				if (++waiting === 2) both.resolve();
				await both.promise;
			};
			class LockBoth extends useCaseOf({
				name: "LockBoth",
				blueprint: blueprintOf((ctx) => ({ a: ctx.string, b: ctx.string })),
				response: blueprintOf(() => ({})),
				dependencies: { owners: Owners },
				steps: [
					{ find: "owners.findById", args: ["$input.a"], lock: true },
					{ run: "meet", fn: meet },
					{ find: "owners.findById", args: ["$input.b"], lock: true },
					{ return: {} },
				],
			}) {}
			class TryAgain extends useCaseOf({
				name: "TryAgain",
				blueprint: blueprintOf((ctx) => ({ a: ctx.string, b: ctx.string })),
				response: blueprintOf(() => ({})),
				dependencies: { both: LockBoth },
				steps: [
					{
						call: "both",
						input: { a: "$input.a", b: "$input.b" },
						retry: { times: 3, delay: 10, when: ["RepositoryDeadlock"] },
					},
					{ return: {} },
				],
			}) {}
			const Locking = commandOf({
				name: "Locking",
				transaction: true,
				useCases: { both: retry ? TryAgain : LockBoth },
			});
			return Promise.allSettled([
				Locking.run("both", { a: one, b: two }),
				Locking.run("both", { a: two, b: one }),
			]);
		};
		const calls = await lockBoth(false);
		expect(calls.map(({ status }) => status).sort()).toEqual([
			"fulfilled",
			"rejected",
		]);
		const refused = calls.find((call) => call.status === "rejected");
		expect(refused?.reason).toBeInstanceOf(RepositoryDeadlock);
		// The locks of the use case tried again are released first.
		expect((await lockBoth(true)).map(({ status }) => status)).toEqual([
			"fulfilled",
			"fulfilled",
		]);
	}, 20_000);
});
