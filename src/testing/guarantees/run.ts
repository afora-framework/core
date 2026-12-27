import { applicationOf } from "../../core/application/application";
import { repositoryOf } from "../../core/repository/repository";
import type { ProviderCapabilities } from "../../core/repository/types/query.interface";
import type { IRepositoryProvider } from "../../core/repository/types/repository.interface";
import { GuaranteeBroken } from "../exceptions";
import type { ContractRunner } from "../provider-contract";
import { guaranteeEntities } from "./entities";
import { guarantees } from "./list";
import { worldOf } from "./overlap";
import type {
	Guarantee,
	GuaranteeCheck,
	GuaranteeCheckReport,
	GuaranteeReport,
	GuaranteesOptions,
} from "./types";

const CALLERS = 8;

type MakeProvider = () => IRepositoryProvider | Promise<IRepositoryProvider>;

/** Creates what the entities of the checks need, on a provider that can. */
async function prepared(make: MakeProvider): Promise<IRepositoryProvider> {
	const provider = await make();
	if (!provider.migrate) return provider;
	const app = applicationOf({
		name: "guarantees",
		provider,
		entities: Object.fromEntries(
			guaranteeEntities.map(({ name, entity }) => [name, entity]),
		),
		repositories: Object.fromEntries(
			guaranteeEntities.map(({ name, entity, scope, indexes }) => [
				`${name}s`,
				repositoryOf({
					entity,
					actions: ["findMany"],
					...(scope === undefined
						? {}
						: { scope: { key: scope, context: scope } }),
					...(indexes === undefined ? {} : { indexes }),
				} as never),
			]),
		),
	} as never);
	await app.migrate({ mode: "apply" });
	return provider;
}

const lacking = (
	{ capabilities = {} }: IRepositoryProvider,
	needs: readonly (keyof ProviderCapabilities)[],
	operators: GuaranteeCheck["operators"] = [],
): string[] => [
	...needs.filter((capability) => capabilities[capability] !== true),
	...operators.filter((one) => !capabilities.operators?.includes(one)),
];

const reasonOf = (error: unknown): string => {
	if (!(error instanceof Error)) return String(error);
	const { cause } = error;
	const because = cause instanceof Error ? ` (${reasonOf(cause)})` : "";
	return `${error.name}: ${error.message}${because}`;
};

/** Runs a check, then its careless variant. @internal */
export async function runCheck(
	guarantee: Pick<Guarantee, "needs">,
	check: GuaranteeCheck,
	make: MakeProvider,
	callers: number,
): Promise<GuaranteeCheckReport> {
	const { id } = check;
	const attempt = async (careless: boolean) => {
		const provider = await prepared(make);
		const missing = lacking(
			provider,
			[...(guarantee.needs ?? []), ...(check.needs ?? [])],
			check.operators,
		);
		if (missing.length > 0) return { missing };
		const { world, alone } = worldOf(provider, callers, careless);
		try {
			await check.run(world);
			return { alone: alone() };
		} catch (error) {
			return { error };
		}
	};
	const { missing, error, alone } = await attempt(false);
	if (missing) {
		const reason = `The provider has no ${missing.join(", ")}.`;
		return { id, state: "not-offered", reason };
	}
	if (error !== undefined)
		return { id, state: "broken", reason: reasonOf(error) };
	if (check.kind === "concurrency" && alone !== undefined) {
		const reason = `The callers did not overlap. ${alone}`;
		return { id, state: "blind", reason };
	}
	const careless = await attempt(true);
	if (careless.error instanceof GuaranteeBroken) return { id, state: "holds" };
	// An error that is not of what is stored would hide a check that sees nothing.
	const reason =
		careless.error === undefined
			? `The careless variant (${check.careless}) passed too.`
			: `The careless variant (${check.careless}) failed for another reason. ${reasonOf(careless.error)}`;
	return { id, state: "blind", reason };
}

function chosen({ only }: GuaranteesOptions): readonly Guarantee[] {
	if (only === undefined) return guarantees;
	return only.map((id) => {
		const found = guarantees.find((guarantee) => guarantee.id === id);
		if (!found) throw new TypeError(`No guarantee is called "${id}".`);
		return found;
	});
}

function callersOf({ callers = CALLERS }: GuaranteesOptions): number {
	if (Number.isInteger(callers) && callers >= 4) return callers;
	throw new TypeError("Expected callers to be a whole number, 4 or more.");
}

const stateOf = (
	checks: readonly GuaranteeCheckReport[],
): GuaranteeReport["state"] => {
	const states = new Set(checks.map(({ state }) => state));
	if (states.has("broken") || states.has("blind")) return "broken";
	if (!states.has("not-offered")) return "holds";
	return states.has("holds") ? "limited" : "not-offered";
};

/**
 * Tries every guarantee of `guarantees` over a provider, with calls at once
 * and with processes that stop halfway, and says how each one ended. Each
 * check runs a second time over code that does not keep the guarantee, and
 * counts only when it finds that one broken. `makeProvider` gives a fresh,
 * empty provider, called for each run of a check. Experimental.
 *
 * @example
 * import { inMemoryProvider } from "@afora/core";
 * import { runGuarantees } from "@afora/core/testing";
 *
 * const reports = await runGuarantees(() => inMemoryProvider(), {
 * 	only: ["unique-keys"],
 * });
 * reports[0]?.state; // "holds"
 */
export async function runGuarantees(
	makeProvider: MakeProvider,
	options: GuaranteesOptions = {},
): Promise<GuaranteeReport[]> {
	const callers = callersOf(options);
	const reports: GuaranteeReport[] = [];
	for (const guarantee of chosen(options)) {
		const checks: GuaranteeCheckReport[] = [];
		for (const check of guarantee.checks) {
			checks.push(await runCheck(guarantee, check, makeProvider, callers));
		}
		reports.push({ id: guarantee.id, state: stateOf(checks), checks });
	}
	return reports;
}

/**
 * Registers the checks of `guarantees` as tests of your runner, one for each,
 * over the provider `makeProvider` gives: a fresh, empty one, called for each
 * run of a check. A check that needs a capability the provider does not have
 * passes without running; `runGuarantees` tells them apart. Experimental.
 *
 * @example
 * import { describe, expect, it } from "bun:test";
 * import { inMemoryProvider } from "@afora/core";
 * import { guaranteesContract } from "@afora/core/testing";
 *
 * guaranteesContract({ describe, it, expect }, () => inMemoryProvider());
 */
export function guaranteesContract(
	{ describe, it, expect }: ContractRunner,
	makeProvider: MakeProvider,
	options: GuaranteesOptions = {},
): void {
	const callers = callersOf(options);
	describe("guarantees", () => {
		for (const guarantee of chosen(options)) {
			describe(guarantee.id, () => {
				for (const check of guarantee.checks) {
					it(`${check.id}: ${check.holds}`, async () => {
						const { state, reason } = await runCheck(
							guarantee,
							check,
							makeProvider,
							callers,
						);
						const passed = state === "holds" || state === "not-offered";
						expect(passed ? undefined : `${state}. ${reason}`).toBe(undefined);
					});
				}
			});
		}
	});
}
