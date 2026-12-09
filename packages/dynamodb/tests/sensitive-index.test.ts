import { afterAll, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import {
	blueprintOf,
	entityOf,
	InvalidRepositoryDeclaration,
	repositoryOf,
} from "@afora/core";
import type { RepositoryContext } from "@afora/core/adapters";
import { DynamoDBDocumentClient, ScanCommand } from "@aws-sdk/lib-dynamodb";
import { indexPartitionOf, markerOf, sha256Hex } from "../src/encoding";
import { dynamoDbProvider } from "../src/index";
import {
	dropTables,
	endpoint,
	freshTable,
	localClient,
	recordingClient,
} from "./support";

afterAll(dropTables);

const SECRET = "123.456.789-00";

class Person extends entityOf(
	blueprintOf((ctx) => ({ taxId: ctx.string, team: ctx.string })),
	{ name: "Person", sensitive: ["taxId"] },
) {}

const context = {
	entity: Person,
	name: "PersonRepository",
	unique: ["id"],
	env: {},
	indexes: {
		byTaxId: { where: ["team", "taxId"] },
		byTeam: { where: ["team"] },
	},
} as unknown as RepositoryContext;

const person = (id: string, taxId = SECRET) => ({
	id,
	taxId,
	team: "core",
	createdAt: "2026-01-01T00:00:00.000Z",
	updatedAt: "2026-01-01T00:00:00.000Z",
});

describe("a sensitive key in the where of a declared index (#195)", () => {
	test("sha256Hex is the SHA-256 of the UTF-8 text", () => {
		for (const text of ["", "abc", "a".repeat(64), "é漢🙂".repeat(30)]) {
			expect(sha256Hex(text)).toBe(
				createHash("sha256").update(text).digest("hex"),
			);
		}
	});

	test("the partition key of the GSI holds a hash of the values, never the value", async () => {
		const { client, puts } = recordingClient();
		const provider = dynamoDbProvider({ table: "t", client });
		await provider.insert(context, person("p1"));
		const item = puts().find((put) => put.pk === "E#PersonRepository");
		const hashed = `I#PersonRepository#byTaxId##${sha256Hex(markerOf(["core", SECRET]))}`;
		expect(item?.gsi1pk).toBe(hashed);
		expect(
			indexPartitionOf("PersonRepository", "byTaxId", ["core", SECRET], true),
		).toBe(hashed);
		// An index without a sensitive key keeps its readable partition.
		expect(item?.gsi2pk).toBe(
			indexPartitionOf("PersonRepository", "byTeam", ["core"]),
		);
		for (const [key, value] of Object.entries(item ?? {})) {
			if (key !== "data") expect(JSON.stringify(value)).not.toContain(SECRET);
		}
	});

	test("a read by the index queries the hashed partition", async () => {
		const { client, queries } = recordingClient(() => ({ Items: [] }));
		const provider = dynamoDbProvider({ table: "t", client });
		await provider.findMany(context, {
			index: "byTaxId",
			where: { team: "core", taxId: SECRET },
		});
		const [query] = queries();
		expect(query?.input.IndexName).toBe("gsi1");
		expect(JSON.stringify(query?.input)).not.toContain(SECRET);
	});

	test("an index ordered by a sensitive key is refused, as the sort key would hold it", async () => {
		const { client } = recordingClient();
		const provider = dynamoDbProvider({ table: "t", client });
		const ordered = {
			...context,
			indexes: { byTeam: { where: ["team"], orderBy: "taxId" } },
		} as unknown as RepositoryContext;
		const error = await provider
			.insert(ordered, person("p1"))
			.catch((e: unknown) => e);
		expect(error instanceof InvalidRepositoryDeclaration).toBe(true);
		expect(JSON.stringify(error)).not.toContain(SECRET);
	});
});

describe.skipIf(!endpoint)(
	"a sensitive key in an index, on DynamoDB Local (#195)",
	() => {
		test("is found by equality through the GSI, and no key attribute holds the value", async () => {
			const table = await freshTable();
			const provider = dynamoDbProvider({ table, client: localClient });
			const People = repositoryOf({
				entity: Person,
				actions: ["create", "findMany"],
				indexes: { byTaxId: { where: ["team", "taxId"] } },
				provider,
			});
			await People.create(new Person({ taxId: SECRET, team: "core" }));
			await People.create(new Person({ taxId: "other", team: "core" }));
			const found = await People.findMany({
				where: { team: "core", taxId: SECRET },
			});
			expect(found.map((one) => one.taxId)).toEqual([SECRET]);
			const db = DynamoDBDocumentClient.from(localClient);
			const { Items = [] } = await db.send(
				new ScanCommand({ TableName: table }),
			);
			for (const item of Items) {
				for (const [key, value] of Object.entries(item)) {
					if (key !== "data")
						expect(JSON.stringify(value)).not.toContain(SECRET);
				}
			}
		});
	},
);
