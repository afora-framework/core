import { afterAll, describe, expect, test } from "bun:test";
import {
	applicationOf,
	blueprintOf,
	entityOf,
	RepositoryEntityNotFound,
	RepositoryUniqueViolation,
	repositoryOf,
	TenantMismatch,
	useCaseOf,
} from "@afora/core";
import type { RepositoryContext } from "@afora/core/adapters";
import { providerContract } from "@afora/core/testing";
import {
	DeleteCommand,
	DynamoDBDocumentClient,
	PutCommand,
	ScanCommand,
	TransactWriteCommand,
	UpdateCommand,
} from "@aws-sdk/lib-dynamodb";
import {
	markerOf,
	markersOf,
	scopedMarkersOf,
	scopedUniquePk,
	tenantOfMarkers,
	uniquePk,
} from "../src/encoding";
import { dynamoDbProvider, migrateTable } from "../src/index";
import {
	dropTables,
	endpoint,
	freshTable,
	localClient,
	miniDynamo,
} from "./support";

afterAll(dropTables);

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
/** A new context, as each call of a scoped repository gives; without a value, that of `app.migrate`. */
const scoped = (
	value?: string | number,
	more: Partial<RepositoryContext> = {},
): RepositoryContext => ({
	...base,
	...more,
	scope: { key: "tenantId", ...(value === undefined ? {} : { value }) },
});

const failure = (promise: Promise<unknown>): Promise<unknown> =>
	promise.then(
		() => undefined,
		(error: unknown) => error,
	);

/** Values whose text could pass for another value, a separator or a key. */
const HOSTILE = [
	"",
	" ",
	"null",
	null,
	0,
	1,
	"0",
	"1",
	'"1"',
	"a",
	"a#b",
	"#",
	"##",
	'a","b',
	'","',
	'"]',
	"[]",
	"a\\",
	'\\"',
	"a\u0000b",
	"a\u0001",
	"email",
	"U#AccountRepository#email",
] as const;

describe("the markers of a scoped repository", () => {
	test("no two pairs of tenant and value share a marker, whatever they hold (#352)", () => {
		const seen = new Map<string, string>();
		for (const tenant of HOSTILE)
			for (const value of HOSTILE) {
				const pair = JSON.stringify([tenant, value]);
				const at = `${scopedUniquePk(NAME, "email", { key: "t", tenant })}\u0000${markerOf(value)}`;
				expect([pair, seen.get(at)]).toEqual([pair, undefined]);
				seen.set(at, pair);
			}
		expect(seen.size).toBe(HOSTILE.length ** 2);
	});

	test("repository names, keys and tenants holding separators do not run into one another (#352)", () => {
		const parts = ["a", "a#b", "b", 'a","b', "#", ""];
		const seen = new Set<string>();
		for (const name of parts)
			for (const key of parts)
				for (const tenant of parts)
					for (const scope of parts)
						seen.add(scopedUniquePk(name, key, { key: scope, tenant }));
		expect(seen.size).toBe(parts.length ** 4);
	});

	test("none is a marker of a repository without a scope (#352)", () => {
		for (const tenant of HOSTILE)
			for (const name of [NAME, "", "#", "T#"])
				expect(
					scopedUniquePk(name, "email", { key: "t", tenant }).startsWith(
						uniquePk("", "").slice(0, 2),
					),
				).toBe(false);
	});

	test("the list of markers on an item keeps the tenant they were written for (#352)", () => {
		const data = { email: "a" };
		for (const tenant of HOSTILE)
			expect(
				tenantOfMarkers(scopedMarkersOf(data, ["email"], { key: "t", tenant })),
			).toEqual({ key: "t", tenant });
		expect(tenantOfMarkers(markersOf(data, ["email"]))).toBeUndefined();
		expect(tenantOfMarkers(undefined)).toBeUndefined();
	});
});

describe("the items written", () => {
	test("a repository without a scope writes the items of 27.1, byte by byte (#352)", async () => {
		const dynamo = miniDynamo();
		const provider = dynamoDbProvider({ table: "t", client: dynamo.client });
		const context = {
			...base,
			indexes: { byTenant: { where: ["tenantId"] } },
		} as RepositoryContext;
		await provider.insert(context, { id: "a", tenantId: "one", email: "a@x" });
		expect(JSON.stringify(dynamo.items("t"))).toBe(
			JSON.stringify([
				{
					pk: "E#AccountRepository",
					sk: "a",
					data: { id: "a", tenantId: "one", email: "a@x" },
					m: '{"email":"\\"a@x\\""}',
					gsi1pk: 'I#AccountRepository#byTenant#["one"]',
					gsi1sk: "a",
				},
				{ pk: "U#AccountRepository#email", sk: '"a@x"', id: "a" },
			]),
		);
		await provider.update(context, { id: "a", tenantId: "two", email: "b@x" });
		expect(JSON.stringify(dynamo.items("t"))).toBe(
			JSON.stringify([
				{
					pk: "E#AccountRepository",
					sk: "a",
					data: { id: "a", tenantId: "two", email: "b@x" },
					m: '{"email":"\\"b@x\\""}',
					gsi1pk: 'I#AccountRepository#byTenant#["two"]',
					gsi1sk: "a",
				},
				{ pk: "U#AccountRepository#email", sk: '"b@x"', id: "a" },
			]),
		);
		// An unchanged unique value writes the entity alone, as it did.
		const before = dynamo.commands.length;
		await provider.update(context, { id: "a", tenantId: "one", email: "b@x" });
		const [write] = dynamo.commands
			.slice(before)
			.filter((command) => command instanceof PutCommand);
		expect((write as PutCommand).input).toMatchObject({
			ConditionExpression: "attribute_exists(pk) AND #m = :m",
			ExpressionAttributeNames: { "#m": "m" },
			ExpressionAttributeValues: { ":m": '{"email":"\\"b@x\\""}' },
		});
		await provider.remove(context, "a");
		expect(dynamo.items("t")).toEqual([]);
	});

	test("a scoped repository writes its markers by tenant (#352)", async () => {
		const dynamo = miniDynamo();
		const provider = dynamoDbProvider({ table: "t", client: dynamo.client });
		await provider.insert(scoped("one"), {
			id: "a",
			tenantId: "one",
			email: "a@x",
		});
		expect(dynamo.items("t")).toEqual([
			{
				pk: "E#AccountRepository",
				sk: "a",
				data: { id: "a", tenantId: "one", email: "a@x" },
				m: '["tenantId","one",{"email":"\\"a@x\\""}]',
			},
			{
				pk: 'T#["AccountRepository","email","tenantId","one"]',
				sk: '"a@x"',
				id: "a",
			},
		]);
	});

	test("the write of a row written before the scope moves its markers (#352)", async () => {
		const dynamo = miniDynamo();
		const provider = dynamoDbProvider({ table: "t", client: dynamo.client });
		const row = { id: "a", tenantId: "one", email: "a@x" };
		await provider.insert(base, row);
		await provider.insert(base, { ...row, id: "b", email: "b@x" });
		const where = { tenantId: "one", email: "a@x" };
		await provider.update(scoped(), row);
		await provider.update(scoped(), { ...row, id: "b", email: "b@x" });
		expect((await provider.findOne(scoped("one"), { where }))?.id).toBe("a");
		expect(dynamo.get("t", uniquePk(NAME, "email"), '"a@x"')).toBeUndefined();
		await provider.remove(scoped("one"), "b");
		await provider.remove(scoped("one"), "a");
		expect(dynamo.items("t")).toEqual([]);
	});

	test("the tenant of the call is in the condition of every write of a stored row (#352)", async () => {
		const dynamo = miniDynamo();
		const provider = dynamoDbProvider({ table: "t", client: dynamo.client });
		const row = { id: "a", tenantId: "one", email: "a@x" };
		await provider.insert(scoped("one"), row);
		const from = dynamo.commands.length;
		await provider.update(scoped("one"), { ...row, visits: 1 });
		await provider.update(scoped("one"), { ...row, email: "b@x" });
		// The fake has no UpdateItem: the request is what is looked at.
		await failure(
			provider.increment?.(scoped("one"), "a", { visits: 1 }) as Promise<never>,
		);
		await provider.remove(scoped("one"), "a");
		const conditions = dynamo.commands.slice(from).flatMap((command) => {
			const ofEntity = (input: {
				Item?: { pk?: string };
				Key?: { pk?: string };
			}) => (input.Item ?? input.Key)?.pk?.startsWith("E#") === true;
			if (command instanceof TransactWriteCommand)
				return (command.input.TransactItems ?? [])
					.map((item) => item.Put ?? item.Delete)
					.filter((input) => input !== undefined && ofEntity(input as never));
			return command instanceof PutCommand ||
				command instanceof DeleteCommand ||
				command instanceof UpdateCommand
				? [command.input]
				: [];
		}) as {
			ConditionExpression: string;
			ExpressionAttributeNames: Record<string, string>;
			ExpressionAttributeValues: Record<string, unknown>;
		}[];
		expect(conditions.length).toBe(4);
		for (const condition of conditions) {
			const [name] =
				Object.entries(condition.ExpressionAttributeNames).find(
					([, key]) => key === "tenantId",
				) ?? [];
			const [, value] =
				condition.ConditionExpression.match(
					new RegExp(`#data\\.${name} = (:\\w+)`),
				) ?? [];
			expect(condition.ExpressionAttributeValues[value as string]).toBe("one");
		}
	});
});

describe("the declared indexes of a scoped repository", () => {
	test("their layout is made once, though each call has a context of its own (#352)", async () => {
		let made = 0;
		const indexes = new Proxy(
			{ byTenant: { where: ["tenantId"] } },
			{
				ownKeys(target) {
					made += 1;
					return Reflect.ownKeys(target);
				},
			},
		);
		const provider = dynamoDbProvider({
			table: "t",
			client: miniDynamo().client,
		});
		for (const id of ["a", "b", "c"])
			await provider.insert(scoped("one", { indexes }), {
				id,
				tenantId: "one",
				email: id,
			});
		expect(made).toBe(1);
	});

	test("two entities sharing the object of their indexes keep a layout each (#352)", async () => {
		class Secret extends entityOf(
			blueprintOf((ctx) => ({ tenantId: ctx.string })),
			{ name: "Secret", sensitive: ["tenantId"] },
		) {}
		const dynamo = miniDynamo();
		const provider = dynamoDbProvider({ table: "t", client: dynamo.client });
		const indexes = { byTenant: { where: ["tenantId"] } };
		const open = { ...base, unique: ["id"], indexes } as RepositoryContext;
		const hidden = { ...open, entity: Secret, name: "SecretRepository" };
		await provider.insert(open, { id: "a", tenantId: "one" });
		await provider.insert(hidden as never, { id: "a", tenantId: "one" });
		const pk = (name: string) => dynamo.get("t", `E#${name}`, "a")?.gsi1pk;
		expect(pk(NAME)).toContain('["one"]');
		expect(pk("SecretRepository")).not.toContain("one");
	});
});

/** A client and the tables it makes: the fake, and DynamoDB Local when it is there. */
const stores = [
	{
		store: "a DynamoDB in memory",
		here: true,
		make: () => {
			const { client } = miniDynamo();
			let made = 0;
			return { client, table: async () => `t${++made}` };
		},
	},
	{
		store: "DynamoDB Local",
		here: endpoint !== undefined,
		make: () => ({
			client: DynamoDBDocumentClient.from(localClient, {
				marshallOptions: { removeUndefinedValues: true },
			}),
			table: () => freshTable(),
		}),
	},
];

// DynamoDB Local runs the whole contract in src/dynamodb.test.ts.
describe("DynamoDB provider contract, in memory", () => {
	providerContract(
		{ describe, it: test, expect },
		() => dynamoDbProvider({ table: "t", client: miniDynamo().client }),
		{ patchUniqueKeys: false },
	);
});

describe.each(stores.filter(({ here }) => here))(
	"scoped repositories on $store",
	({ make }) => {
		/** A provider whose `before` runs once, right before its next write. */
		const interrupted = async () => {
			const { client, table: freshTable } = make();
			const table = await freshTable();
			const other = dynamoDbProvider({ table, client });
			// The same store, through a client whose `send` can be held.
			const db = Object.create(client) as DynamoDBDocumentClient;
			const send = client.send.bind(client) as (
				command: unknown,
			) => Promise<unknown>;
			const hook: { before?: () => Promise<unknown> } = {};
			(db as unknown as { send: typeof send }).send = async (command) => {
				const { before } = hook;
				if (
					before !== undefined &&
					(command instanceof PutCommand ||
						command instanceof DeleteCommand ||
						command instanceof TransactWriteCommand)
				) {
					hook.before = undefined;
					await before();
				}
				return send(command);
			};
			return {
				hook,
				other,
				items: () => itemsOf(client, table),
				provider: dynamoDbProvider({ table, client: db }),
			};
		};
		const itemsOf = async (client: DynamoDBDocumentClient, table: string) =>
			(
				await client.send(
					new ScanCommand({ TableName: table, ConsistentRead: true }),
				)
			).Items ?? [];

		test("concurrent writes of one unique value: one wins in each tenant (#352)", async () => {
			const { client, table: freshTable } = make();
			const table = await freshTable();
			const provider = dynamoDbProvider({ table, client });
			const tenants = ["one", "two"];
			const inserts = await Promise.all(
				tenants.flatMap((tenantId) =>
					[0, 1, 2, 3].map((n) =>
						failure(
							provider.insert(scoped(tenantId), {
								id: `${tenantId}-${n}`,
								tenantId,
								email: "same@x",
							}),
						),
					),
				),
			);
			for (const at of [0, 4]) {
				const errors = inserts.slice(at, at + 4).filter(Boolean);
				expect(errors.length).toBe(3);
				expect(
					errors.every((e) => e instanceof RepositoryUniqueViolation),
				).toBe(true);
			}
			// The same by update, from rows with values of their own.
			for (const tenantId of tenants)
				for (const n of [10, 11])
					await provider.insert(scoped(tenantId), {
						id: `${tenantId}-${n}`,
						tenantId,
						email: `${n}@x`,
					});
			const updates = await Promise.all(
				tenants.flatMap((tenantId) =>
					[10, 11].map((n) =>
						failure(
							provider.update(scoped(tenantId), {
								id: `${tenantId}-${n}`,
								tenantId,
								email: "next@x",
							}),
						),
					),
				),
			);
			expect(updates.slice(0, 2).filter(Boolean).length).toBe(1);
			expect(updates.slice(2).filter(Boolean).length).toBe(1);
			for (const tenantId of tenants)
				for (const email of ["same@x", "next@x"])
					expect(
						await provider.count(scoped(tenantId), {
							where: { tenantId, email },
						}),
					).toBe(1);
		});

		test("hostile tenants and values are kept apart, stored and found (#352)", async () => {
			const { client, table } = make();
			const provider = dynamoDbProvider({ table: await table(), client });
			// A repository without a scope beside it holds one of the same values.
			const plain = { ...base, name: "PlainRepository" };
			await provider.insert(plain, { id: "p", tenantId: "1", email: "1" });
			const values = ["", "1", 1, "a#b", "#", '","', '"1"', "a\u0000b"];
			const tenants = ["1", 1, "a#b", "a", '","', '"1"'];
			for (const [t, tenantId] of tenants.entries())
				for (const [v, email] of values.entries())
					await provider.insert(scoped(tenantId), {
						id: `${t}-${v}`,
						tenantId,
						email,
					});
			for (const [t, tenantId] of tenants.entries())
				for (const [v, email] of values.entries()) {
					const where = { tenantId, email };
					expect(
						(await provider.findMany(scoped(tenantId), { where })).map(
							(row) => row.id,
						),
					).toEqual([`${t}-${v}`]);
					expect(
						await failure(
							provider.insert(scoped(tenantId), { id: "x", tenantId, email }),
						),
					).toBeInstanceOf(RepositoryUniqueViolation);
				}
			const ids = await provider.findMany(scoped(), {
				where: { tenantId: { in: ["1", 1] }, email: { in: ["1", 1] } },
			});
			expect(ids.map((row) => row.id)).toEqual(["0-1", "0-2", "1-1", "1-2"]);
			// Over every tenant, a unique value is not a key: the rows are read.
			expect(await provider.count(scoped(), { where: { email: "#" } })).toBe(6);
			expect(
				(await provider.findMany(scoped(), { where: { email: "#" }, limit: 2 }))
					.length,
			).toBe(2);
		});

		test("a row that moves to another tenant between the read and the write is refused (#352)", async () => {
			const { hook, other, items, provider } = await interrupted();
			const row = { id: "a", tenantId: "one", email: "a@x" };
			const moved = { ...row, tenantId: "two" };
			for (const write of [
				() => provider.update(scoped("one"), { ...row, visits: 9 }),
				() => provider.update(scoped("one"), { ...row, email: "b@x" }),
				() => provider.remove(scoped("one"), "a"),
			]) {
				await other.insert(scoped("one"), row);
				hook.before = () => other.update(scoped(), moved);
				expect(await failure(write())).toBeInstanceOf(TenantMismatch);
				expect(
					(await items()).map((item) => item.data ?? item.pk).sort(),
				).toEqual(
					['T#["AccountRepository","email","tenantId","two"]', moved].sort(),
				);
				await other.remove(scoped("two"), "a");
				expect(await items()).toEqual([]);
			}
		});

		test("an expired row that moves to another tenant is not replaced by increment (#352)", async () => {
			const { hook, other, provider } = await interrupted();
			const expiry = { key: "expiresAt" };
			const one = scoped("one", { expiry });
			const row = {
				id: "a",
				tenantId: "one",
				email: "a@x",
				expiresAt: "2024-01-01T00:00:00.000Z",
			};
			const moved = { ...row, tenantId: "two" };
			await other.insert(one, row);
			hook.before = () => other.update(scoped(undefined, { expiry }), moved);
			const error = await failure(
				provider.increment?.(
					one,
					"a",
					{ visits: 1 },
					{
						now: "2025-01-01T00:00:00.000Z",
						create: { id: "a", tenantId: "one", email: "c@x", visits: 1 },
					},
				) as Promise<unknown>,
			);
			expect(error).toBeInstanceOf(TenantMismatch);
			expect(await other.findOne(one, { withExpired: true })).toEqual(moved);
		});

		test("soft-deleted and expired rows of another tenant are refused, and a missing id is not found (#352)", async () => {
			const { client, table: freshTable } = make();
			const table = await freshTable();
			const provider = dynamoDbProvider({ table, client });
			const expiry = { key: "expiresAt" };
			const past = "2024-01-01T00:00:00.000Z";
			const two = scoped("two", { expiry });
			const one = scoped("one", { expiry });
			const rows = [
				{ id: "d", tenantId: "two", email: "d", version: 3, deletedAt: past },
				{ id: "e", tenantId: "two", email: "e", version: 3, expiresAt: past },
			];
			for (const row of rows) await provider.insert(two, row);
			const before = await itemsOf(client, table);
			for (const row of rows)
				for (const write of [
					() => provider.update(one, row, { expectedVersion: 1 }),
					() => provider.remove(one, row.id),
					() => provider.increment?.(one, row.id, { visits: 1 }),
					() => provider.increment?.(one, row.id, {}),
					() =>
						provider.increment?.(
							one,
							row.id,
							{ visits: 1 },
							{ create: { ...row, tenantId: "one" } },
						),
				])
					expect(await failure(write() as Promise<unknown>)).toMatchObject({
						name: "TenantMismatch",
						details: { key: "tenantId", id: row.id },
					});
			expect(await itemsOf(client, table)).toEqual(before);
			for (const write of [
				() => provider.update(one, { id: "x", tenantId: "one", email: "x" }),
				() => provider.remove(one, "x"),
				() => provider.increment?.(one, "x", { visits: 1 }),
			])
				expect(await failure(write() as Promise<unknown>)).toBeInstanceOf(
					RepositoryEntityNotFound,
				);
		});

		test("migrateTable copies a table to the markers of a scope (#352)", async () => {
			const { client, table } = make();
			const [from, to] = [await table(), await table()];
			await dynamoDbProvider({ table: from, client }).insert(base, {
				id: "a",
				tenantId: "one",
				email: "a@x",
			});
			await migrateTable({
				client,
				from,
				to,
				contexts: [scoped()],
			});
			const target = dynamoDbProvider({ table: to, client });
			const where = { tenantId: "one", email: "a@x" };
			expect((await target.findOne(scoped("one"), { where }))?.id).toBe("a");
			await target.insert(scoped("two"), {
				id: "b",
				tenantId: "two",
				email: "a@x",
			});
		});

		test("a repository with data becomes scoped through app.migrate (#352)", async () => {
			const { client, table } = make();
			const provider = dynamoDbProvider({ table: await table(), client });
			const blueprint = blueprintOf((ctx) => ({
				projectId: ctx.string,
				slug: ctx.string,
			}));
			class Before extends entityOf(blueprint, {
				name: "Entry",
				unique: ["slug"],
			}) {}
			class Entry extends entityOf(blueprint, {
				name: "Entry",
				unique: ["slug"],
			}) {}
			await repositoryOf({
				entity: Before,
				provider,
				actions: ["create"],
			}).create({ projectId: "p1", slug: "home" });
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
					const entry = await this.dependencies.entries.findBySlug(
						this.input.slug,
					);
					return { found: entry !== undefined };
				}
			}
			const app = applicationOf({
				name: "cms",
				entities: { Entry },
				repositories: { Entries },
				useCases: { Find },
			});
			await app.migrate({ mode: "apply" });
			const find = (projectId: string) =>
				Find.run({ slug: "home" }, { context: { projectId } });
			expect((await find("p1")).found).toBe(true);
			expect((await find("p2")).found).toBe(false);
		});
	},
);
