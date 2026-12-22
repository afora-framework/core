import { describe, expect, test } from "bun:test";
import { blueprintOf, entityOf, repositoryOf } from "@afora/core";
import { dynamoDbProvider, migrateTable } from "../src/index";
import { endpoint, freshTable, localClient, miniDynamo } from "./support";

class Deploy extends entityOf(
	blueprintOf((ctx) => ({
		projectId: ctx.string,
		tag: ctx.string,
		number: ctx.sequence({ per: "projectId" }),
	})),
	{ name: "Deploy", unique: ["tag"] },
) {}
class Unnumbered extends entityOf(
	blueprintOf((ctx) => ({
		projectId: ctx.string,
		tag: ctx.string,
		number: ctx.optional.integer,
	})),
	{ name: "Deploy", unique: ["tag"] },
) {}

const TABLE = "app";
const providerOf = (
	client: Parameters<typeof dynamoDbProvider>[0]["client"],
	table = TABLE,
) => dynamoDbProvider({ table, client, indexes: false });
const deploysOf = (provider: ReturnType<typeof providerOf>) =>
	repositoryOf({ entity: Deploy, actions: ["create"], provider });

describe("sequences on DynamoDB", () => {
	test("a counter is one item, and the rows are read once to start it (#353)", async () => {
		const mini = miniDynamo();
		await repositoryOf({
			entity: Unnumbered,
			actions: ["create"],
			provider: providerOf(mini.client),
		}).create({ projectId: "a", tag: "old", number: 4 });
		mini.counts.QueryCommand = 0;
		// A process of its own each: the second finds the counters started.
		const [one, two] = [1, 2].map(() => deploysOf(providerOf(mini.client)));
		expect((await one?.create({ projectId: "a", tag: "1" }))?.number).toBe(5);
		expect((await two?.create({ projectId: "b", tag: "2" }))?.number).toBe(1);
		expect((await two?.create({ projectId: "a", tag: "3" }))?.number).toBe(6);
		expect(mini.counts.QueryCommand).toBe(1);
		const counters = mini
			.items(TABLE)
			.filter(({ pk }) => String(pk).startsWith("S#"));
		expect(counters.map(({ n }) => n).sort()).toEqual([1, 6, undefined]);
	});

	test("a renamed per goes on from the rows of the old key (#353)", async () => {
		const mini = miniDynamo();
		await deploysOf(providerOf(mini.client)).create({
			projectId: "a",
			tag: "1",
		});
		class Renamed extends entityOf(
			blueprintOf((ctx) => ({
				siteId: ctx.string.with({ renamedFrom: "projectId" }),
				tag: ctx.string,
				position: ctx
					.sequence({ per: "siteId" })
					.with({ renamedFrom: "number" }),
			})),
			{ name: "Deploy", unique: ["tag"] },
		) {}
		const next = await repositoryOf({
			entity: Renamed,
			actions: ["create"],
			provider: providerOf(mini.client),
		}).create({ siteId: "a", tag: "2" });
		expect(next.position).toBe(2);
	});

	test("a create that fails after its number leaves a gap, never a repeat (#353)", async () => {
		const Deploys = deploysOf(providerOf(miniDynamo().client));
		await Deploys.create({ projectId: "a", tag: "one" });
		await Deploys.create({ projectId: "a", tag: "one" }).catch(() => {});
		const next = await Deploys.create({ projectId: "a", tag: "two" });
		expect(next.number).toBe(3);
	});

	test("a parent too long for a partition key is refused (#353)", async () => {
		const Deploys = deploysOf(providerOf(miniDynamo().client));
		const error = await Deploys.create({
			projectId: "x".repeat(2100),
			tag: "one",
		}).then(
			() => undefined,
			(thrown: Error) => thrown,
		);
		expect(error?.name).toBe("DynamoDbLimitExceeded");
	});

	test("an entity without a sequence makes no more requests (#353)", async () => {
		const mini = miniDynamo();
		await repositoryOf({
			entity: Unnumbered,
			actions: ["create"],
			provider: providerOf(mini.client),
		}).create({ projectId: "a", tag: "one" });
		expect(mini.counts).toEqual({ TransactWriteCommand: 1 });
	});

	test("migrateTable copies the counters, and leaves unnumbered rows so (#353)", async () => {
		const mini = miniDynamo();
		await repositoryOf({
			entity: Unnumbered,
			actions: ["create"],
			provider: providerOf(mini.client),
		}).create({ projectId: "a", tag: "old" });
		const provider = providerOf(mini.client);
		const Deploys = repositoryOf({
			entity: Deploy,
			actions: ["create", "delete", "findMany"],
			deletion: "hard",
			provider,
		});
		await Deploys.create({ projectId: "a", tag: "one" });
		await Deploys.delete(await Deploys.create({ projectId: "a", tag: "two" }));
		await migrateTable({
			client: mini.client,
			from: TABLE,
			to: "next",
			contexts: [
				{
					entity: Deploy,
					name: "DeployRepository",
					unique: ["id", "tag"],
					sequences: { number: { per: "projectId" } },
					env: {},
				} as never,
			],
			indexes: false,
		});
		const rows = mini
			.items("next")
			.filter(({ pk }) => String(pk).startsWith("E#"))
			.map(({ data }) => (data as { number?: number }).number);
		expect(rows).toHaveLength(2);
		expect(rows).toContain(1);
		expect(rows).toContain(undefined);
		const next = deploysOf(providerOf(mini.client, "next"));
		expect((await next.create({ projectId: "a", tag: "3" })).number).toBe(3);
	});

	test.skipIf(!endpoint)(
		"two providers never give the same number, over DynamoDB Local (#353)",
		async () => {
			const table = await freshTable();
			const sides = [1, 2].map(() => deploysOf(providerOf(localClient, table)));
			const made = await Promise.all(
				Array.from({ length: 30 }, (_, index) =>
					sides[index % 2]?.create({ projectId: "a", tag: `t${index}` }),
				),
			);
			expect(
				made.map((item) => Number(item?.number)).sort((a, b) => a - b),
			).toEqual(Array.from({ length: 30 }, (_, index) => index + 1));
		},
	);
});
