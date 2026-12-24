import { afterAll, expect, test } from "bun:test";
import { join, resolve } from "node:path";
import { jwtOf } from "@afora/core/adapters";
import { generate, type Spec, validateSpec } from "../src";
import { makeProject, removeProject } from "./project";

const projects: string[] = [];
afterAll(async () => {
	await Promise.all(projects.map(removeProject));
});

// biome-ignore lint/suspicious/noExplicitAny: an application loaded dynamically
type Any = any;

const DRIZZLE = resolve(import.meta.dir, "../../drizzle/src/index.ts");
const at = (name: string) => JSON.stringify(Bun.resolveSync(name, DRIZZLE));
const OPTIONS = {
	stages: [
		{
			name: "hono",
			module: resolve(import.meta.dir, "../../hono/src/index.ts"),
			export: "hono",
			kind: "sink" as const,
		},
	],
	providers: [
		{
			name: "drizzle",
			module: DRIZZLE,
			export: "drizzleProvider",
			tables: { export: "drizzleTableOf", dialect: "sqlite" },
		},
	],
} as Any;
const SECRET = "AFORA_CODEGEN_TOGETHER_SECRET";
process.env[SECRET] = "a-secret-of-at-least-thirty-two-characters";

const access = { context: { site: "claims.site" } };

/** Orders of many sites, their events stored with them, and the actions left out. */
const orders = {
	version: 1,
	name: "orders",
	output: { dir: "src/domain" },
	provider: "main",
	providers: {
		main: { use: "drizzle", options: { db: { import: "./db.ts#db" } } },
	},
	publishers: { broker: { import: "../broker#broker" } },
	delivery: { provider: "main" },
	entities: {
		Order: {
			fields: { siteId: "string", slug: "slug" },
			events: { onCreate: ["placed"], onDelete: ["dropped"] },
		},
	},
	repositories: {
		Orders: { entity: "Order", scope: { key: "siteId", context: "site" } },
	},
	useCases: {
		Place: {
			generic: "create",
			repository: "Orders",
			route: { method: "post", path: "/orders", status: 201 },
			access,
		},
		ListOrders: {
			generic: "list",
			repository: "Orders",
			route: { method: "get", path: "/orders" },
			access,
		},
		Drop: {
			generic: "delete",
			repository: "Orders",
			route: { method: "delete", path: "/orders/{id}" },
			access,
		},
	},
	commands: {
		Shop: {
			context: { fields: { site: "string" } },
			useCases: { place: "Place", list: "ListOrders", drop: "Drop" },
			transaction: true,
			events: {
				policy: "outboxEvents",
				options: { publisher: "broker", topic: "orders/{id}" },
			},
		},
	},
	outputs: {
		Api: {
			commands: ["Shop"],
			pipe: [
				{
					sink: "hono",
					options: {
						auth: { jwt: { secret: { env: SECRET }, issuer: "orders" } },
					},
				},
			],
		},
	},
} as unknown as Spec;

const DB = `import { Database } from "bun:sqlite";
import { drizzle } from ${at("drizzle-orm/bun-sqlite")};
import { getTableConfig } from ${at("drizzle-orm/sqlite-core")};
import { tables } from "./schema";
export const raw = new Database(":memory:");
export const db = drizzle(raw);
// The tables and the indexes as the generated schema declares them.
export const create = () => {
	for (const table of Object.values(tables)) {
		const { name, columns, indexes } = getTableConfig(table as never);
		raw.run(\`create table "\${name}" (\${columns.map((column) => \`"\${column.name}" \${column.getSQLType()}\${column.primary ? " primary key" : ""}\${column.isUnique ? " unique" : ""}\`).join(", ")})\`);
		for (const { config } of indexes) {
			raw.run(\`create \${config.unique ? "unique " : ""}index "\${config.name}" on "\${name}" (\${config.columns.map((column) => \`"\${(column as { name: string }).name}"\`).join(", ")})\`);
		}
	}
};
`;
const BROKER = `export const published: { topic: string; name: string; siteId: unknown }[] = [];
export const broker = {
	publish(topic: string, event: { name: string; entity: unknown }) {
		published.push({ topic, name: event.name, siteId: (event.entity as { siteId: unknown }).siteId });
	},
};
`;

test("tenants, stored events and derived actions hold together over HTTP on Drizzle (#352, #334, #484, #466)", async () => {
	expect(validateSpec(orders, {}, OPTIONS)).toEqual([]);
	const dir = await makeProject(generate(orders, {}, OPTIONS), {
		"src/domain/db.ts": DB,
		"src/broker.ts": BROKER,
	});
	projects.push(dir);
	const load = (path: string): Promise<Any> => import(join(dir, path));
	const { create } = await load("src/domain/db.ts");
	create();
	const { App } = await load("src/domain/index.ts");
	const api = App.outputs.Api.build();
	const { published } = await load("src/broker.ts");
	const jwt = jwtOf({
		secret: process.env[SECRET] as string,
		issuer: "orders",
	});
	const call = async (
		site: string,
		method: string,
		path: string,
		body?: object,
	) => {
		const token = await jwt.sign({ subject: "u1", claims: { site } });
		const response: Response = await api.request(path, {
			method,
			headers: {
				authorization: `Bearer ${token}`,
				"content-type": "application/json",
			},
			body: body && JSON.stringify(body),
		});
		return { status: response.status, json: (await response.json()) as Any };
	};

	const first = await call("a", "POST", "/orders", { slug: "one" });
	expect(first.status).toBe(201);
	// The same value in another tenant, and twice in one: the refused call stores no event.
	expect((await call("b", "POST", "/orders", { slug: "one" })).status).toBe(
		201,
	);
	expect((await call("a", "POST", "/orders", { slug: "one" })).status).toBe(
		409,
	);
	expect((await call("a", "GET", "/orders")).json.total).toBe(1);
	const { id } = first.json.item;
	expect((await call("b", "DELETE", `/orders/${id}`)).status).toBe(404);
	expect(published).toEqual([]);

	expect(await App.deliveries.drain()).toMatchObject({ done: 2, failed: 0 });
	expect(published.map((event: Any) => event.siteId).sort()).toEqual([
		"a",
		"b",
	]);
	expect((await call("a", "DELETE", `/orders/${id}`)).status).toBe(200);
	expect(await App.deliveries.drain()).toMatchObject({ done: 1, failed: 0 });
	expect(published.at(-1)).toMatchObject({
		topic: `orders/${id}`,
		name: "dropped",
		siteId: "a",
	});
	expect(await App.deliveries.drain()).toMatchObject({ done: 0 });
});
