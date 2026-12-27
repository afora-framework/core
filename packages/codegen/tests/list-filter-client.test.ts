import { afterAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
	blueprintOf,
	commandOf,
	entityOf,
	outputOf,
	repositoryOf,
} from "@afora/core";
import { contractsDocumentOf } from "@afora/core/adapters";
import { Value } from "typebox/value";
import { generateClient, type Spec, validateSpec } from "../src";
import { makeProject, removeProject, run } from "./project";

let dir: string | undefined;
afterAll(async () => {
	if (dir) await removeProject(dir);
});

const SCHEMA = JSON.parse(
	readFileSync(join(import.meta.dir, "../afora.schema.json"), "utf8"),
);

class Order extends entityOf(
	blueprintOf((ctx) => ({
		shopId: ctx.string,
		note: ctx.string,
		total: ctx.integer,
	})),
	{ name: "Order" },
) {}

test("a client made from the contracts has the filters of a list, optional and by their names (#659, #660)", async () => {
	const Orders = repositoryOf({
		entity: Order,
		actions: ["findPage"],
		text: ["note"],
	});
	const Api = outputOf({
		name: "Api",
		commands: [
			commandOf({
				name: "Shop",
				useCases: (ctx) => ({
					list: ctx.list(Orders, {
						where: ["shopId"],
						filter: [{ key: "total", range: true }],
						search: ["note"],
						route: { method: "get", path: "/shops/{shopId}/orders" },
					}),
				}),
			}),
		],
	});
	const document = contractsDocumentOf(Api.operations, {
		contracts: { access: "all" },
	});
	expect(validateSpec(document)).toEqual([]);
	expect(Value.Check(SCHEMA, document)).toBe(true);
	const { files } = generateClient(document as unknown as Spec);
	dir = await makeProject(files, {
		"src/main.ts": `import { client } from "./client/client";

const { ListOrder } = client({
	transport: {
		send: async ({ path }) => {
			console.log(path);
			return Response.json({ items: [], total: 0, limit: 20, offset: 0 });
		},
	},
});
await ListOrder({ shopId: "s1", "total.gte": 10, "total.lt": 20 });
await ListOrder({ shopId: "s1" });
await ListOrder({ shopId: "s1", q: "são" });
// @ts-expect-error: an end is of the type of the key.
const wrong: Parameters<typeof ListOrder>[0] = { shopId: "s1", "total.gte": "10" };
void wrong;
`,
	});
	expect(await run(dir, "bun", "check")).toMatchObject({ code: 0 });
	const { output } = await run(dir, "bun", "src/main.ts");
	expect(output.trim().split("\n")).toEqual([
		"/shops/s1/orders?total.gte=10&total.lt=20",
		"/shops/s1/orders",
		"/shops/s1/orders?q=s%C3%A3o",
	]);
});
