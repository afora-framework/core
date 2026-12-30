import { describe, expect, test } from "bun:test";
import {
	declaredPresentationOf,
	presentationOf,
	presented,
} from "../../experimental";
import {
	applicationOf,
	blueprintOf,
	commandOf,
	entityOf,
	outputOf,
	recordOf,
	repositoryOf,
	StdUseCases,
	useCaseOf,
} from "../../index";
import { contractsDocumentOf } from "../output/contracts";

const Address = blueprintOf((ctx) => ({ city: ctx.string }));

class Customer extends entityOf(
	blueprintOf((ctx) => ({
		slug: ctx.slug,
		fullName: ctx.string,
		secret: ctx.string,
		document: ctx.string,
		address: Address,
		status: ctx.enumOf(["open", "paid"]),
		tags: ctx.listOf(ctx.string),
	})),
	{ name: "OrderCustomer", sensitive: ["secret"] },
) {}

const declare = (presentation: unknown) =>
	entityOf(
		blueprintOf((ctx) => ({
			name: ctx.string,
			password: ctx.password,
			address: Address,
		})),
		{
			name: "Person",
			...(presentation === undefined
				? {}
				: { presentation: presentation as never }),
		},
	);

describe("presentation in core", () => {
	test("refuses an unknown key with the nearest name (#368)", () => {
		expect(() => declare({ columns: ["nmae"] })).toThrow(
			'presentation.columns.0: "nmae" is not a key here.',
		);
		expect(() => declare({ title: "{address.cty}" })).toThrow(
			'Did you mean "address.city"?',
		);
		expect(() => declare({ fields: { Name: {} } })).toThrow(
			'Did you mean "name"?',
		);
	});

	test("refuses a sensitive key where it would be shown (#368)", () => {
		for (const presentation of [
			{ columns: ["password"] },
			{ search: ["password"] },
			{ filters: ["password"] },
			{ title: "{password}" },
			{ fields: { password: { values: { a: "A" } } } },
		]) {
			expect(() => declare(presentation)).toThrow("is sensitive");
		}
		// Its label is what a form calls it, and shows nothing.
		const Person = declare({ fields: { password: { label: "Senha" } } });
		expect(presentationOf(Person).fields).not.toHaveProperty("password");
		expect(presentationOf(Person).order).not.toContain("password");
	});

	test("refuses a filter on what a repository cannot match (#368)", () => {
		expect(() => declare({ filters: ["address"] })).toThrow("cannot filter");
		expect(() => declare({ filters: ["address.city"] })).toThrow(
			"cannot filter",
		);
	});

	test("refuses long, empty and control texts (#368)", () => {
		for (const label of ["x".repeat(201), "", "a\nb", { nope_: "a" }]) {
			expect(() => declare({ label })).toThrow("presentation.label");
		}
	});

	test("an entity without one gets the defaults (#368)", () => {
		const computed = presentationOf(Customer);
		expect(computed.label).toEqual({
			one: "order customer",
			many: "order customers",
		});
		expect(computed.title).toBe("{slug}");
		expect(computed.columns).toEqual([
			"slug",
			"fullName",
			"document",
			"status",
		]);
		expect(computed.search).toEqual([]);
		expect(computed.filters).toEqual([]);
		expect(computed.fields.fullName).toEqual({ label: "Full name" });
		expect(computed.fields.createdAt).toEqual({ label: "Created at" });
		expect(computed.fields.status).toEqual({
			label: "Status",
			values: { open: "Open", paid: "Paid" },
		});
		expect(JSON.stringify(computed)).not.toContain("secret");
	});

	test("what is declared replaces its default, and no other (#368)", () => {
		const Order = entityOf(
			blueprintOf((ctx) => ({
				number: ctx.integer,
				status: ctx.enumOf(["open", "paid"]),
			})),
			{
				name: "Order",
				presentation: {
					title: "Order #{number}",
					order: ["status"],
					fields: {
						status: { values: { open: { en: "Open", pt: "Aberto" } } },
					},
				},
			},
		);
		const computed = presentationOf(Order);
		expect(computed.title).toBe("Order #{number}");
		expect(computed.order).toEqual(["status", "number"]);
		expect(computed.fields.status?.values).toEqual({
			open: { en: "Open", pt: "Aberto" },
			paid: "Paid",
		});
	});

	test("changes nothing of how an entity parses (#368)", () => {
		const Person = declare({ label: "person", columns: ["name"] });
		const Plain = declare(undefined);
		expect(Person.safeParse({}).issues).toEqual(Plain.safeParse({}).issues);
	});

	const Login = useCaseOf({
		name: "LogIn",
		blueprint: blueprintOf((ctx) => ({ email: ctx.email, code: ctx.string })),
		response: blueprintOf((ctx) => ({ ok: ctx.boolean })),
		presentation: { label: "Sign in", order: ["code"] },
		steps: [{ return: { ok: true } }],
	});

	test("a use case and a blueprint carry one, checked (#368)", () => {
		expect(presentationOf(Login)).toMatchObject({
			label: "Sign in",
			order: ["code", "email"],
			columns: [],
		});
		const Point = presented(
			blueprintOf((ctx) => ({ x: ctx.number })),
			{ title: "{x}" },
		);
		expect(declaredPresentationOf(Point)).toEqual({ title: "{x}" });
		expect(() => presented(Login, { order: ["cod"] })).toThrow(
			'Did you mean "code"?',
		);
	});

	test("reaches describe() and the served contracts (#368)", () => {
		const Note = entityOf(
			blueprintOf((ctx) => ({ body: ctx.string })),
			{
				name: "Note",
				presentation: { label: "note", columns: ["body", "createdAt"] },
			},
		);
		const app = applicationOf({
			name: "a",
			entities: { Note },
			useCases: { LogIn: Login },
		}).describe();
		expect(app.entities.Note?.presentation).toEqual({
			label: "note",
			columns: ["body", "createdAt"],
		});
		expect(app.useCases.LogIn?.presentation?.label).toBe("Sign in");

		const serve = (access?: { scopes: string[] }) => {
			const Read = useCaseOf({
				name: "Read",
				blueprint: blueprintOf(() => ({})),
				response: blueprintOf(() => ({ note: Note })),
				presentation: { label: "Read it" },
				...(access === undefined ? {} : { access }),
				steps: [{ return: { note: null as never } }] as never,
			});
			const output = outputOf({
				name: "Api",
				commands: [
					commandOf({ name: "Api", useCases: { read: Read as never } }),
				],
			});
			return contractsDocumentOf(output.operations, {
				contracts: { access: "all" },
			}) as never as {
				entities: Record<string, { presentation?: unknown }>;
				useCases: Record<string, { presentation?: unknown }>;
			};
		};
		const open = serve();
		expect(open.entities.Note?.presentation).toEqual({
			label: "note",
			columns: ["body", "createdAt"],
		});
		expect(open.useCases.Read?.presentation).toEqual({ label: "Read it" });
		// To a caller without access, the description is what it was.
		const guarded = serve({ scopes: ["read"] });
		expect(guarded.entities.Note?.presentation).toBeUndefined();
		expect(guarded.useCases.Read?.presentation).toBeUndefined();
	});
});

describe("what is below a sensitive key", () => {
	const Bank = blueprintOf((ctx) => ({ iban: ctx.string, pin: ctx.password }));
	class Payee extends entityOf(
		blueprintOf((ctx) => ({ name: ctx.string, bank: Bank })),
		{ name: "Payee", sensitive: ["bank"] },
	) {}
	const holder = (presentation: unknown) =>
		entityOf(
			blueprintOf((ctx) => ({ note: ctx.string, who: Payee })),
			{ name: "Holder", presentation: presentation as never },
		);

	test("is named by no part of a declaration (#368)", () => {
		for (const presentation of [
			{ order: ["who.bank.iban"] },
			{ fields: { "who.bank.iban": { label: "IBAN" } } },
			{ columns: ["who.bank.iban"] },
			{ title: "{who.bank.iban}" },
		]) {
			expect(() => holder(presentation)).toThrow("is inside a sensitive key");
		}
		// The key itself keeps its label and its place, for a form.
		expect(() =>
			holder({
				order: ["who.bank"],
				fields: { "who.bank": { label: "Bank" } },
			}),
		).not.toThrow();
		const Pay = useCaseOf({
			name: "Pay",
			blueprint: blueprintOf((ctx) => ({
				s: blueprintOf(() => ({ k: ctx.password })),
			})),
			response: blueprintOf((ctx) => ({ ok: ctx.boolean })),
			steps: [{ return: { ok: true } }],
		});
		expect(() => presented(Pay, { order: ["s.k"] })).not.toThrow();
		expect(presentationOf(Pay).fields).not.toHaveProperty(["s.k"]);
		expect(presentationOf(Pay).order).not.toContain("s.k");
		// The keys the input takes from a record are masked as that record says.
		const Send = useCaseOf({
			name: "Send",
			blueprint: Payee.blueprint,
			response: blueprintOf((ctx) => ({ ok: ctx.boolean })),
			steps: [{ return: { ok: true } }],
		});
		expect(() => presented(Send, { order: ["bank.iban"] })).toThrow(
			"is inside a sensitive key",
		);
	});

	test("is in nothing presentationOf gives, however late it was said (#368)", () => {
		const Card = blueprintOf((ctx) => ({
			holder: ctx.string,
			safe: blueprintOf(() => ({ code: ctx.string })),
		}));
		presented(Card, {
			title: "{safe.code}",
			columns: ["holder", "safe.code"],
			order: ["safe.code", "holder"],
			fields: { "safe.code": { label: "Code" } },
		});
		recordOf(Card, { name: "StoredCard", sensitive: ["safe"] });
		const shown = presentationOf(Card);
		expect(shown.fields).not.toHaveProperty(["safe.code"]);
		expect(shown.order).toEqual(["holder"]);
		expect(shown.columns).toEqual(["holder"]);
		expect(shown.title).toBeUndefined();
	});

	test("counts a key sensitive in any variant that has it (#368)", () => {
		const Hidden = blueprintOf((ctx) => ({
			in: blueprintOf(() => ({ a: ctx.password })),
		}));
		const Open = blueprintOf((ctx) => ({
			in: blueprintOf(() => ({ a: ctx.string })),
		}));
		const Choice = blueprintOf((ctx) => ({
			pay: ctx.variantOf("kind", { hidden: Hidden, open: Open }),
		}));
		expect(() => presented(Choice, { columns: ["pay.in.a"] })).toThrow(
			"is sensitive",
		);
	});
});

describe("what a presentation names and says", () => {
	test("a key with a dot in its name is named whole (#368)", () => {
		const Search = useCaseOf({
			name: "Search",
			blueprint: blueprintOf((ctx) => ({ "price.gte": ctx.number })),
			response: blueprintOf((ctx) => ({ ok: ctx.boolean })),
			presentation: {
				order: ["price.gte"],
				fields: { "price.gte": { label: "From" } },
			},
			steps: [{ return: { ok: true } }],
		});
		expect(presentationOf(Search).fields["price.gte"]).toEqual({
			label: "From",
		});
	});

	test("a text has no control, direction or separator character (#368)", () => {
		for (const code of [0x85, 0x9b, 0x2028, 0x2029, 0x202e, 0x2066, 0xd800]) {
			const label = `a${String.fromCharCode(code)}b`;
			expect(() => declare({ fields: { name: { label } } })).toThrow(
				"Expected a text",
			);
		}
		expect(() => declare({ label: "ok \u{1F600} é" })).not.toThrow();
	});

	test("a standard use case takes a label alone (#368)", () => {
		class Page extends entityOf(
			blueprintOf((ctx) => ({ name: ctx.string })),
			{
				name: "Page",
			},
		) {}
		const Pages = repositoryOf({ entity: Page, actions: ["create"] });
		const Create = StdUseCases.context.create(Pages);
		expect(() => presented(Create, { label: "New" })).not.toThrow();
		expect(() => presented(Create, { order: ["name"] })).toThrow(
			"its factory makes",
		);
		expect(() =>
			presented(class extends Create {}, { fields: { name: {} } }),
		).toThrow("its factory makes");
	});
});

describe("the served contracts and a held entity", () => {
	test("carry its presentation whatever the order of the use cases (#368)", () => {
		class Part extends entityOf(
			blueprintOf((ctx) => ({ name: ctx.string })),
			{
				name: "Part",
				presentation: { label: "part" },
			},
		) {}
		class Whole extends entityOf(
			blueprintOf(() => ({ part: Part })),
			{
				name: "Whole",
				presentation: { label: "whole" },
			},
		) {}
		const read = (name: string, access?: { scopes: string[] }) =>
			useCaseOf({
				name,
				blueprint: blueprintOf(() => ({})),
				response: blueprintOf(() => ({ whole: Whole })),
				...(access === undefined ? {} : { access }),
				steps: [{ return: { whole: null as never } }] as never,
			});
		const output = outputOf({
			name: "Api",
			commands: [
				commandOf({
					name: "Api",
					useCases: {
						guarded: read("Guarded", { scopes: ["a"] }) as never,
						open: read("Open") as never,
					},
				}),
			],
		});
		const document = contractsDocumentOf(output.operations, {
			contracts: { access: "all" },
		}) as never as { entities: Record<string, { presentation?: unknown }> };
		expect(document.entities.Part?.presentation).toEqual({ label: "part" });
		expect(document.entities.Whole?.presentation).toEqual({ label: "whole" });
	});
});

describe("a filter a repository refuses (#368)", () => {
	const Order = () =>
		entityOf(
			blueprintOf((ctx) => ({
				number: ctx.string,
				status: ctx.string,
				customer: ctx.string,
			})),
			{
				name: "Order",
				presentation: { filters: ["id", "status", "customer"] },
			},
		);
	const appOf = (scans: "allow" | "reject", indexed: boolean) => {
		const Entity = Order();
		const Orders = repositoryOf({
			entity: Entity,
			actions: ["findMany"],
			scans,
			indexes: {
				byStatus: { where: ["status"] },
				...(indexed ? { byCustomer: { where: ["customer"] } } : {}),
			},
		});
		return () =>
			applicationOf({
				name: "shop",
				entities: { Order: Entity },
				repositories: { Orders },
			});
	};

	test("is refused when the application is made (#368)", () => {
		expect(appOf("reject", false)).toThrow(
			'entities.Order.presentation.filters.2: The repository cannot filter by "customer".',
		);
	});

	test("is accepted when an index serves it, or a scan is allowed (#368)", () => {
		expect(appOf("reject", true)).not.toThrow();
		expect(appOf("allow", false)).not.toThrow();
	});
});
