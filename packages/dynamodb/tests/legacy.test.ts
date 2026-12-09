import { afterAll, describe, expect, test } from "bun:test";
import {
	applicationOf,
	blueprintOf,
	entityOf,
	RepositoryUniqueViolation,
	recordNameOf,
	repositoryOf,
} from "@afora/core";
import type { RepositoryContext } from "@afora/core/adapters";
import {
	DynamoDBDocumentClient,
	PutCommand,
	ScanCommand,
} from "@aws-sdk/lib-dynamodb";
import { markerOf } from "../src/encoding";
import * as pkg from "../src/index";
import { dynamoDbProvider } from "../src/index";
import {
	dropTables,
	endpoint,
	freshTable,
	localClient,
	miniDynamo,
	recordingClient,
} from "./support";

afterAll(dropTables);

/** Not exported yet: a missing export fails the tests that use it, not the file. */
const migrateTable = (
	pkg as unknown as { migrateTable: (options: never) => Promise<unknown> }
).migrateTable;

class Entry extends entityOf(
	blueprintOf((ctx) => ({ slug: ctx.string, title: ctx.string })),
	{ name: "Entry", unique: ["slug"] },
) {}

const context = {
	entity: Entry,
	name: "EntriesRepository",
	unique: ["id", "slug"],
	env: {},
} as unknown as RepositoryContext;

/** The layout of afora-cms: `E#<record name>`, markers `U#<record name>#<key>` by `String(value)`. */
const legacy = {
	entityPk: (given: RepositoryContext) => `E#${recordNameOf(given.entity)}`,
	markerSk: (value: unknown) => String(value),
};

const row = (id: string, slug: string, title = slug) => ({
	id,
	slug,
	title,
	createdAt: "2026-01-01T00:00:00.000Z",
	updatedAt: "2026-01-01T00:00:00.000Z",
});

/** The items an old provider left for `data`: the entity (`data` only, no `m`) and its marker. */
const legacyItems = (data: ReturnType<typeof row>) => [
	{ pk: "E#Entry", sk: data.id, data },
	{ pk: "U#Entry#slug", sk: data.slug, id: data.id },
];

const OLD = [row("a", "alpha"), row("b", "beta")].flatMap(legacyItems);
const keysOf = (items: readonly Record<string, unknown>[]) =>
	items.map((item) => `${item.pk} ${item.sk}`);

/** The provider with the capabilities of the legacy layout, which are not typed yet. */
const withLegacy = (client: never, table = "t") =>
	dynamoDbProvider({ table, client, legacy } as never) as ReturnType<
		typeof dynamoDbProvider
	> & {
		legacyRemaining(context: RepositoryContext): Promise<number>;
	};

const plan = { entity: "Entry", changes: [] } as never;

describe("a table written by a hand-written provider, through a DynamoDB that holds both layouts", () => {
	test("rows in the legacy layout are found by id, by unique key, by listing and by count (#261)", async () => {
		const dynamo = miniDynamo({ t: OLD });
		const provider = withLegacy(dynamo.client as never);
		expect(
			(await provider.findOne(context, { where: { id: "a" } }))?.slug,
		).toBe("alpha");
		expect(
			(await provider.findOne(context, { where: { slug: "beta" } }))?.id,
		).toBe("b");
		expect(
			(await provider.findMany(context, { orderBy: [{ key: "id" }] })).map(
				(found) => found.id,
			),
		).toEqual(["a", "b"]);
		expect(await provider.count(context)).toBe(2);
	});

	test("rows of both layouts are listed together, without duplicates (#261)", async () => {
		const dynamo = miniDynamo({ t: OLD });
		const provider = withLegacy(dynamo.client as never);
		await provider.insert(context, row("c", "gamma"));
		const found = await provider.findMany(context, {
			orderBy: [{ key: "id" }],
		});
		expect(found.map((item) => item.id)).toEqual(["a", "b", "c"]);
		expect(await provider.count(context)).toBe(3);
	});

	test("an insert writes the current keys and leaves the legacy items alone (#261)", async () => {
		const dynamo = miniDynamo({ t: OLD });
		const provider = withLegacy(dynamo.client as never);
		await provider.insert(context, row("c", "gamma"));
		expect(keysOf(dynamo.items("t"))).toEqual(
			expect.arrayContaining([
				"E#EntriesRepository c",
				`U#EntriesRepository#slug ${markerOf("gamma")}`,
				"E#Entry a",
				"U#Entry#slug alpha",
			]),
		);
	});

	test("an update of a legacy row writes the current keys and deletes the legacy entity and marker in the same transaction (#261)", async () => {
		const dynamo = miniDynamo({ t: OLD });
		const provider = withLegacy(dynamo.client as never);
		await provider.update(context, row("a", "alpha", "Alpha, edited"));
		expect(dynamo.get("t", "E#Entry", "a")).toBeUndefined();
		expect(dynamo.get("t", "U#Entry#slug", "alpha")).toBeUndefined();
		expect(dynamo.get("t", "E#EntriesRepository", "a")?.data).toMatchObject({
			title: "Alpha, edited",
		});
		expect(
			dynamo.get("t", "U#EntriesRepository#slug", markerOf("alpha"))?.id,
		).toBe("a");
		// The other row is untouched.
		expect(dynamo.get("t", "E#Entry", "b")).toBeDefined();
		const transactions = dynamo.commands.filter(
			(command) =>
				(command as { constructor: { name: string } }).constructor.name ===
				"TransactWriteCommand",
		);
		expect(transactions).toHaveLength(1);
		// Nothing is lost: the row reads back, by its unique key too.
		expect(
			(await provider.findOne(context, { where: { slug: "alpha" } }))?.title,
		).toBe("Alpha, edited");
	});

	test("an update that changes a unique value moves the legacy marker (#261)", async () => {
		const dynamo = miniDynamo({ t: OLD });
		const provider = withLegacy(dynamo.client as never);
		await provider.update(context, row("a", "alpha-2"));
		expect(dynamo.get("t", "U#Entry#slug", "alpha")).toBeUndefined();
		expect(dynamo.get("t", "E#Entry", "a")).toBeUndefined();
		expect(await provider.findOne(context, { where: { slug: "alpha" } })).toBe(
			undefined,
		);
		expect(
			(await provider.findOne(context, { where: { slug: "alpha-2" } }))?.id,
		).toBe("a");
		// The old value is free again.
		await provider.insert(context, row("z", "alpha"));
	});

	test("removing a legacy row deletes its legacy entity and marker (#261)", async () => {
		const dynamo = miniDynamo({ t: OLD });
		const provider = withLegacy(dynamo.client as never);
		await provider.remove(context, "a");
		expect(keysOf(dynamo.items("t"))).toEqual([
			"E#Entry b",
			"U#Entry#slug beta",
		]);
		expect(await provider.findOne(context, { where: { id: "a" } })).toBe(
			undefined,
		);
	});

	test("a unique value held only by a legacy marker blocks a duplicate insert (#261)", async () => {
		const dynamo = miniDynamo({ t: OLD });
		const provider = withLegacy(dynamo.client as never);
		const error = await provider
			.insert(context, row("c", "alpha"))
			.catch((e: unknown) => e);
		expect(error instanceof RepositoryUniqueViolation).toBe(true);
		expect(dynamo.get("t", "E#EntriesRepository", "c")).toBeUndefined();
	});

	test("an update cannot take a unique value held by a legacy marker (#261)", async () => {
		const dynamo = miniDynamo({ t: OLD });
		const provider = withLegacy(dynamo.client as never);
		await provider.insert(context, row("c", "gamma"));
		const error = await provider
			.update(context, row("c", "beta"))
			.catch((e: unknown) => e);
		expect(error instanceof RepositoryUniqueViolation).toBe(true);
		expect(
			(await provider.findOne(context, { where: { id: "c" } }))?.slug,
		).toBe("gamma");
	});

	test("an insert with the id of a legacy row is refused (#261)", async () => {
		const dynamo = miniDynamo({ t: OLD });
		const provider = withLegacy(dynamo.client as never);
		const error = await provider
			.insert(context, row("a", "other"))
			.catch((e: unknown) => e);
		expect(error instanceof RepositoryUniqueViolation).toBe(true);
	});

	test("the provider counts the items still in the legacy layout, and migrate moves them (#261)", async () => {
		const dynamo = miniDynamo({ t: OLD });
		const provider = withLegacy(dynamo.client as never);
		await provider.insert(context, row("c", "gamma"));
		expect(await provider.legacyRemaining(context)).toBe(2);
		await provider.migrate?.(context, plan);
		expect(await provider.legacyRemaining(context)).toBe(0);
		expect(
			keysOf(dynamo.items("t")).filter((key) =>
				/^(E#Entry|U#Entry#)/.test(key),
			),
		).toEqual([]);
		expect(dynamo.get("t", "E#EntriesRepository", "b")?.data).toMatchObject({
			slug: "beta",
		});
		expect(
			dynamo.get("t", "U#EntriesRepository#slug", markerOf("beta"))?.id,
		).toBe("b");
		expect(await provider.count(context)).toBe(3);
		// Nothing is left to move, and nothing changes.
		const after = JSON.stringify(dynamo.items("t"));
		await provider.migrate?.(context, plan);
		expect(JSON.stringify(dynamo.items("t"))).toBe(after);
	});

	test("without the legacy option the old items are not read (#261)", async () => {
		const dynamo = miniDynamo({ t: OLD });
		const provider = dynamoDbProvider({
			table: "t",
			client: dynamo.client as never,
		});
		expect(await provider.count(context)).toBe(0);
		expect("legacyRemaining" in provider).toBe(false);
	});
});

describe("a read while another instance moves the entity it reads (#261)", () => {
	/**
	 * A client over `dynamo` that, once a read of the current layout of the
	 * repository has its answer, lets another provider move `a` before
	 * giving it: the read of the legacy layout comes after the move. For a
	 * `BatchGetItem` the answer loses its legacy items, as if they were read
	 * after the move.
	 */
	function racing(dynamo: ReturnType<typeof miniDynamo>) {
		const mover = withLegacy(dynamo.client as never);
		const send = dynamo.client.send.bind(dynamo.client);
		let moved = false;
		const { client } = recordingClient(async (given) => {
			const command = given as {
				input: Record<string, unknown>;
				constructor: { name: string };
			};
			const answer = (await send(command as never)) as Record<string, unknown>;
			const text = JSON.stringify(command.input);
			if (moved || !text.includes("EntriesRepository")) return answer;
			if (!/Get|Query/.test(command.constructor.name)) return answer;
			moved = true;
			await mover.update(context, row("a", "alpha", "moved"));
			const responses = answer.Responses as
				| Record<string, Record<string, unknown>[]>
				| undefined;
			if (responses)
				return {
					Responses: {
						t: (responses.t ?? []).filter(
							(item) =>
								!["E#Entry a", "U#Entry#slug alpha"].includes(
									`${item.pk} ${item.sk}`,
								),
						),
					},
				};
			return answer;
		});
		return withLegacy(client as never);
	}

	test("by id, the entity is found at one key or the other", async () => {
		const provider = racing(miniDynamo({ t: OLD }));
		expect((await provider.findOne(context, { where: { id: "a" } }))?.id).toBe(
			"a",
		);
	});

	test("by a list of ids and by a unique key, the entity is found", async () => {
		const byIds = racing(miniDynamo({ t: OLD }));
		const rows = await byIds.findMany(context, {
			where: { id: { in: ["a", "b"] } },
		});
		expect(rows.map((one) => one.id)).toEqual(["a", "b"]);
		const bySlug = racing(miniDynamo({ t: OLD }));
		expect(
			(await bySlug.findOne(context, { where: { slug: "alpha" } }))?.id,
		).toBe("a");
	});

	test("a listing finds it in one partition or the other", async () => {
		const provider = racing(miniDynamo({ t: OLD }));
		const rows = await provider.findMany(context, { orderBy: [{ key: "id" }] });
		expect(rows.map((one) => one.id)).toEqual(["a", "b"]);
	});
});

describe("migrateTable", () => {
	const options = (client: unknown) =>
		({
			client,
			from: "old",
			to: "new",
			contexts: [context],
			legacy,
		}) as never;

	test("copies a table in the legacy layout to the current layout, and leaves the old table as it was (#261)", async () => {
		const dynamo = miniDynamo({ old: OLD });
		await migrateTable(options(dynamo.client));
		expect(keysOf(dynamo.items("old"))).toEqual(keysOf([...OLD]).sort());
		expect(keysOf(dynamo.items("new")).sort()).toEqual(
			[
				"E#EntriesRepository a",
				"E#EntriesRepository b",
				`U#EntriesRepository#slug ${markerOf("alpha")}`,
				`U#EntriesRepository#slug ${markerOf("beta")}`,
			].sort(),
		);
		// What the package writes: the value in `data`, the markers it holds in `m`.
		expect(dynamo.get("new", "E#EntriesRepository", "a")).toMatchObject({
			data: row("a", "alpha"),
			m: JSON.stringify({ slug: markerOf("alpha") }),
		});
		// The new table is read by a provider without the legacy option.
		const provider = dynamoDbProvider({
			table: "new",
			client: dynamo.client as never,
		});
		expect(await provider.count(context)).toBe(2);
		expect(
			(await provider.findOne(context, { where: { slug: "beta" } }))?.id,
		).toBe("b");
		const error = await provider
			.insert(context, row("c", "alpha"))
			.catch((e: unknown) => e);
		expect(error instanceof RepositoryUniqueViolation).toBe(true);
	});

	test("runs again without changing anything: it is idempotent (#261)", async () => {
		const dynamo = miniDynamo({ old: OLD });
		await migrateTable(options(dynamo.client));
		const once = JSON.stringify(dynamo.items("new"));
		await migrateTable(options(dynamo.client));
		expect(JSON.stringify(dynamo.items("new"))).toBe(once);
	});
});

describe.skipIf(!endpoint)("the legacy layout on DynamoDB Local", () => {
	const db = DynamoDBDocumentClient.from(localClient);
	const seed = async (table: string) => {
		for (const Item of OLD)
			await db.send(new PutCommand({ TableName: table, Item }));
	};
	const scan = async (table: string) =>
		((await db.send(new ScanCommand({ TableName: table }))).Items ?? []).sort(
			(a, b) => `${a.pk}${a.sk}`.localeCompare(`${b.pk}${b.sk}`),
		);

	test("reads and writes a seeded table without losing rows or unique values (#261)", async () => {
		const table = await freshTable();
		await seed(table);
		const provider = withLegacy(db as never, table);
		expect(await provider.count(context)).toBe(2);
		expect(
			(await provider.findOne(context, { where: { slug: "alpha" } }))?.id,
		).toBe("a");
		await provider.update(context, row("a", "alpha", "edited"));
		await provider.insert(context, row("c", "gamma"));
		const duplicate = await provider
			.insert(context, row("d", "beta"))
			.catch((e: unknown) => e);
		expect(duplicate instanceof RepositoryUniqueViolation).toBe(true);
		const keys = keysOf(await scan(table));
		expect(keys).not.toContain("E#Entry a");
		expect(keys).not.toContain("U#Entry#slug alpha");
		expect(keys).toContain("E#Entry b");
		expect(await provider.count(context)).toBe(3);
	});

	test("unique values hold while the move runs beside writes that take them (#261)", async () => {
		const table = await freshTable();
		const slugs = Array.from({ length: 12 }, (_, n) => `s${n}`);
		for (const [n, slug] of slugs.entries())
			for (const Item of legacyItems(row(`old${n}`, slug)))
				await db.send(new PutCommand({ TableName: table, Item }));
		const provider = withLegacy(localClient as never, table);
		// Each value is taken by an insert while the move runs, and while
		// other inserts race for it, then the move and the inserts settle.
		const outcomes = await Promise.allSettled([
			provider.migrate(context, plan),
			...slugs.flatMap((slug, n) => [
				provider.insert(context, row(`new${n}a`, slug)),
				provider.insert(context, row(`new${n}b`, slug)),
				provider.update(context, row(`old${(n + 1) % slugs.length}`, slug)),
			]),
		]);
		for (const outcome of outcomes)
			if (outcome.status === "rejected")
				expect(outcome.reason instanceof RepositoryUniqueViolation).toBe(true);
		await provider.migrate(context, plan);
		expect(await provider.legacyRemaining(context)).toBe(0);
		const rows = await provider.findMany(context);
		const holders = new Map<unknown, number>();
		for (const one of rows)
			holders.set(one.slug, (holders.get(one.slug) ?? 0) + 1);
		expect([...holders.values()].every((count) => count === 1)).toBe(true);
		// Every value has its marker, naming the entity that holds it.
		for (const one of rows) {
			expect(
				(await provider.findOne(context, { where: { slug: one.slug } }))?.id,
			).toBe(one.id);
		}
	});

	test("app.migrate reports the items left in the legacy layout and moves them (#261)", async () => {
		const table = await freshTable();
		const seeded = [
			new Entry({ slug: "alpha", title: "A" }),
			new Entry({ slug: "beta", title: "B" }),
		];
		for (const entry of seeded) {
			const data = JSON.parse(JSON.stringify(entry)) as Record<string, unknown>;
			await db.send(
				new PutCommand({
					TableName: table,
					Item: { pk: "E#Entry", sk: data.id, data },
				}),
			);
			await db.send(
				new PutCommand({
					TableName: table,
					Item: { pk: "U#Entry#slug", sk: data.slug, id: data.id },
				}),
			);
		}
		const provider = withLegacy(db as never, table);
		const Entries = repositoryOf({
			entity: Entry,
			actions: ["create", "findMany", "findBySlug"],
			provider,
		});
		const app = applicationOf({
			name: "cms",
			entities: { Entry },
			repositories: { Entries },
			provider,
		});
		const [first] = seeded as [Entry];
		expect((await app.repositories.Entries.findBySlug("alpha"))?.id).toBe(
			first.id,
		);
		const check = await app.migrate({ mode: "check" });
		expect(check.entities.Entry?.legacyRemaining).toBe(2);
		const applied = await app.migrate({ mode: "apply" });
		expect(applied.entities.Entry?.legacyRemaining).toBe(0);
		const left = (await scan(table)).filter((item) =>
			/^(E#Entry$|U#Entry#)/.test(String(item.pk)),
		);
		expect(left).toEqual([]);
		expect((await app.repositories.Entries.findBySlug("beta"))?.title).toBe(
			"B",
		);
		const duplicate = await app.repositories.Entries.create(
			new Entry({ slug: "alpha", title: "again" }),
		).catch((e: unknown) => e);
		expect(
			(duplicate as { is(e: unknown): boolean }).is(RepositoryUniqueViolation),
		).toBe(true);
	});

	test("migrateTable copies a seeded table to another one, twice with the same result (#261)", async () => {
		const from = await freshTable();
		const to = await freshTable();
		await seed(from);
		await migrateTable({
			client: localClient,
			from,
			to,
			contexts: [context],
			legacy,
		} as never);
		const once = JSON.stringify(await scan(to));
		await migrateTable({
			client: localClient,
			from,
			to,
			contexts: [context],
			legacy,
		} as never);
		expect(JSON.stringify(await scan(to))).toBe(once);
		const provider = dynamoDbProvider({ table: to, client: localClient });
		expect(await provider.count(context)).toBe(2);
		expect(keysOf(await scan(from))).toHaveLength(4);
	});
});

describe("the legacy layout with declared indexes and stray markers", () => {
	const indexed = {
		...context,
		indexes: { bySlug: { where: ["title"] } },
	} as unknown as RepositoryContext;

	test("moved items get the GSI keys of the declared indexes, and reads by index see legacy rows meanwhile (#261)", async () => {
		const dynamo = miniDynamo({ t: OLD });
		const provider = withLegacy(dynamo.client as never);
		expect(
			(
				await provider.findMany(indexed, {
					index: "bySlug",
					where: { title: "beta" },
				})
			).map((found) => found.id),
		).toEqual(["b"]);
		await provider.migrate?.(indexed, plan);
		expect(dynamo.get("t", "E#EntriesRepository", "b")?.gsi1pk).toBeString();
		expect(await provider.legacyRemaining(indexed)).toBe(0);
	});

	test("migrate deletes a legacy marker whose entity is gone, which would hold its value (#261)", async () => {
		const dynamo = miniDynamo({
			t: [...OLD, { pk: "U#Entry#slug", sk: "stray", id: "gone" }],
		});
		const provider = withLegacy(dynamo.client as never);
		const blocked = await provider
			.insert(context, row("c", "stray"))
			.catch((e: unknown) => e);
		expect(blocked instanceof RepositoryUniqueViolation).toBe(true);
		await provider.migrate?.(context, plan);
		expect(dynamo.get("t", "U#Entry#slug", "stray")).toBeUndefined();
		await provider.insert(context, row("c", "stray"));
	});

	test.skipIf(!endpoint)(
		"on DynamoDB Local, a legacy row whose value another row's legacy marker holds is not moved over it (#261)",
		async () => {
			// A duplicate the old provider let in: x holds alpha, its marker points to a.
			const db = DynamoDBDocumentClient.from(localClient);
			const table = await freshTable();
			for (const Item of [
				...OLD,
				{ pk: "E#Entry", sk: "x", data: row("x", "alpha") },
			])
				await db.send(new PutCommand({ TableName: table, Item }));
			const provider = withLegacy(db as never, table);
			const error = await provider
				.update(context, row("x", "alpha", "edited"))
				.catch((e: unknown) => e);
			expect(error instanceof RepositoryUniqueViolation).toBe(true);
			const marker = await provider.findOne(context, {
				where: { slug: "alpha" },
			});
			expect(marker?.id).toBe("a");
			expect(await provider.legacyRemaining(context)).toBe(3);
		},
	);
});
