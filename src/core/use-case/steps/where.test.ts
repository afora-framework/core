import { describe, expect, test } from "bun:test";
import { statusOf } from "../../../adapters";
import {
	blueprintOf,
	entityOf,
	inMemoryProvider,
	repositoryOf,
	useCaseOf,
} from "../../../index";

class Line extends entityOf(
	blueprintOf((ctx) => ({ ticketId: ctx.id, tag: ctx.string })),
	{ name: "Line" },
) {}
class Ticket extends entityOf(
	blueprintOf((ctx) => ({
		token: ctx.string,
		place: ctx.string,
		seat: ctx.optional.integer,
		kind: ctx.optionalOf(ctx.enumOf(["a", "b"])),
		data: ctx.optional.json,
	})),
	{ name: "Ticket", unique: ["token"], sensitive: ["token"], change: ["seat"] },
) {}

type Body = Record<string, unknown>;

/** What `find`, with `args` that read `$input.body`, gives over two tickets. */
async function setup() {
	const Tickets = repositoryOf({
		entity: Ticket,
		provider: inMemoryProvider(),
		actions: [
			"create",
			"findMany",
			"findPage",
			"findByToken",
			"findManyByPlace",
			"count",
			"exists",
			"patch",
		],
	});
	const Lines = repositoryOf({
		entity: Line,
		provider: inMemoryProvider(),
		actions: ["create", "findMany"],
		parents: { ticketId: { repository: Tickets, onDelete: "restrict" } },
	});
	for (const [place, seat] of [
		["x", 1],
		["y", 2],
	] as const) {
		const { id } = await Tickets.create({
			...{ token: `t-${place}`, place, seat },
			data: { gte: 1 },
		});
		await Lines.create({ ticketId: id, tag: place });
	}
	let made = 0;
	const run = (step: Body, body: Body, before: readonly Body[] = []) =>
		useCaseOf({
			name: `Read${++made}`,
			blueprint: blueprintOf((ctx) => ({ body: ctx.json })),
			response: blueprintOf((ctx) => ({ found: ctx.optional.json })),
			dependencies: { tickets: Tickets, lines: Lines },
			steps: [
				...before,
				{ ...step, as: "found" },
				{ run: "seen", fn: String, args: ["$found"], as: "seen" },
				{ return: { found: "$seen" } },
			],
		} as never).run({ body } as never) as Promise<{ found: string }>;
	return { run };
}

/** The status a sink answers for what `call` throws. */
const refusalOf = async (call: Promise<unknown>) => {
	const error = await call.then(
		() => undefined,
		(thrown: unknown) => thrown,
	);
	expect(error).toBeDefined();
	return statusOf(error);
};

const OPERATORS = [{ gte: "" }, { not: "" }, { in: "t-x" }, {}, { nope: 1 }];

describe("a value a reference gives is never an operator of a where", () => {
	test("each read refuses it as invalid input (#659)", async () => {
		const { run } = await setup();
		for (const key of ["token", "place", "seat", "kind", "id"]) {
			for (const given of OPERATORS) {
				const where = { [key]: "$input.body.v" };
				for (const read of ["count", "exists", "findMany", "findPage"]) {
					const call = run(
						{ find: `tickets.${read}`, args: [{ where }] },
						{ v: given },
					);
					expect([key, given, await refusalOf(call)]).toEqual([
						key,
						given,
						400,
					]);
				}
				const computed = { expr: { coalesce: ["$input.body.v", "none"] } };
				expect(
					await refusalOf(
						run(
							{
								find: "tickets.count",
								args: [{ where: { [key]: computed } }],
							},
							{ v: given },
						),
					),
				).toBe(400);
			}
		}
		for (const read of ["findByToken", "findManyByPlace"]) {
			for (const given of OPERATORS) {
				const call = run(
					{ find: `tickets.${read}`, args: ["$input.body.v"] },
					{ v: given },
				);
				expect(await refusalOf(call)).toBe(400);
			}
		}
	});

	test("the where of an include and of a patch refuse it too (#659)", async () => {
		const { run } = await setup();
		const ticket = {
			...{ find: "tickets.findByToken", args: ["t-x"], as: "ticket" },
		};
		for (const v of OPERATORS) {
			expect(
				await refusalOf(
					run(
						{
							find: "tickets.findMany",
							args: [{}],
							include: { lines: { where: { tag: "$input.body.v" } } },
						},
						{ v },
					),
				),
			).toBe(400);
			expect(
				await refusalOf(
					run(
						{
							patch: "tickets",
							id: "$ticket.id",
							set: { seat: 9 },
							where: { place: "$input.body.v" },
						},
						{ v },
						[ticket],
					),
				),
			).toBe(400);
		}
	});

	test("an end of a range, or a list, that does not fit is invalid input (#659)", async () => {
		const { run } = await setup();
		const count = (seat: unknown, v: unknown) =>
			run(
				{ find: "tickets.count", args: [{ where: { seat } }] },
				v === undefined ? {} : { v },
			);
		const v = "$input.body.v";
		for (const [seat, given] of [
			[{ gte: v }, "1"],
			[{ gte: v }, { not: 1 }],
			[{ lt: v }, 1.5],
			[{ in: v }, "1"],
			[{ in: v }, { gte: 1 }],
			[{ in: v }, [{ gte: 1 }]],
			[{ in: [v] }, { gte: 1 }],
		] as const) {
			expect([given, await refusalOf(count(seat, given))]).toEqual([
				given,
				400,
			]);
		}
		expect(await count({ gte: v }, 2)).toEqual({ found: "1" });
		expect(await count({ gte: v }, undefined)).toEqual({ found: "0" });
	});

	test("the operators the step writes, a list and an object that is a value are as before (#659)", async () => {
		const { run } = await setup();
		const count = (where: Body, body: Body) =>
			run({ find: "tickets.count", args: [{ where }] }, body);
		const v = "$input.body.v";
		expect(await count({ place: v }, { v: "x" })).toEqual({ found: "1" });
		expect(await count({ place: { in: v } }, { v: ["x", "y"] })).toEqual({
			found: "2",
		});
		expect(await count({ place: v }, { v: { in: ["x"] } })).toEqual({
			found: "1",
		});
		expect(await count({ data: v }, { v: { gte: 1 } })).toEqual({ found: "2" });
		expect(await count({ place: { literal: "x" } }, {})).toEqual({
			found: "1",
		});
	});

	test("the value of a not is one too, on a sensitive key as on any (#661)", async () => {
		const { run } = await setup();
		const count = (where: Body, given: unknown) =>
			run(
				{ find: "tickets.count", args: [{ where }] },
				given === undefined ? {} : { v: given },
			);
		const v = "$input.body.v";
		for (const key of ["token", "place", "kind", "seat"]) {
			for (const given of [...OPERATORS, { in: [] }, { not: { in: [] } }]) {
				for (const not of [
					v,
					{ expr: { coalesce: [v, "none"] } },
					{ in: v },
					{ in: [v] },
				]) {
					const found = await refusalOf(count({ [key]: { not } }, given));
					expect([key, not, given, found]).toEqual([key, not, given, 400]);
				}
			}
		}
		expect(await refusalOf(count({ seat: { not: v } }, "1"))).toBe(400);
		expect(await refusalOf(count({ kind: { not: v } }, "z"))).toBe(400);
		expect(await count({ token: { not: v } }, "t-x")).toEqual({ found: "1" });
		expect(await count({ token: { not: { in: v } } }, ["t-x"])).toEqual({
			found: "1",
		});
		expect(await count({ token: { not: v } }, undefined)).toEqual({
			found: "0",
		});
	});

	test("so are those of the branches of an or, and a branch itself (#661)", async () => {
		const { run } = await setup();
		const count = (or: unknown, given: unknown) =>
			run({ find: "tickets.count", args: [{ where: { or } }] }, { v: given });
		const v = "$input.body.v";
		for (const given of OPERATORS) {
			for (const branch of [
				{ token: v },
				{ token: { not: v } },
				{ place: "x", token: v },
			]) {
				expect(await refusalOf(count([{ place: "x" }, branch], given))).toBe(
					400,
				);
			}
			expect(await refusalOf(count([v], { token: given }))).toBe(400);
			expect(await refusalOf(count(v, [{ token: given }]))).toBe(400);
		}
		for (const given of [{}, "x", { nope: 1 }, { or: [{ place: "x" }] }]) {
			expect(await refusalOf(count([v], given))).toBe(400);
			expect(await refusalOf(count(v, [given]))).toBe(400);
		}
		expect(await refusalOf(count(v, { place: "x" }))).toBe(400);
		expect(await count([v, { place: "y" }], { place: "x" })).toEqual({
			found: "2",
		});
		expect(await count([{ token: v }, { seat: 2 }], "t-x")).toEqual({
			found: "2",
		});
		expect(await count(v, [{ place: "x" }])).toEqual({ found: "1" });
	});
});

test("a NUL the input gives to a where is invalid input", async () => {
	const { run } = await setup();
	const v = "x\0";
	for (const [step, body] of [
		[{ args: [{ where: { place: "$input.body.v" } }] }, { v }],
		[{ args: [{ where: { place: { in: "$input.body.v" } } }] }, { v: [v] }],
		[{ args: [{ where: { place: { in: ["$input.body.v"] } } }] }, { v }],
		[{ args: [{ where: { place: "$input.body.v" } }] }, { v: { in: [v] } }],
		[{ args: [{ where: { place: { gt: "$input.body.v" } } }] }, { v }],
		[{ args: [{ where: { place: { not: "$input.body.v" } } }] }, { v }],
		[{ args: [{ where: { data: { k: "$input.body.v" } } }] }, { v }],
		[{ args: [{ where: { or: [{ place: "$input.body.v" }] } }] }, { v }],
		[{ args: [{ where: { or: "$input.body.v" } }] }, { v: [{ place: v }] }],
		[{ find: "tickets.findManyByPlace", args: ["$input.body.v"] }, { v }],
		[{ find: "tickets.findByToken", args: ["$input.body.v"] }, { v }],
	] as const) {
		const call = run({ find: "tickets.findMany", ...step }, body);
		expect([step, await refusalOf(call)]).toEqual([step, 400]);
	}
});
