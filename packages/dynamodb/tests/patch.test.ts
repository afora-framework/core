import { describe, expect, test } from "bun:test";
import {
	blueprintOf,
	entityOf,
	InvalidRepositoryQuery,
	repositoryOf,
} from "@afora/core";
import type { RepositoryContext } from "@afora/core/adapters";
import { GetCommand, UpdateCommand } from "@aws-sdk/lib-dynamodb";
import { indexPartitionOf, indexSortKeyOf } from "../src/encoding";
import { dynamoDbProvider } from "../src/index";
import { miniDynamo, recordingClient } from "./support";

class Row extends entityOf(
	blueprintOf((ctx) => ({
		group: ctx.integer,
		n: ctx.optional.integer,
		status: ctx.string,
		email: ctx.string,
	})),
	{
		name: "Row",
		unique: ["email"],
		versioned: true,
		change: ["group", "n", "status", "email"],
	},
) {}

const INDEXES = { byGroup: { where: ["group"], orderBy: "n" } } as const;
const contextOf = (more: object = {}) =>
	({
		entity: Row,
		name: "RowRepository",
		unique: ["id", "email"],
		env: {},
		indexes: INDEXES,
		...more,
	}) as unknown as RepositoryContext;
const row = (more: object = {}) => ({
	id: "a",
	group: 1,
	n: 3,
	status: "queued",
	email: "a@x",
	...more,
});
const keysOf = (group: number, n: number | null) => ({
	gsi1pk: indexPartitionOf("RowRepository", "byGroup", [group], false),
	gsi1sk: indexSortKeyOf(n, "a"),
});
const named = (name: string) =>
	Object.assign(new Error(name), { name }) as Error;

describe("patch over DynamoDB", () => {
	test("is one UpdateItem, and the keys of the GSIs follow what it changed (#608)", async () => {
		const { client, counts, items } = miniDynamo();
		const provider = dynamoDbProvider({ table: "t", client });
		await provider.insert(contextOf(), row());
		const stored = () => items("t").find((item) => item.sk === "a");
		expect(stored()).toMatchObject(keysOf(1, 3));

		const before = counts.UpdateCommand ?? 0;
		await provider.patch?.(contextOf(), "a", { status: "running" });
		expect(counts.UpdateCommand).toBe(before + 1);
		expect(counts.GetCommand ?? 0).toBe(0);

		await provider.patch?.(contextOf(), "a", { group: 2 }, { clear: ["n"] });
		expect(counts.UpdateCommand).toBe(before + 3);
		expect(stored()).toMatchObject({
			...keysOf(2, null),
			data: { group: 2, status: "running" },
		});
		expect(stored()?.data).not.toHaveProperty("n");
	});

	test("where takes more values than one IN holds (#608)", async () => {
		const { client } = miniDynamo();
		const provider = dynamoDbProvider({ table: "t", client });
		await provider.insert(contextOf(), row({ n: 230 }));
		const many = Array.from({ length: 231 }, (_, n) => n);
		const patch = (values: readonly unknown[]) =>
			provider.patch?.(
				contextOf(),
				"a",
				{ status: "x" },
				{ where: { n: { in: values } } },
			);
		expect(await patch(many.slice(0, 230))).toBeUndefined();
		expect((await patch(many))?.status).toBe("x");
	});

	test("a unique key, the key of the scope or a value too long for an index is refused before the write (#608)", async () => {
		const { client, commands } = recordingClient();
		const provider = dynamoDbProvider({ table: "t", client });
		const patch = (set: object, more: object = {}, clear: string[] = []) =>
			provider.patch?.(contextOf(more), "a", set as never, { clear });
		const scope = { scope: { key: "group", value: 1 } };
		await expect(patch({ email: "b@x" })).rejects.toThrow(
			InvalidRepositoryQuery,
		);
		await expect(patch({}, {}, ["email"])).rejects.toThrow(
			InvalidRepositoryQuery,
		);
		await expect(patch({ group: 2 }, scope)).rejects.toThrow(
			InvalidRepositoryQuery,
		);
		const indexes = { byEmail: { where: ["n"], orderBy: "status" } };
		await expect(
			patch({ status: "x".repeat(1_100) }, { indexes }),
		).rejects.toThrow("takes more than 1024 bytes");
		expect(await provider.patch?.(contextOf(), "", {})).toBeUndefined();
		expect(commands).toHaveLength(0);
	});

	test("a row in a legacy layout is moved, then patched once (#608)", async () => {
		const { client, put, items } = miniDynamo();
		put("t", { pk: "E#Row", sk: "a", data: row() });
		const provider = dynamoDbProvider({
			table: "t",
			client,
			legacy: { entityPk: () => "E#Row", markerSk: String },
		});
		const take = () =>
			provider.patch?.(
				contextOf(),
				"a",
				{ status: "running" },
				{ where: { status: "queued" }, versioned: true },
			);
		expect(await take()).toMatchObject({ status: "running", version: 2 });
		expect(await take()).toBeUndefined();
		expect(items("t").filter((item) => item.sk === "a")).toHaveLength(1);
	});

	test("through a repository, of N concurrent patches one takes the row (#608)", async () => {
		const { client } = miniDynamo();
		const Rows = repositoryOf({
			entity: Row,
			actions: ["create", "patch", "findById"],
			provider: dynamoDbProvider({ table: "t", client }),
			indexes: INDEXES,
		});
		const { id } = await Rows.create(row({ id: undefined }) as never);
		const taken = await Promise.all(
			Array.from({ length: 10 }, () =>
				Rows.patch(
					id,
					{ status: "running", n: null },
					{ where: { status: "queued" } },
				),
			),
		);
		expect(taken.filter((one) => one !== undefined)).toHaveLength(1);
		const stored = await Rows.findById(id);
		expect([stored?.status, stored?.n, stored?.version]).toEqual([
			"running",
			undefined,
			2,
		]);
	});
});

describe("a patch whose index write fails after it was applied", () => {
	const isPatch = ({ input }: UpdateCommand) =>
		Object.values(input.ExpressionAttributeNames ?? {}).includes("status");
	/** Counts the requests; `onIndex` answers each write of the index keys, `onPatch` each patch. */
	function rig(
		onIndex: (call: number) => unknown,
		onPatch: (call: number) => unknown = () => undefined,
	) {
		const warnings: unknown[][] = [];
		const calls = { patches: 0, indexWrites: 0, reads: 0 };
		const item = {
			pk: "E#RowRepository",
			sk: "a",
			data: row({ status: "running", n: 6 }),
			...keysOf(1, 3),
		};
		const { client } = recordingClient((command) => {
			if (command instanceof GetCommand) {
				calls.reads += 1;
				return { Item: item };
			}
			if (!(command instanceof UpdateCommand)) return {};
			if (isPatch(command)) {
				calls.patches += 1;
				return onPatch(calls.patches) ?? { Attributes: item };
			}
			calls.indexWrites += 1;
			return onIndex(calls.indexWrites);
		});
		const provider = dynamoDbProvider({
			table: "t",
			client,
			retry: { attempts: 3, baseDelayMs: 0 },
			logger: {
				debug() {},
				warn(...args: unknown[]) {
					warnings.push(args);
					throw new Error("a logger that throws");
				},
			},
		});
		const patch = () =>
			provider.patch?.(contextOf(), "a", { status: "running", n: 6 });
		return { patch, calls, warnings };
	}

	test("a conflict on the index write repeats only that write (#608)", async () => {
		const { patch, calls, warnings } = rig((call) => {
			if (call < 3) throw named("TransactionConflictException");
			return {};
		});
		expect(await patch()).toMatchObject({ n: 6 });
		expect(calls).toEqual({ patches: 1, indexWrites: 3, reads: 2 });
		expect(warnings).toEqual([]);
	});

	test("an index write that keeps failing is logged, and the patch gives its row (#608)", async () => {
		for (const [name, indexWrites] of [
			["TransactionConflictException", 3],
			["ProvisionedThroughputExceededException", 1],
		] as const) {
			const { patch, calls, warnings } = rig(() => {
				throw named(name);
			});
			expect(await patch()).toMatchObject({ n: 6 });
			expect(calls).toMatchObject({ patches: 1, indexWrites });
			expect(warnings).toHaveLength(1);
			expect(warnings[0]).toMatchObject([
				"dynamodb.indexes",
				{ operation: "patch", repository: "RowRepository", error: name },
			]);
		}
	});

	test("a conflict on the patch itself, which was not applied, is retried (#608)", async () => {
		const { patch, calls } = rig(
			() => ({}),
			(call) => {
				if (call < 3) throw named("TransactionConflictException");
				return undefined;
			},
		);
		expect(await patch()).toMatchObject({ n: 6 });
		expect(calls).toMatchObject({ patches: 3, indexWrites: 1 });
	});
});
