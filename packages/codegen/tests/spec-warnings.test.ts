import { describe, expect, test } from "bun:test";
import type { ResolvedSpec, Spec } from "../src";
import { specWarnings, validateSpec } from "../src";
import { ticketSalesSpec } from "./fixtures";

// biome-ignore lint/suspicious/noExplicitAny: a spec the tests change
type Draft = Record<string, any>;

const draft = (patch: (spec: Draft) => void = () => {}): Spec => {
	const copy = structuredClone(ticketSalesSpec) as Draft;
	patch(copy);
	return copy as Spec;
};

const at = (spec: unknown, extended?: Record<string, ResolvedSpec>) =>
	specWarnings(spec, extended).map(
		(issue) => `${issue.code}@${issue.path.join(".")}`,
	);

describe("specWarnings", () => {
	test("the fixture is a valid spec", () => {
		expect(validateSpec(draft())).toEqual([]);
	});

	test("specWarnings flags a count-then-create use case in a command without transaction (#425)", () => {
		const warnings = specWarnings(draft());
		expect(
			warnings.map((issue) => `${issue.code}@${issue.path.join(".")}`),
		).toEqual([
			"read_then_write_without_transaction@commands.Sales.useCases.buy",
		]);
		const [warning] = warnings;
		expect(warning?.message).toContain('"BuyTicket"');
		expect(warning?.message).toContain("ensure notEquals");
		expect(warning?.message).toContain('"transaction": true');
	});

	test("specWarnings is silent when the holding command sets transaction: true (#425)", () => {
		expect(
			at(
				draft((spec) => {
					spec.commands.Sales.transaction = true;
				}),
			),
		).toEqual([]);
	});

	test("specWarnings flags the command without transaction when the flag is on another command (#425)", () => {
		const spec = draft((spec) => {
			// The use case is held by two commands, and only one of them runs it in a transaction.
			spec.commands.Sales.transaction = true;
			spec.commands.Agenda.useCases.buy = "BuyTicket";
		});
		expect(at(spec)).toEqual([
			"read_then_write_without_transaction@commands.Agenda.useCases.buy",
		]);
	});

	const calling = (steps: unknown[], more: Draft = {}) =>
		draft((spec) => {
			spec.useCases.Outer = {
				input: { fields: { eventId: "id" } },
				response: { fields: { ok: "boolean" } },
				dependencies: {
					buy: "BuyTicket",
					tickets: "Tickets",
					add: "AddTicket",
				},
				implementation: { steps },
			};
			spec.useCases.AddTicket = { generic: "create", repository: "Tickets" };
			spec.commands.Sales.useCases = { outer: "Outer" };
			Object.assign(spec, more);
		});
	const OUTER =
		"read_then_write_without_transaction@commands.Sales.useCases.outer";
	const count = [
		{ find: "tickets.count", as: "sold" },
		{ ensure: "lessThan", value: "$sold", other: 3, error: "SoldOut" },
	];

	test("specWarnings follows a call into a use case of steps (#466)", () => {
		const spec = calling([{ call: "buy", input: {}, as: "bought" }]);
		expect(at(spec)).toEqual([OUTER]);
		expect(specWarnings(spec)[0]?.message).toContain('"BuyTicket"');
	});

	test("specWarnings flags a check followed by a call that writes (#466)", () => {
		expect(at(calling([...count, { call: "add", input: {} }]))).toEqual([
			OUTER,
		]);
		// The write comes first, so the check holds nothing it wrote.
		expect(at(calling([{ call: "add", input: {} }, ...count]))).toEqual([]);
	});

	test("specWarnings is silent for findBy + ensure absent + create (unique key) (#425)", () => {
		const spec = draft((spec) => {
			spec.commands.Accounts.transaction = false;
		});
		expect(at(spec)).not.toContain(
			"read_then_write_without_transaction@commands.Accounts.useCases.register",
		);
	});

	test("specWarnings is silent for findById + ensure exists + update (#425)", () => {
		expect(at(draft())).not.toContain(
			"read_then_write_without_transaction@commands.Agenda.useCases.rename",
		);
	});

	test("specWarnings is silent for an owner check against the context before update (#425)", () => {
		const spec = draft((spec) => {
			spec.entities.Event.fields.organizerId = "string";
			spec.useCases.Rename.context = { fields: { userId: "string" } };
			spec.useCases.Rename.implementation.steps.splice(2, 0, {
				ensure: "equals",
				value: "$event.organizerId",
				other: "$context.userId",
				error: "EventNotFound",
			});
		});
		expect(validateSpec(spec)).toEqual([]);
		expect(at(spec)).not.toContain(
			"read_then_write_without_transaction@commands.Agenda.useCases.rename",
		);
	});

	test("specWarnings flags a count against a limit from the context before create (#425)", () => {
		const spec = draft((spec) => {
			spec.useCases.BuyTicket.context = { fields: { quota: "integer" } };
			spec.useCases.BuyTicket.implementation.steps[3] = {
				ensure: "lessThan",
				value: "$sold",
				other: "$context.quota",
				error: "EventSoldOut",
			};
		});
		expect(validateSpec(spec)).toEqual([]);
		const warnings = specWarnings(spec);
		expect(
			warnings.map((issue) => `${issue.code}@${issue.path.join(".")}`),
		).toEqual([
			"read_then_write_without_transaction@commands.Sales.useCases.buy",
		]);
		expect(warnings[0]?.message).toContain("ensure lessThan");
	});

	test("specWarnings flags a check on the state of what was read before a write (#425)", () => {
		const spec = draft((spec) => {
			spec.entities.Event.fields.open = "boolean";
			spec.useCases.Rename.implementation.steps.splice(2, 0, {
				ensure: "true",
				value: "$event.open",
				error: "EventNotFound",
			});
		});
		expect(validateSpec(spec)).toEqual([]);
		expect(at(spec)).toContain(
			"read_then_write_without_transaction@commands.Agenda.useCases.rename",
		);
	});

	test("specWarnings ignores import use cases (#425)", () => {
		const spec = draft((spec) => {
			spec.useCases.BuyTicket.implementation = {
				import: "../handlers/buy.ts#BuyTicket",
			};
		});
		expect(at(spec)).toEqual([]);
	});

	test("specWarnings flags an ensure lessThan on a count before create (#425)", () => {
		const spec = draft((spec) => {
			spec.useCases.BuyTicket.implementation.steps[3].ensure = "lessThan";
		});
		const warnings = specWarnings(spec);
		expect(
			warnings.map((issue) => `${issue.code}@${issue.path.join(".")}`),
		).toEqual([
			"read_then_write_without_transaction@commands.Sales.useCases.buy",
		]);
		expect(warnings[0]?.message).toContain("ensure lessThan");
	});

	test("specWarnings follows a use case declared in a spec the root extends (#425)", () => {
		const { useCases, ...rest } = draft() as Draft;
		const base: ResolvedSpec = {
			spec: { version: 1, useCases } as unknown as Spec,
		};
		expect(at(rest, { "./base.json": base })).toEqual([
			"read_then_write_without_transaction@commands.Sales.useCases.buy",
		]);
	});

	test("specWarnings never throws, whatever it is given (#425)", () => {
		for (const input of [
			null,
			42,
			"afora",
			[],
			{ commands: 1 },
			{ commands: { A: null } },
			{ commands: { A: { useCases: { op: "Missing" } } } },
			{ commands: { A: { useCases: { op: 3 } } }, useCases: 1 },
			{
				commands: { A: { useCases: { op: "B" } } },
				useCases: {
					B: { implementation: { steps: [null, 1, { ensure: 2 }] } },
				},
			},
		]) {
			expect(specWarnings(input)).toEqual([]);
		}
	});

	test("validateSpec is unchanged: a spec with only warnings is valid (#425)", () => {
		const spec = draft();
		expect(specWarnings(spec).length).toBe(1);
		expect(validateSpec(spec)).toEqual([]);
	});
});
