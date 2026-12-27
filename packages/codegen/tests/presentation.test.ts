import { afterAll, describe, expect, test } from "bun:test";
import { join } from "node:path";
import {
	blueprintOf,
	commandOf,
	entityOf,
	outputOf,
	useCaseOf,
} from "@afora/core";
import { contractsDocumentOf } from "@afora/core/adapters";
import { Value } from "typebox/value";
import {
	compactSpec,
	extractSpec,
	generate,
	normalizeSpec,
	type Spec,
	specSchema,
	validateSpec,
} from "../src";
import { diffApi } from "../src/diff";
import { makeProject, removeProject, run } from "./project";

const projects: string[] = [];
afterAll(async () => {
	await Promise.all(projects.map(removeProject));
});

// biome-ignore lint/suspicious/noExplicitAny: specs are edited into invalid ones, and applications loaded dynamically
type Any = any;

const shop = {
	version: 1,
	name: "shop",
	output: { dir: "src/domain" },
	provider: "inMemory",
	blueprints: {
		Address: {
			fields: { city: "string", street: "string" },
			presentation: { label: "address", title: "{street}, {city}" },
		},
		Card: { fields: { last4: "string" } },
		Pix: { fields: { key: "string" } },
	},
	entities: {
		Customer: {
			fields: { fullName: "string", document: "string", address: "Address" },
			sensitive: ["document"],
		},
		Order: {
			fields: {
				number: "integer",
				status: { enum: ["open", "paid"] },
				customer: "Customer",
				total: { money: { currency: "BRL" } },
				lines: { fields: { sku: "string" }, list: true },
				payment: { variant: { key: "kind", of: { card: "Card", pix: "Pix" } } },
			},
			formulas: ["publishable"],
			presentation: {
				label: { en: { one: "order", many: "orders" }, pt: "pedido" },
				title: "Order #{number}",
				columns: ["number", "customer", "status", "total", "publishedAt"],
				search: ["number", "lines.sku"],
				filters: ["status", "customer"],
				order: ["number", "status"],
				fields: {
					status: { label: "Status", values: { open: "Open", paid: "Paid" } },
					"customer.address.city": { label: { en: "City", pt: "Cidade" } },
					"payment.last4": { label: "Card" },
					"payment.kind": { values: { card: "Card", pix: "Pix" } },
				},
			},
		},
	},
	repositories: {
		Customers: { entity: "Customer", actions: ["create", "findById"] },
		Orders: {
			entity: "Order",
			actions: ["create", "findById", "findMany", "update"],
		},
	},
	useCases: {
		AddCustomer: {
			generic: "create",
			repository: "Customers",
			presentation: { label: "New customer" },
		},
		Ping: {
			input: { fields: { note: "string", secretWord: "password" } },
			response: { fields: { ok: "boolean" } },
			implementation: { steps: [{ return: { ok: true } }] },
			presentation: {
				label: "Ping",
				order: ["secretWord", "note"],
				fields: { secretWord: { label: "Secret" } },
			},
		},
		Later: {
			input: { fields: { at: "string" } },
			response: { fields: { ok: "boolean" } },
			presentation: { order: ["at"] },
		},
	},
};

const edit = (change: (copy: Any) => void): Any => {
	const copy = structuredClone(shop) as Any;
	change(copy);
	return copy;
};
const order = (change: (presentation: Any) => void) =>
	edit((c) => change(c.entities.Order.presentation));
const found = (spec: Any) =>
	validateSpec(spec).map(({ code, path, suggestion }) => ({
		code,
		path: path.join("."),
		...(suggestion === undefined ? {} : { suggestion }),
	}));
const at = "entities.Order.presentation";

describe("presentation in a spec", () => {
	test("is valid, and in the JSON Schema (#368)", () => {
		expect(validateSpec(shop)).toEqual([]);
		expect(Value.Check(specSchema, shop)).toBe(true);
	});

	test("an unknown key has its own code and the nearest name (#368)", () => {
		expect(
			found(order((p) => p.columns.push("statu", "customer.adress.city"))),
		).toEqual([
			{ code: "unknown_field", path: `${at}.columns.5`, suggestion: "status" },
			{ code: "unknown_field", path: `${at}.columns.6` },
		]);
		expect(
			found(
				order((p) => {
					p.title = "#{numbr}";
					p.fields = { "lines.sk": {}, "payment.last5": {} };
				}),
			),
		).toEqual([
			expect.objectContaining({ suggestion: "lines.sku" }),
			expect.objectContaining({ suggestion: "payment.last4" }),
			expect.objectContaining({ suggestion: "number" }),
		]);
	});

	test("a filter the repository cannot serve has its own code (#368)", () => {
		const unfilterable = [
			{ code: "presentation_unfilterable", path: `${at}.filters.2` },
		];
		expect(found(order((p) => p.filters.push("lines")))).toEqual(unfilterable);
		const strict = edit((c) => {
			c.repositories.Orders.scans = "reject";
			c.repositories.Orders.indexes = { byStatus: { where: ["status"] } };
		});
		expect(found(strict)).toEqual([
			{ code: "presentation_unfilterable", path: `${at}.filters.1` },
		]);
		strict.repositories.Orders.indexes.byCustomer = { where: ["customer"] };
		expect(validateSpec(strict)).toEqual([]);
	});

	test("a sensitive key where it would show has its own code (#368)", () => {
		for (const [change, path] of [
			[(p: Any) => p.columns.push("customer.document"), "columns.5"],
			[(p: Any) => p.search.push("customer.document"), "search.2"],
			[(p: Any) => p.filters.push("customer.document"), "filters.2"],
			[(p: Any) => (p.title = "{customer.document}"), "title"],
		] as const) {
			expect(found(order(change))).toEqual([
				{ code: "presentation_sensitive", path: `${at}.${path}` },
			]);
		}
		const own = edit((c) => {
			c.entities.Customer.presentation = { columns: ["document"] };
		});
		expect(found(own)).toEqual([
			{
				code: "presentation_sensitive",
				path: "entities.Customer.presentation.columns.0",
			},
		]);
		const plugin = edit((c) => {
			c.entities.Customer.plugins = ["authenticatable"];
			c.entities.Customer.presentation = { columns: ["email", "password"] };
		});
		expect(found(plugin)).toEqual([
			{
				code: "presentation_sensitive",
				path: "entities.Customer.presentation.columns.1",
			},
		]);
	});

	test("shape, length and values are checked (#368)", () => {
		expect(found(order((p) => (p.fields.status.values.payd = "Paid")))).toEqual(
			[
				{
					code: "unknown_value",
					path: `${at}.fields.status.values.payd`,
					suggestion: "paid",
				},
			],
		);
		expect(found(order((p) => (p.title = "x".repeat(201))))).toEqual([
			{ code: "invalid_presentation", path: `${at}.title` },
		]);
		const record = edit((c) => {
			c.records = { Money: { fields: { a: "string" }, presentation: {} } };
		});
		expect(found(record)).toEqual([
			{ code: "unknown_key", path: "records.Money.presentation" },
		]);
		const generic = edit((c) => {
			c.useCases.AddCustomer.presentation.order = ["fullName"];
		});
		expect(found(generic)).toEqual([
			{
				code: "invalid_presentation",
				path: "useCases.AddCustomer.presentation.order",
			},
		]);
	});

	test("changing it is not a breaking change (#368)", () => {
		const next = edit((c) => {
			c.entities.Order.presentation.columns = ["number"];
			c.blueprints.Address.presentation.label = "place";
			c.useCases.Ping.presentation.label = "Pong";
			delete c.useCases.AddCustomer.presentation;
		});
		const { changes } = diffApi({ value: shop as Any }, { value: next });
		expect(changes.length).toBeGreaterThan(0);
		expect(changes.filter(({ effect }) => effect !== "neutral")).toEqual([]);
	});

	test("JSON -> generate -> type-check -> run -> extract is equal (#368)", async () => {
		const files = generate(shop as unknown as Spec);
		const dir = await makeProject(files);
		projects.push(dir);
		const tsc = await run(dir, "bunx", "tsc", "--noEmit", "-p", dir);
		expect(tsc.output).toBe("");
		const { App } = (await import(join(dir, "src/domain/index.ts"))) as Any;
		const described = App.describe();
		expect(described.entities.Order.presentation).toEqual(
			shop.entities.Order.presentation,
		);
		expect(described.blueprints.Address.presentation).toEqual(
			shop.blueprints.Address.presentation,
		);
		expect(described.useCases.AddCustomer.presentation).toEqual({
			label: "New customer",
		});
		expect(described.useCases.Ping.presentation).toEqual(
			shop.useCases.Ping.presentation,
		);
		const canonical = (spec: Spec) => compactSpec(normalizeSpec(spec));
		const extracted = extractSpec(App) as Any;
		const expected = canonical(shop as unknown as Spec) as Any;
		// A contract is in no command, so no application holds it.
		delete expected.useCases.Later;
		for (const section of ["entities", "blueprints", "useCases"]) {
			for (const [name, declaration] of Object.entries(expected[section])) {
				expect(extracted[section][name]?.presentation).toEqual(
					(declaration as Any).presentation,
				);
			}
		}
		const { Later } = (await import(
			join(dir, "src/domain/use-cases.ts")
		)) as Any;
		const { declaredPresentationOf } = await import("@afora/core/experimental");
		expect(declaredPresentationOf(Later)).toEqual({ order: ["at"] });
	}, 120_000);

	test("a spec without one generates the code it did (#368)", () => {
		const bare = edit((c) => {
			for (const section of ["entities", "blueprints", "useCases"]) {
				for (const declaration of Object.values(c[section]) as Any[]) {
					delete declaration.presentation;
				}
			}
		});
		for (const { contents } of generate(bare)) {
			expect(contents).not.toContain("presentation");
			expect(contents).not.toContain("presented");
		}
	});
});

describe("presentation in a spec, at its edges", () => {
	test("a non-object in a standard use case is an issue (#368)", () => {
		for (const presentation of [null, 1, "x", []]) {
			const spec = edit((c) => {
				c.useCases.AddCustomer.presentation = presentation;
			});
			expect(found(spec)).toEqual([
				{
					code: "invalid_presentation",
					path: "useCases.AddCustomer.presentation",
				},
			]);
		}
	});

	test("a filter on a key unique or searched by its prefix is served (#368)", () => {
		const strict = edit((c) => {
			c.entities.Order.fields.slug = "slug";
			c.entities.Order.presentation.filters = ["slug", "number"];
			c.repositories.Orders.scans = "reject";
		});
		expect(found(strict)).toEqual([
			{ code: "presentation_unfilterable", path: `${at}.filters.1` },
		]);
		strict.entities.Order.fields.reference = "string";
		strict.entities.Order.presentation.filters = ["status", "reference"];
		strict.repositories.Orders.text = ["reference"];
		strict.repositories.Orders.indexes = {
			byReference: { where: ["status"], startsWith: "reference" },
		};
		expect(validateSpec(strict)).toEqual([]);
	});

	test("nothing below a sensitive key is named (#368)", () => {
		const path = "customer.document";
		const inside = edit((c) => {
			c.entities.Customer.sensitive = ["document", "address"];
		});
		for (const [change, where] of [
			[(p: Any) => p.order.push("customer.address.city"), "order.2"],
			[(_: Any) => {}, "fields.customer.address.city"],
		] as const) {
			const spec = structuredClone(inside);
			change(spec.entities.Order.presentation);
			expect(found(spec)).toContainEqual({
				code: "presentation_sensitive",
				path: `${at}.${where}`,
			});
		}
		// The key itself keeps its label and place.
		expect(
			found(
				order((p) => {
					p.order.push(path);
					p.fields[path] = { label: "Document" };
				}),
			),
		).toEqual([]);
	});

	test("the served contracts pass the validator (#368)", () => {
		class Payee extends entityOf(
			blueprintOf((ctx) => ({
				name: ctx.string,
				bank: blueprintOf(() => ({ iban: ctx.string })),
				status: ctx.enumOf(["on", "off"]),
				document: ctx.string,
			})),
			{
				name: "Payee",
				sensitive: ["bank", "status", "document"],
				presentation: {
					label: "payee",
					title: "{name}",
					columns: ["name", "createdAt"],
					order: ["bank", "status", "name"],
					fields: { bank: { label: "Bank" }, status: { label: "State" } },
				},
			},
		) {}
		const Read = useCaseOf({
			name: "ReadPayee",
			blueprint: blueprintOf((ctx) => ({ "price.gte": ctx.number })),
			response: blueprintOf(() => ({ payee: Payee })),
			presentation: { order: ["price.gte"] },
			steps: [{ return: { payee: null as never } }] as never,
		});
		const output = outputOf({
			name: "Api",
			commands: [commandOf({ name: "Api", useCases: { read: Read as never } })],
		});
		const document = contractsDocumentOf(output.operations, {}) as Any;
		expect(document.entities.Payee.presentation.order).toContain("bank");
		expect(validateSpec(document)).toEqual([]);
	});
});
