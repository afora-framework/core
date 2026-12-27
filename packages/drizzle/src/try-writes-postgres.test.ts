import { afterAll, beforeAll, expect, test } from "bun:test";
import {
	blueprintOf,
	commandOf,
	ExceptionLayers,
	entityOf,
	exceptionOf,
	repositoryOf,
	useCaseOf,
} from "@afora/core";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { drizzleProvider, drizzleTableOf } from "./index";

const Refused = exceptionOf({
	layer: ExceptionLayers.UseCase,
	name: "Refused",
	message: "It was refused.",
});

class Plan extends entityOf(
	blueprintOf((ctx) => ({ status: ctx.string, used: ctx.integer })),
	{ name: "Plan", change: ["status", "used"] },
) {}
class Seat extends entityOf(
	blueprintOf((ctx) => ({ planId: ctx.string })),
	{ name: "Seat" },
) {}

const client = new PGlite();
beforeAll(async () => {
	const identity =
		'id text PRIMARY KEY, "createdAt" text NOT NULL, "updatedAt" text, "deletedAt" text';
	await client.exec(`
		CREATE TABLE plan (${identity}, status text NOT NULL, used integer NOT NULL);
		CREATE TABLE seat (${identity}, "planId" text NOT NULL);
	`);
}, 30_000);
afterAll(() => client.close());

test("on Postgres, a locked find with include, an increment and a patch are undone with their try (#607, #605, #606, #608, #355)", async () => {
	const provider = drizzleProvider({
		db: drizzle({ client }),
		tables: {
			Plan: drizzleTableOf(Plan, { dialect: "postgres" }),
			Seat: drizzleTableOf(Seat, { dialect: "postgres" }),
		},
	});
	const Plans = repositoryOf({
		entity: Plan,
		provider,
		actions: ["create", "findById", "increment", "patch"],
	});
	const Seats = repositoryOf({
		entity: Seat,
		provider,
		actions: ["create", "findMany", "count"],
		parents: { planId: { repository: Plans, onDelete: "restrict" } },
	});
	class Take extends useCaseOf({
		name: "Take",
		blueprint: blueprintOf((ctx) => ({ id: ctx.string, fail: ctx.boolean })),
		response: blueprintOf((ctx) => ({ seats: ctx.integer })),
		dependencies: { plans: Plans, seats: Seats },
		errors: [Refused],
		steps: [
			{
				try: [
					{
						find: "plans.findById",
						args: ["$input.id"],
						include: { seats: { count: true } },
						lock: true,
						as: "plan",
					},
					{ ensure: "exists", value: "$plan", error: Refused },
					{ increment: "plans", id: "$plan.entity.id", by: { used: 1 } },
					{ patch: "plans", id: "$plan.entity.id", set: { status: "busy" } },
					{ build: Seat, values: { planId: "$input.id" }, as: "seat" },
					{ create: "seats", value: "$seat" },
					{ ensure: "false", value: "$input.fail", error: Refused },
					{ return: { seats: "$plan.seats" } },
				],
				catch: [
					{
						on: ["Refused"],
						steps: [
							{ increment: "plans", id: "$input.id", by: { used: 10 } },
							{ return: { seats: -1 } },
						],
					},
				],
			},
		],
	}) {}
	const Taking = commandOf({
		name: "Taking",
		transaction: true,
		useCases: { take: Take },
	});
	const { id } = await Plans.create({ status: "idle", used: 0 });
	const stored = async () => {
		const plan = await Plans.findById(id);
		return [plan?.status, plan?.used, await Seats.count()];
	};
	expect({ ...(await Taking.run("take", { id, fail: true })) }).toEqual({
		seats: -1,
	});
	expect(await stored()).toEqual(["idle", 10, 0]);
	expect({ ...(await Taking.run("take", { id, fail: false })) }).toEqual({
		seats: 0,
	});
	expect(await stored()).toEqual(["busy", 11, 1]);
}, 30_000);
