import { afterAll, describe, expect, test } from "bun:test";
import { join } from "node:path";
import { AuditIndexes, TenantAuditIndexes } from "@afora/core/experimental";
import { Value } from "typebox/value";
import {
	compactSpec,
	diffApi,
	extractSpec,
	generate,
	normalizeSpec,
	type Spec,
	specSchema,
	validateSpec,
} from "../src";
import { AUDIT_INDEXES, TENANT_AUDIT_INDEXES } from "../src/audit";
import { BIOME, makeProject, removeProject, run } from "./project";

const projects: string[] = [];
afterAll(async () => {
	await Promise.all(projects.map(removeProject));
});

const admins = { scopes: ["audit:read"] };
const shop: Spec = {
	version: 1,
	name: "shop",
	output: { dir: "src/domain" },
	provider: "main",
	providers: { main: "inMemory" },
	audit: { provider: "main", retention: { days: 365 }, tenant: "shopId" },
	entities: {
		Order: {
			fields: { shopId: "string", item: "text", pin: "string?" },
			change: ["item"],
			sensitive: ["pin"],
		},
	},
	repositories: {
		Orders: {
			entity: "Order",
			actions: ["findById", "create", "update"],
			scope: { key: "shopId", context: "shopId" },
			audit: true,
		},
	},
	useCases: {
		Place: { generic: "create", repository: "Orders" },
		Correct: { generic: "update", repository: "Orders" },
		OrderHistory: {
			generic: "auditOf",
			repository: "AuditEntries",
			options: { entity: "Order" },
			access: admins,
			route: { method: "get", path: "/orders/{id}/history" },
		},
		ReadLog: {
			generic: "auditLog",
			repository: "AuditEntries",
			options: { maxLimit: 50 },
			access: admins,
			route: { method: "get", path: "/log" },
		},
	},
	commands: {
		Shop: {
			useCases: {
				place: "Place",
				correct: "Correct",
				history: "OrderHistory",
				log: "ReadLog",
			},
			transaction: true,
		},
	},
	outputs: { Api: { commands: ["Shop"], pipe: [] } },
};

// biome-ignore lint/suspicious/noExplicitAny: a JSON draft the tests mutate freely
type Any = any;
const edit = (change: (copy: Any) => void): Spec => {
	const copy = JSON.parse(JSON.stringify(shop));
	change(copy);
	return copy;
};
const codes = (spec: unknown, extended = {}) =>
	validateSpec(spec, extended).map((i) => `${i.code}@${i.path.join(".")}`);
const canonical = (spec: Spec) => compactSpec(normalizeSpec(spec));

describe("audit: validation", () => {
	test("the fixture is valid and fits the schema (#367)", () => {
		expect(validateSpec(shop)).toEqual([]);
		expect(Value.Check(specSchema, shop)).toBe(true);
	});

	const table: [string, (copy: Any) => void, string][] = [
		[
			"an audited repository without a log",
			(c) => {
				delete c.audit;
				delete c.useCases.OrderHistory;
				delete c.useCases.ReadLog;
				c.commands.Shop.useCases = { place: "Place" };
			},
			"missing_audit@repositories.Orders.audit",
		],
		[
			"a log that does not keep the tenants apart",
			(c) => {
				delete c.audit.tenant;
			},
			"invalid_audit@repositories.Orders.audit",
		],
		[
			"a log on another provider",
			(c) => {
				c.providers.other = "inMemory";
				c.audit.provider = "other";
			},
			"invalid_audit@repositories.Orders.audit",
		],
		[
			"a provider that is not declared",
			(c) => {
				c.audit.provider = "none";
			},
			"unknown_provider@audit.provider",
		],
		[
			"a key it does not have",
			(c) => {
				c.audit.keep = 1;
			},
			"unknown_key@audit.keep",
		],
		[
			"a retention under a day",
			(c) => {
				c.audit.retention = { hours: 1 };
			},
			"invalid_audit@audit.retention",
		],
		[
			"a declaration of the name it generates",
			(c) => {
				c.entities.AuditEntry = { fields: { a: "text" } };
			},
			"name_collision@audit",
		],
		[
			"another repository that writes the entity unseen",
			(c) => {
				c.repositories.Raw = {
					entity: "Order",
					actions: ["delete"],
					scope: c.repositories.Orders.scope,
				};
			},
			"invalid_audit@repositories.Orders.audit",
		],
		[
			"a value that is not a boolean",
			(c) => {
				c.repositories.Orders.audit = "yes";
			},
			"invalid_audit@repositories.Orders.audit",
		],
		[
			"a reader without access",
			(c) => {
				delete c.useCases.ReadLog.access;
			},
			"invalid_access@useCases.ReadLog.access",
		],
		[
			"a public reader",
			(c) => {
				c.useCases.ReadLog.access = { public: true };
			},
			"invalid_access@useCases.ReadLog.access",
		],
		[
			"a reader that is idempotent",
			(c) => {
				c.useCases.ReadLog.idempotent = true;
			},
			"invalid_generic_option@useCases.ReadLog.options",
		],
		[
			"a reader of another repository",
			(c) => {
				c.useCases.ReadLog.repository = "Orders";
				c.repositories.Orders.actions.push("findCursor");
			},
			"invalid_generic_option@useCases.ReadLog.options",
		],
		[
			"a tenant that is a number",
			(c) => {
				c.entities.Order.fields.shopId = "integer";
			},
			"invalid_audit@repositories.Orders.audit",
		],
		[
			"a write in a repository of the entries",
			(c) => {
				c.repositories.Raw = { entity: "AuditEntry", actions: ["deleteMany"] };
			},
			"invalid_audit@repositories.Raw.actions",
		],
		[
			"an audited repository of the entries",
			(c) => {
				c.repositories.Raw = {
					entity: "AuditEntry",
					actions: ["findById"],
					audit: true,
				};
			},
			"invalid_audit@repositories.Raw.audit",
		],
		[
			"a parent of the entries",
			(c) => {
				c.repositories.Raw = {
					entity: "AuditEntry",
					actions: ["findById"],
					parents: { entityId: { repository: "Orders", onDelete: "cascade" } },
				};
			},
			"invalid_audit@repositories.Raw.parents",
		],
		[
			"another reader of the log without access",
			(c) => {
				c.useCases.GetEntry = { generic: "get", repository: "AuditEntries" };
			},
			"invalid_access@useCases.GetEntry.access",
		],
		[
			"another reader of the log that is public",
			(c) => {
				c.useCases.GetEntry = {
					generic: "get",
					repository: "AuditEntries",
					access: { public: true },
				};
			},
			"invalid_access@useCases.GetEntry.access",
		],
		[
			"a history of no entity",
			(c) => {
				c.useCases.OrderHistory.options.entity = "Nope";
			},
			"invalid_generic_option@useCases.OrderHistory.options.entity",
		],
		[
			"a write to the log",
			(c) => {
				c.useCases.Place.repository = "AuditEntries";
			},
			"generic_requires_action@useCases.Place.repository",
		],
	];
	test.each(table)("refuses %s (#367)", (_, change, code) => {
		expect(codes(edit(change))).toContain(code);
	});

	test("a spec that extends one with it uses its log, and declares no other (#367)", () => {
		const extended = { "../shop": { spec: shop } } as never;
		const wider = {
			version: 1,
			name: "wider",
			extends: ["../shop"],
			entities: { Note: { fields: { title: "text" } } },
			repositories: {
				Notes: { entity: "Note", actions: ["create"], audit: true },
			},
		};
		expect(codes(wider, extended)).toEqual([]);
		expect(codes({ ...wider, audit: {} }, extended)).toContain(
			"audit_conflict@audit",
		);
	});
});

test("a repository whose writes stop leaving entries is weaker (#367)", () => {
	const quiet = edit((c) => {
		delete c.repositories.Orders.audit;
	});
	const effects = (before: Any, after: Any) =>
		diffApi({ value: before }, { value: after })
			.changes.filter(({ name }) => name === "Orders")
			.map(({ effect }) => effect);
	expect(effects(shop, quiet)).toEqual(["weaker"]);
	expect(effects(quiet, shop)).toEqual(["neutral"]);
});

describe("audit: generation", () => {
	test("the indexes of its tables are those of the core (#367)", () => {
		expect(JSON.stringify(AUDIT_INDEXES)).toBe(JSON.stringify(AuditIndexes));
		expect(JSON.stringify(TENANT_AUDIT_INDEXES)).toBe(
			JSON.stringify(TenantAuditIndexes),
		);
	});

	test("a provider that makes tables gets that of the log, with its indexes and scope (#367)", () => {
		const providers = [
			{
				name: "sql",
				module: "@acme/sql",
				export: "sqlProvider",
				tables: { export: "tableOf", dialect: "sqlite" },
			},
		] as const;
		const schema = generate(
			edit((c) => {
				c.providers.main = { use: "sql" };
			}),
			{},
			{ providers },
		).find(({ path }) => path.endsWith("schema.ts"))?.contents;
		expect(schema).toContain("AuditEntry: auditEntryTable");
		expect(schema).toContain("ofTenantByRow");
		expect(schema).toContain('scope: "tenant"');
	});

	test("the application type-checks, records, answers and gives the spec back (#367)", async () => {
		const dir = await makeProject(generate(shop));
		projects.push(dir);
		await Bun.write(
			join(dir, "biome.json"),
			JSON.stringify({
				formatter: { indentStyle: "tab" },
				javascript: { formatter: { quoteStyle: "double" } },
				linter: { rules: { preset: "recommended" } },
				assist: { actions: { source: { organizeImports: "on" } } },
			}),
		);
		const biome = await run(
			dir,
			BIOME,
			"check",
			`--config-path=${dir}`,
			join(dir, "src/domain"),
		);
		expect(biome.output).not.toContain("error");
		const tsc = await run(dir, "bunx", "tsc", "--noEmit", "-p", dir);
		expect(tsc.output).toBe("");
		const { App } = (await import(join(dir, "src/domain/index.ts"))) as Any;
		const context = { shopId: "a" };
		const { item } = await App.commands.Shop.run(
			"place",
			{ item: "pen", pin: "1234" },
			{ context },
		);
		await App.commands.Shop.run(
			"correct",
			{ id: item.id, item: "ink" },
			{ context },
		);
		const history = await App.commands.Shop.run(
			"history",
			{ id: item.id },
			{ context },
		);
		expect(
			history.items.map(({ action, operation, changes }: Any) => ({
				action,
				operation,
				changes,
			})),
		).toEqual([
			{
				action: "update",
				operation: "Shop.correct",
				changes: [{ key: "item", before: "pen", after: "ink" }],
			},
			{
				action: "create",
				operation: "Shop.place",
				changes: [
					{ key: "shopId", after: "a" },
					{ key: "item", after: "pen" },
					{ key: "pin", hidden: ["pin"] },
				],
			},
		]);
		const other = await App.commands.Shop.run(
			"log",
			{},
			{ context: { shopId: "b" } },
		);
		expect(other.items).toEqual([]);
		expect(canonical(extractSpec(App))).toEqual(canonical(shop));
	}, 120_000);

	test("a second repository of the entries reads every tenant, and one may name the log (#367)", async () => {
		const spec = edit((c) => {
			c.repositories.AllEntries = {
				entity: "AuditEntry",
				actions: ["findCursor"],
			};
			c.entities.Case = { fields: { entry: "AuditEntry" } };
			c.repositories.Cases = {
				entity: "Case",
				actions: ["findById"],
				relations: ["AuditEntries"],
				scope: undefined,
			};
			c.useCases.Everything = {
				generic: "auditLog",
				repository: "AllEntries",
				access: { scopes: ["operator"] },
			};
			c.commands.Office = { useCases: { everything: "Everything" } };
		});
		expect(validateSpec(spec)).toEqual([]);
		const dir = await makeProject(generate(spec));
		projects.push(dir);
		const { App } = (await import(join(dir, "src/domain/index.ts"))) as Any;
		await App.commands.Shop.run(
			"place",
			{ item: "pen" },
			{ context: { shopId: "a" } },
		);
		const { items } = await App.commands.Office.run("everything", {});
		expect(items.map(({ tenant }: Any) => tenant)).toEqual(["a"]);
	}, 60_000);

	test("a spec without it generates what it did (#367)", () => {
		const plain = edit((c) => {
			delete c.audit;
			delete c.repositories.Orders.audit;
			delete c.useCases.OrderHistory;
			delete c.useCases.ReadLog;
			c.commands.Shop.useCases = { place: "Place", correct: "Correct" };
		});
		expect(validateSpec(plain)).toEqual([]);
		for (const { contents } of generate(plain)) {
			expect(contents).not.toMatch(/audit/i);
		}
	});
});
