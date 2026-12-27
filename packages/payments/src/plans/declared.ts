import { propertyOf, UseCaseEntityConflict } from "@afora/core";
import { formulasOf } from "@afora/core/experimental";
import { type Static, Type } from "typebox";

const NAME = "^[a-z][A-Za-z0-9_-]*$";
const AMOUNT = Type.Union([
	Type.Integer({ minimum: 0 }),
	Type.Literal("unlimited"),
]);

const PlansSchema = Type.Record(
	Type.String({ pattern: NAME }),
	Type.Object(
		{
			/** The id of the price at the gateway; a plan without one is not sold. */
			price: Type.Optional(Type.String({ minLength: 1 })),
			seats: Type.Optional(
				Type.Union([Type.Integer({ minimum: 1 }), Type.Literal("unlimited")]),
			),
			limits: Type.Optional(
				Type.Record(Type.String({ pattern: NAME }), AMOUNT),
			),
			/** What the plan lets its tenants do: each is the scope `plan:<flag>`. */
			flags: Type.Optional(Type.Array(Type.String({ pattern: NAME }))),
		},
		{ additionalProperties: false },
	),
	{ additionalProperties: false },
);

/** The option `plans`: each plan by its name. */
export const PlansProperty = propertyOf({ name: "plans", schema: PlansSchema });

/** The plans as they are declared, by name. */
export type Plans = Static<typeof PlansSchema>;

/** How many a plan allows: a whole number, or no end. */
export type PlanAmount = number | "unlimited";

/** The plans an entity declares, and the one of a tenant that has none. */
export interface DeclaredPlans {
	readonly plans: Plans;
	readonly free: string;
}

const optionsOf = (
	entity: unknown,
	formula: string,
): Readonly<Record<string, unknown>> | undefined => {
	const applied = formulasOf(entity).find(({ name }) => name === formula);
	return applied === undefined ? undefined : (applied.options ?? {});
};

const known = new WeakMap<object, DeclaredPlans>();

/** The plans of `entity`, a class with the formula `planned`; `invalid` refuses what they say. */
export function plansOf(
	entity: object,
	invalid: (reason: string) => never = (reason) => {
		throw new TypeError(reason);
	},
): DeclaredPlans {
	const cached = known.get(entity);
	if (cached !== undefined) return cached;
	const options = optionsOf(entity, "planned");
	if (options === undefined) return invalid('it needs the formula "planned"');
	const plans = options.plans as Plans;
	const free = (options.free as string | undefined) ?? "free";
	if (!Object.hasOwn(plans, free)) {
		invalid(
			`plans has no "${free}", the plan of a tenant that has no other: declare it, or name another in free`,
		);
	}
	if (plans[free]?.price !== undefined) {
		invalid(`"${free}" is the plan nobody pays: leave its price out`);
	}
	const prices = Object.values(plans).flatMap(({ price }) => price ?? []);
	const twice = prices.find((price, index) => prices.indexOf(price) !== index);
	if (twice !== undefined) {
		invalid(`two plans have the price "${twice}", and one has to tell which`);
	}
	const declared = Object.freeze({ plans, free });
	known.set(entity, declared);
	return declared;
}

/** The meters of `entity`, a class with the formula `metered`, and how long each counts. */
export const metersOf = (
	entity: object,
): Readonly<Record<string, Period>> | undefined =>
	optionsOf(entity, "metered")?.meters as Record<string, Period> | undefined;

const MetersSchema = Type.Record(
	Type.String({ pattern: NAME }),
	Type.Union([
		Type.Literal("hour"),
		Type.Literal("day"),
		Type.Literal("month"),
	]),
	{ additionalProperties: false, minProperties: 1 },
);

/** The option `meters`: how long each counts before it starts again. */
export const MetersProperty = propertyOf({
	name: "meters",
	schema: MetersSchema,
});

/** How long a meter counts, in UTC. */
export type Period = "hour" | "day" | "month";

/** When the period of `now` starts, and when the next one does, in UTC. */
export function periodOf(
	period: Period,
	now: string,
): { readonly start: string; readonly next: string } {
	const date = new Date(now);
	const [year, month, day, hour] = [
		date.getUTCFullYear(),
		date.getUTCMonth(),
		date.getUTCDate(),
		date.getUTCHours(),
	];
	const at = (step: number): string =>
		new Date(
			period === "month"
				? Date.UTC(year, month + step)
				: period === "day"
					? Date.UTC(year, month, day + step)
					: Date.UTC(year, month, day, hour + step),
		).toISOString();
	return { start: at(0), next: at(1) };
}

/**
 * Refuses what the state of a subscription does not allow: a
 * `UseCaseEntityConflict`, which every output answers with a 409.
 */
export function refused(source: string, message: string): never {
	throw new UseCaseEntityConflict({ source, message });
}
