import {
	BooleanProperty,
	blueprintOf,
	enumOf,
	Forbidden,
	hasPlugin,
	listOf,
	optionalOf,
	StringProperty,
	UseCaseEntityNotFound,
	UseCaseLimitReached,
	useCasePluginOf,
} from "@afora/core";
import { useCaseTargetOf } from "@afora/core/experimental";
import { metersOf, type Period, periodOf, plansOf } from "./declared";
import type { PlannedRecord } from "./records";
import {
	fields,
	loadTenant,
	metaOf,
	type Options,
	type RunOptions,
	type Target,
	tenantKeyOf,
	type UseCaseCompilation,
} from "./shared";

type Tenant = PlannedRecord & { readonly id: string };

interface UsageRepository {
	findBySlot(slot: string): Promise<{ readonly used: number } | undefined>;
	incrementMany(query: {
		readonly where: Readonly<Record<string, unknown>>;
		readonly by: Readonly<Record<string, number>>;
		readonly limit: number;
	}): Promise<{ readonly count: number }>;
}

const usageOf = ({ dependencies }: RunOptions): UsageRepository =>
	dependencies.repository as UsageRepository;

/** The meters of the entity, its tenants, and what every use case of a count shares. */
function metersIn(target: Target, options: Options, verb: string) {
	const tenants = target.relation("tenant", ["findById"]);
	const tenant = useCaseTargetOf(tenants, "metered");
	if (!hasPlugin(tenant.entity, "planned")) {
		target.unavailable(
			`${tenant.entityName}, the entity of "tenant", needs the formula "planned"`,
		);
	}
	const { scope } = target;
	if (scope === undefined) {
		return target.unavailable(
			"its repository needs a scope: a count is of one tenant",
		);
	}
	// Called by another use case it has none, and that one says who may.
	if (
		options.access !== undefined &&
		tenantKeyOf(target, options) !== scope.context
	) {
		target.unavailable(
			`its access must ask for a scope in the tenant of "${scope.context}", the context of its repository`,
		);
	}
	const { plans } = plansOf(tenant.entity, (reason) =>
		target.unavailable(reason),
	);
	const meters = metersOf(target.entity) ?? {};
	for (const meter of Object.keys(meters)) {
		if (
			!Object.values(plans).some(({ limits }) =>
				Object.hasOwn(limits ?? {}, meter),
			)
		) {
			target.unavailable(
				`no plan has a limit "${meter}", so every use of that meter would be refused`,
			);
		}
	}
	return {
		meters,
		scope,
		base: {
			...metaOf(target, options, verb),
			context: fields(() => ({ [scope.context]: tenant.field("id").field })),
			dependencies: { repository: target.repository, tenants },
		},
		load: loadTenant("tenants", `$context.${scope.context}`, false),
	};
}

const slotOf = (tenant: Tenant, meter: string, start: string): string =>
	JSON.stringify([String(tenant.id), meter, start]);

const { units: Units } = blueprintOf((ctx) => ({
	units: ctx.integer({ min: 1 }),
})).properties;

/** Counts a use of a meter before it is made, or refuses it. */
export const meterUse = useCasePluginOf("meterUse", {
	description:
		"Counts a use of a meter in one atomic write, before it is made. Past the limit of the plan it is refused until the next period.",
	requires: {
		actions: ["findBySlot", "create", "incrementMany"],
		plugins: ["metered"],
		reads: { repository: ["used"] },
	},
	compile: (target, options) => {
		const { base, load, meters, scope } = metersIn(target, options, "MeterUse");
		const plan = async (
			tenant: Tenant,
			{ meter, by = 1 }: { readonly meter: string; readonly by?: number },
			now: string,
			run: RunOptions,
		) => {
			const limit = tenant.planLimit(meter);
			// A plan that does not say allows none, and no wait changes that.
			if (limit === undefined || limit === 0) {
				throw new Forbidden({
					source: "meterUse",
					details: { reason: "limit" },
				});
			}
			const { start, next } = periodOf(meters[meter] as Period, now);
			const slot = slotOf(tenant, meter, start);
			return {
				slot,
				start,
				next,
				by,
				limit,
				isNew: (await usageOf(run).findBySlot(slot)) === undefined,
			};
		};
		const take = async (
			{
				slot,
				by,
				limit,
				next,
			}: {
				readonly slot: string;
				readonly by: number;
				readonly limit: number | "unlimited";
				readonly next: string;
			},
			now: string,
			run: RunOptions,
		): Promise<void> => {
			const most =
				(limit === "unlimited" ? Number.MAX_SAFE_INTEGER : limit) - by;
			const { count } =
				most < 0
					? { count: 0 }
					: await usageOf(run).incrementMany({
							where: { slot, used: { lte: most } },
							by: { used: by },
							limit: 1,
						});
			if (count === 1) return;
			throw new UseCaseLimitReached({
				source: "meterUse",
				details: {
					code: "limit_reached",
					retryAfter: Math.max(
						1,
						Math.ceil((Date.parse(next) - Date.parse(now)) / 1000),
					),
				},
			});
		};
		return {
			...base,
			blueprint: fields(() => ({
				meter: enumOf(Object.keys(meters) as [string, ...string[]], {
					name: "meter",
				}),
				by: optionalOf(Units),
			})),
			response: fields(() => ({ resetsAt: StringProperty })),
			errors: [Forbidden, UseCaseEntityNotFound, UseCaseLimitReached],
			steps: [
				...load,
				{
					run: "plan",
					fn: plan,
					args: ["$tenant", "$input", "$now"],
					as: "use",
				},
				{
					build: target.entity,
					values: {
						[scope.key]: `$context.${scope.context}`,
						slot: "$use.slot",
						meter: "$input.meter",
						periodStart: "$use.start",
						used: 0,
					},
					as: "made",
					when: { eq: ["$use.isNew", true] },
				},
				{
					// Two first uses at once: the slot is unique, so one of them makes it.
					try: [
						{
							create: "repository",
							value: "$made",
							when: { eq: ["$use.isNew", true] },
						},
					],
					catch: [{ on: ["RepositoryUniqueViolation"], steps: [] }],
				},
				{ run: "take", fn: take, args: ["$use", "$now"] },
				{ return: { resetsAt: "$use.next" } },
			],
		} as UseCaseCompilation;
	},
});

const Usage = blueprintOf((ctx) => ({
	meter: StringProperty,
	used: ctx.integer,
	/** Absent for a meter without an end. */
	limit: ctx.optional.integer,
	unlimited: optionalOf(BooleanProperty),
	/** When it counts from 0 again. */
	resetsAt: StringProperty,
}));

/** What a tenant used of each meter in this period, and its limits. */
export const usageGet = useCasePluginOf("usageGet", {
	description:
		"What the tenant used of each meter in this period, and the limits of its plan.",
	requires: { actions: ["findBySlot"], plugins: ["metered"] },
	compile: (target, options) => {
		const { base, load, meters } = metersIn(target, options, "UsageGet");
		const read = async (tenant: Tenant, now: string, run: RunOptions) =>
			Promise.all(
				Object.entries(meters).map(async ([meter, period]) => {
					const { start, next } = periodOf(period, now);
					const row = await usageOf(run).findBySlot(
						slotOf(tenant, meter, start),
					);
					const limit = tenant.planLimit(meter) ?? 0;
					return {
						meter,
						used: row?.used ?? 0,
						...(limit === "unlimited" ? { unlimited: true } : { limit }),
						resetsAt: next,
					};
				}),
			);
		return {
			...base,
			blueprint: fields(() => ({})),
			response: fields(() => ({ plan: StringProperty, items: listOf(Usage) })),
			errors: [UseCaseEntityNotFound],
			steps: [
				...load,
				{ run: "read", fn: read, args: ["$tenant", "$now"], as: "items" },
				{ return: { plan: "$tenant.currentPlan", items: "$items" } },
			],
		} as UseCaseCompilation;
	},
});
