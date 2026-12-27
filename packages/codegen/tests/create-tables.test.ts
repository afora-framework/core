import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { join, resolve } from "node:path";
import { generate, type Spec, validateSpec } from "../src";
import { makeProject, removeProject } from "./project";

setDefaultTimeout(30_000);

const projects: string[] = [];
afterAll(async () => {
	await Promise.all(projects.map(removeProject));
});

// biome-ignore lint/suspicious/noExplicitAny: an application loaded dynamically
type Any = any;

const DRIZZLE = resolve(import.meta.dir, "../../drizzle/src/index.ts");
const at = (name: string) => JSON.stringify(Bun.resolveSync(name, DRIZZLE));

/** Every kind of table a spec gives: unique keys, a scope, an index, deliveries and idempotency keys. */
const shop = {
	version: 1,
	name: "shop",
	output: { dir: "src/domain" },
	provider: {
		use: "drizzle",
		options: {
			db: { import: "./db.ts#db" },
			migrations: "apply",
			createTables: true,
		},
	},
	delivery: {},
	idempotency: {},
	entities: {
		User: { fields: { email: "email", name: "string" }, unique: ["email"] },
		Order: {
			fields: { siteId: "string", slug: "slug", buyer: "User" },
			unique: ["slug"],
		},
	},
	repositories: {
		Users: { entity: "User", actions: ["create", "findByEmail"] },
		Orders: {
			entity: "Order",
			scope: { key: "siteId", context: "site" },
			relations: ["Users"],
			indexes: { bySite: { where: ["siteId"], orderBy: "slug" } },
			actions: ["create", "findMany"],
		},
	},
} as unknown as Spec;

const DB = {
	sqlite: `import { Database } from "bun:sqlite";
import { drizzle } from ${at("drizzle-orm/bun-sqlite")};
const raw = new Database(":memory:");
export const db = drizzle(raw);
export const names = async () => raw.query("SELECT name FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' ORDER BY name").all().map((row) => (row as { name: string }).name);
export const close = async () => raw.close();
`,
	postgres: `import { PGlite } from ${at("@electric-sql/pglite")};
import { drizzle } from ${at("drizzle-orm/pglite")};
const raw = new PGlite();
export const db = drizzle(raw);
export const names = async () => (await raw.query<{ name: string }>("SELECT relname AS name FROM pg_class WHERE relnamespace = 'public'::regnamespace AND relkind IN ('r', 'i') AND relname NOT LIKE '%_pkey' ORDER BY relname COLLATE \\"C\\"")).rows.map((row) => row.name);
export const close = () => raw.close();
`,
};

describe("the first run of a generated project", () => {
	for (const dialect of ["sqlite", "postgres"] as const) {
		test(`creates its tables, unique keys and indexes on ${dialect} (#555)`, async () => {
			const options = {
				providers: [
					{
						name: "drizzle",
						module: DRIZZLE,
						export: "drizzleProvider",
						tables: { export: "drizzleTableOf", dialect },
					},
				],
			};
			expect(validateSpec(shop, {}, options)).toEqual([]);
			const files = generate(shop, {}, options);
			const application = files.find((file) =>
				file.path.endsWith("/application.ts"),
			);
			expect(application?.contents.replace(/\s+/g, " ")).toMatch(
				/drizzleProvider\({ db, migrations: "apply", createTables: true, tables,? }\)/,
			);
			const dir = await makeProject(files, {
				"src/domain/db.ts": DB[dialect],
			});
			projects.push(dir);
			const load = (path: string): Promise<Any> => import(join(dir, path));
			const { names, close } = await load("src/domain/db.ts");
			try {
				const { App, User } = await load("src/domain/index.ts");
				await App.migrate({ mode: "apply" });
				const created = await names();
				expect(created).toEqual([
					"delivery",
					"delivery_by_due",
					"delivery_key_unique",
					"idempotency_key",
					"order",
					"order_by_site",
					"order_siteId_slug_unique",
					"user",
					"user_email_unique",
				]);
				const { Users } = App.repositories;
				await Users.create(new User({ email: "ana@example.com", name: "Ana" }));
				await App.migrate({ mode: "apply" });
				expect(await names()).toEqual(created);
				expect((await Users.findByEmail("ana@example.com")).name).toBe("Ana");
			} finally {
				await close();
			}
		});
	}
});
