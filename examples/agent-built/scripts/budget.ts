/**
 * The budget of a scripted evaluation: what it may spend of the API, in US
 * dollars. No script that calls a model starts without one (`--budget`, or
 * AFORA_EVAL_BUDGET_USD; there is no default), and every request is charged
 * to it, retried ones included. Once it is spent no further request is made;
 * a request already in flight still ends, so each run made at the same time
 * can overshoot it by one response.
 *
 * Runs are admitted a group at a time, and a group whole or not at all: one
 * index of a model, brief and database, its afora run and its baseline, so
 * the samples of the two sides stay paired. A group holds a reservation, the
 * highest cost recorded for a run of each of its sides.
 */
import type { Side } from "./plan.ts";
import { PRICES, type Price, priceOf } from "./prices.ts";
import { type ApiUsage, costOf, usageOfResponse } from "./usage.ts";

/** The model whose recorded runs the reservations come from. */
const MEASURED_MODEL = "claude-sonnet-5-5";

/** The highest `costUsd` of a recorded run of each side, on that model (runs/ of 2026-12-14). */
export const MEASURED_MAXIMA: Readonly<Record<Side, number>> = {
	afora: 0.8698,
	baseline: 0.2106,
};

/** Sums of dollars are compared to within this, which is far below a token. */
const SLACK = 1e-9;

/**
 * What one run of `side` with `model` is held to cost: the recorded maximum,
 * scaled by the output price of the model when that is higher. A model the
 * price table does not have takes `runCost` (`--run-cost`).
 */
export function runReservation(
	side: Side,
	model: string,
	runCost?: number,
): number | undefined {
	const price = priceOf(model);
	const measured = priceOf(MEASURED_MODEL);
	if (!price || !measured) return runCost;
	return MEASURED_MAXIMA[side] * Math.max(1, price.output / measured.output);
}

/**
 * What a response that was cut, or a request that ended with no event, is
 * charged: what it was billed is not reported, so the reservation of one run.
 */
export const lostCostOf = (
	side: Side,
	model: string,
	runCost?: number,
): number => runReservation(side, model, runCost) ?? MEASURED_MAXIMA[side];

/** The highest rate of each kind of token in the price table. */
const HIGHEST: Price = Object.values(PRICES).reduce((high, price) => ({
	input: Math.max(high.input, price.input),
	output: Math.max(high.output, price.output),
	cacheWrite5m: Math.max(high.cacheWrite5m, price.cacheWrite5m),
	cacheWrite1h: Math.max(high.cacheWrite1h, price.cacheWrite1h),
	cacheRead: Math.max(high.cacheRead, price.cacheRead),
}));

/**
 * What one response is charged: what the provider says it cost, else its
 * tokens at the price of the model. A model the table does not have (a fallback
 * the API picked, say) is charged at its highest rates.
 */
export const costOfResponse = (model: string, usage: ApiUsage): number =>
	usage.cost ?? costOf(usageOfResponse(usage), priceOf(model) ?? HIGHEST);

/** What the loop of a run is given of a budget. */
export interface Meter {
	/** Whether the limit is spent: no further request is to be made. */
	readonly exhausted: boolean;
	charge(usd: number): void;
}

export interface Group {
	readonly id: string;
	/** What its runs are held to cost, together. */
	readonly reservation: number;
}

export class Budget implements Meter {
	#spent = 0;
	#halted = false;
	readonly #held = new Map<string, { reservation: number; charged: number }>();

	constructor(readonly limit: number) {}

	get spent(): number {
		return this.#spent;
	}

	/** What the admitted groups still hold: their reservations less what they spent. */
	get reserved(): number {
		let sum = 0;
		for (const { reservation, charged } of this.#held.values()) {
			sum += Math.max(0, reservation - charged);
		}
		return sum;
	}

	get exhausted(): boolean {
		return this.#halted || this.#spent >= this.limit - SLACK;
	}

	/** Whether the evaluation was ended because the budget can no longer be kept. */
	get halted(): boolean {
		return this.#halted;
	}

	/** Ends the evaluation: no further request, no further run. */
	halt(): void {
		this.#halted = true;
	}

	/** Whether the group fits beside what is spent and held; if so it is held. */
	admit({ id, reservation }: Group): boolean {
		if (this.#held.has(id)) return true;
		if (this.exhausted) return false;
		if (this.#spent + this.reserved + reservation > this.limit + SLACK) {
			return false;
		}
		this.#held.set(id, { reservation, charged: 0 });
		return true;
	}

	/** Gives back what a group whose runs are made still holds. */
	release({ id }: Pick<Group, "id">): void {
		this.#held.delete(id);
	}

	charge(usd: number): void {
		this.#spent += usd;
	}

	/** The meter of the runs of an admitted group: what they spend comes out of what it holds. */
	of({ id }: Pick<Group, "id">): Meter {
		const budget = this;
		return {
			get exhausted() {
				return budget.exhausted;
			},
			charge(usd) {
				budget.charge(usd);
				const held = budget.#held.get(id);
				if (held) held.charged += usd;
			},
		};
	}
}

/** The dollars `value` of `flag` names: a finite number above 0, or a throw that names the flag. */
export function usdOf(flag: string, value: string): number {
	const usd = value.trim() === "" ? Number.NaN : Number(value);
	if (!Number.isFinite(usd) || usd <= 0) {
		throw new Error(
			`${flag} takes a number of US dollars above 0, not "${value}".`,
		);
	}
	return usd;
}

/** `--budget` or AFORA_EVAL_BUDGET_USD, when one is set. */
export function budgetLimit(
	flag: string | undefined,
	env: Readonly<Record<string, string | undefined>> = process.env,
): number | undefined {
	const value = flag ?? (env.AFORA_EVAL_BUDGET_USD || undefined);
	return value === undefined ? undefined : usdOf("--budget", value);
}

export const NO_BUDGET =
	"No budget: a run that calls a model needs --budget <usd> (or AFORA_EVAL_BUDGET_USD), and there is no default.";

/** Why a model of unknown price cannot be run, when one is asked for without `--run-cost`. */
export function unpricedProblem(
	models: readonly string[],
	runCost: number | undefined,
): string | undefined {
	const unpriced = models.filter((model) => !priceOf(model));
	if (unpriced.length === 0 || runCost !== undefined) return undefined;
	return `No price for ${unpriced.join(", ")} (scripts/prices.ts): --run-cost <usd>, what one run is held to cost, is needed.`;
}

/**
 * The budget of a script that makes runs of one model and one side at a time,
 * with no groups: it stops at the limit. Throws what refuses it.
 */
export function singleRunBudget(
	model: string,
	values: { budget?: string; "run-cost"?: string },
): Budget {
	const limit = budgetLimit(values.budget);
	const runCost =
		values["run-cost"] === undefined
			? undefined
			: usdOf("--run-cost", values["run-cost"]);
	if (limit === undefined) throw new Error(NO_BUDGET);
	if (model.startsWith("openrouter:")) {
		throw new Error(
			`openrouter: models are run by scripts/eval.ts only, not ${model}.`,
		);
	}
	const unpriced = unpricedProblem([model], runCost);
	if (unpriced) throw new Error(unpriced);
	return new Budget(limit);
}
