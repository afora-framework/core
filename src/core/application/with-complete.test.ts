import { describe, expect, test } from "bun:test";
import {
	applicationOf,
	blueprintOf,
	entityOf,
	InvalidApplicationDeclaration,
	inMemoryProvider,
	repositoryOf,
} from "../../index";

class Payment extends entityOf(blueprintOf((ctx) => ({ title: ctx.string }))) {}
const Payments = repositoryOf({
	entity: Payment,
	actions: ["create", "findById", "findMany"],
});
class Refund extends entityOf(blueprintOf((ctx) => ({ title: ctx.string }))) {}
const Refunds = repositoryOf({
	entity: Refund,
	actions: ["create", "count"],
});

function shop() {
	return applicationOf({
		name: "shop",
		entities: { Payment },
		repositories: { Payments },
		provider: inMemoryProvider(),
	});
}

const create = async (payment: Payment) => payment;
const findById = async () => undefined;
const findMany = async () => [];

/** What `with` throws for `fake` under `complete`, or undefined. */
function thrownBy(fake: object, complete: unknown): unknown {
	try {
		(shop().with as unknown as (replacements: object, options: object) => void)(
			{ repositories: { Payments: fake } },
			{ complete },
		);
	} catch (error) {
		return error;
	}
	return undefined;
}

describe("app.with without complete: a partial fake falls through (#176)", () => {
	test("an action the fake leaves out runs on the real repository (#176)", async () => {
		const app = shop().with({
			repositories: { Payments: { findMany: async () => [] } },
		});
		const created = await app.repositories.Payments.create(
			new Payment({ title: "kept" }),
		);
		expect(created.title).toBe("kept");
		expect(await app.repositories.Payments.findMany()).toEqual([]);
	});
});

describe("app.with(..., { complete: true }) (#176)", () => {
	test("a fake that lacks declared actions throws InvalidApplicationDeclaration naming each (#176)", () => {
		const error = thrownBy({ create }, true) as {
			name: string;
			message: string;
		};
		expect(error).toBeInstanceOf(InvalidApplicationDeclaration);
		expect(error.message).toContain("Payments");
		expect(error.message).toContain("findById");
		expect(error.message).toContain("findMany");
		expect(error.message).not.toContain("lacks create");
	});

	test("the message says what complete asks for (#176)", () => {
		const error = thrownBy({}, true) as { message: string };
		expect(error).toBeInstanceOf(InvalidApplicationDeclaration);
		expect(error.message).toContain("complete");
		for (const action of ["create", "findById", "findMany"]) {
			expect(error.message).toContain(action);
		}
	});

	test("a fake with every declared action passes, and replaces them all (#176)", async () => {
		const app = (
			shop().with as unknown as (
				replacements: object,
				options: object,
			) => ReturnType<typeof shop>
		)(
			{ repositories: { Payments: { create, findById, findMany } } },
			{ complete: true },
		);
		expect(await app.repositories.Payments.findMany()).toEqual([]);
		expect(await app.repositories.Payments.findById("x" as never)).toBe(
			undefined as never,
		);
	});

	test("complete: false-like options leave a partial fake alone (#176)", () => {
		expect(() =>
			(
				shop().with as unknown as (
					replacements: object,
					options: object,
				) => void
			)({ repositories: { Payments: { create } } }, {}),
		).not.toThrow();
	});
});

describe("app.with(..., { complete: [keys] }) (#176)", () => {
	function twoRepositories() {
		return applicationOf({
			name: "shop",
			entities: { Payment, Refund },
			repositories: { Payments, Refunds },
			provider: inMemoryProvider(),
		});
	}
	const withOf = (app: ReturnType<typeof twoRepositories>) =>
		app.with as unknown as (replacements: object, options: object) => void;

	test("only the named repositories are held to every action (#176)", () => {
		const app = twoRepositories();
		expect(() =>
			withOf(app)(
				{ repositories: { Payments: { create }, Refunds: { create } } },
				{ complete: ["Refunds"] },
			),
		).toThrow(InvalidApplicationDeclaration);
		expect(() =>
			withOf(app)(
				{
					repositories: {
						Payments: { create },
						Refunds: { create, count: async () => 0 },
					},
				},
				{ complete: ["Refunds"] },
			),
		).not.toThrow();
	});

	test("the error names the repository and the action it lacks (#176)", () => {
		let error: unknown;
		try {
			withOf(twoRepositories())(
				{ repositories: { Refunds: { create } } },
				{ complete: ["Refunds"] },
			);
		} catch (caught) {
			error = caught;
		}
		const { message } = error as { message: string };
		expect(message).toContain("Refunds");
		expect(message).toContain("count");
	});
});

describe("the complete option is typed (#176)", () => {
	test("it takes true or the keys of the repositories, not other keys (#176)", () => {
		const app = shop();
		const full = { create, findById, findMany };
		expect(() =>
			app.with({ repositories: { Payments: full } }, { complete: true }),
		).not.toThrow();
		expect(() =>
			app.with(
				{ repositories: { Payments: full } },
				{ complete: ["Payments"] },
			),
		).not.toThrow();
		expect(() =>
			app.with(
				{ repositories: { Payments: full } },
				// @ts-expect-error: not a repository of the application
				{ complete: ["Refunds"] },
			),
		).toThrow();
	});
});
