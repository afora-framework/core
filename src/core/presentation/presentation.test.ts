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
