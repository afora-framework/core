import { describe, expect, test } from "bun:test";
import {
	blueprintOf,
	commandOf,
	ExceptionLayers,
	entityOf,
	exceptionOf,
	inMemoryProvider,
	repositoryOf,
} from "../../../index";
import { RUNNERS } from "./steps.fixtures";

const Refused = exceptionOf({
	layer: ExceptionLayers.UseCase,
	name: "Refused",
	message: "It was refused.",
});

class Plan extends entityOf(
	blueprintOf((ctx) => ({
		status: ctx.string,
		used: ctx.integer,
		failed: ctx.integer,
	})),
	{ name: "Plan", change: ["status", "used", "failed"] },
) {}
class Seat extends entityOf(
	blueprintOf((ctx) => ({ planId: ctx.string })),
	{ name: "Seat" },
) {}

describe.each(RUNNERS)(
	"the atomic writes in a try, on %s",
	(_, { stepsCase }) => {
		const setup = async (transaction: boolean) => {
			const provider = inMemoryProvider();
			const Plans = repositoryOf({
				entity: Plan,
				provider,
				actions: ["findById", "create", "increment", "patch"],
			});
			const Seats = repositoryOf({
				entity: Seat,
				provider,
				parents: { planId: { repository: Plans, onDelete: "restrict" } },
				actions: ["create", "count", "findMany"],
			});
			const find = {
				find: "plans.findById",
				args: ["$input.id"],
				include: { seats: { count: true } },
				...(transaction ? { lock: true } : {}),
				as: "plan",
			};
			const Take = stepsCase({
				blueprint: blueprintOf((ctx) => ({
					id: ctx.string,
					fail: ctx.boolean,
				})),
				response: blueprintOf((ctx) => ({
					status: ctx.string,
					used: ctx.integer,
					failed: ctx.integer,
				})),
				dependencies: { plans: Plans, seats: Seats },
				errors: [Refused],
				steps: [
					{
						try: [
							find,
							{ ensure: "exists", value: "$plan", error: Refused },
							{
								ensure: "lessThan",
								value: "$plan.seats",
								other: 2,
								error: Refused,
							},
							{ increment: "plans", id: "$plan.entity.id", by: { used: 1 } },
							{
								patch: "plans",
								id: "$plan.entity.id",
								set: { status: "busy" },
								where: { status: "idle" },
								as: "taken",
							},
							{ ensure: "exists", value: "$taken", error: Refused },
							{ build: Seat, values: { planId: "$input.id" }, as: "seat" },
							{ create: "seats", value: "$seat" },
							{ ensure: "false", value: "$input.fail", error: Refused },
						],
						catch: [
							{
								on: ["Refused"],
								steps: [
									{ increment: "plans", id: "$input.id", by: { failed: 1 } },
								],
							},
						],
					},
					{ ...find, as: "after" },
					{
						return: {
							status: "$after.entity.status",
							used: "$after.entity.used",
							failed: "$after.entity.failed",
						},
					},
				],
			} as never);
			const Taking = commandOf({
				name: "Taking",
				transaction,
				useCases: { take: Take },
			} as never) as unknown as {
				run(operation: string, input: object): Promise<object>;
			};
			const { id } = await Plans.create({ status: "idle", used: 0, failed: 0 });
			return {
				take: (fail: boolean) => Taking.run("take", { id, fail }),
				seats: () => Seats.count(),
			};
		};

		test("are undone with its transaction, and those of the catch stay (#607, #605, #608, #606, #355)", async () => {
			const { take, seats } = await setup(true);
			expect(await take(true)).toEqual({ status: "idle", used: 0, failed: 1 });
			expect(await seats()).toBe(0);
			expect(await take(false)).toEqual({ status: "busy", used: 1, failed: 1 });
			expect(await seats()).toBe(1);
			// The `where` of the patch finds none now: what came before it is undone.
			expect(await take(false)).toEqual({ status: "busy", used: 1, failed: 2 });
			expect(await seats()).toBe(1);
		});

		test("stay without a transaction, as every write of a try does (#607, #605, #608)", async () => {
			const { take, seats } = await setup(false);
			expect(await take(true)).toEqual({ status: "busy", used: 1, failed: 1 });
			expect(await seats()).toBe(1);
		});
	},
);
