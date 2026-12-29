/**
 * What the load run holds the application to. A count of what went wrong has a
 * limit of 0 and fails on any machine. A time is wide: on a shared runner it
 * tells a hang or a serialized store, nothing finer. A limit is where the
 * measure is plus room for noise, and it is raised only for a cost that is
 * wanted, with the reason written next to it.
 */

/** What a run measured, for the budgets. A value left out was not measured. */
export interface Measures {
	/** Responses of an unexpected status, 5xx included. */
	readonly answers?: number;
	/** Claims about the stored state and the answers that did not hold. */
	readonly invariants?: readonly string[];
	/** Readers who paid and were not told on their socket. */
	readonly frames?: number;
	/** Deliveries that died, or were still due 10 s after the phase. */
	readonly jobs?: number;
	/** Connections idle in a transaction for over 500 ms (Postgres). */
	readonly held?: number;
	/** The slowest `POST /editions` while the gateway was slow, in ms. */
	readonly waiting?: number;
	/** The highest p99 of an operation of the steady phase, in ms. */
	readonly latency?: number;
	/** The p95 of the time a mail left after its time, in ms. */
	readonly delay?: number;
	/** How long the process took to exit with work in flight, in ms. */
	readonly stop?: number;
	/** CPU per request, the application over the routes by hand, by route. */
	readonly cost?: Readonly<Record<string, number>>;
	/** The growth of the heap, in bytes and as a ratio. */
	readonly memory?: { readonly by: number; readonly ratio: number };
}

export type BudgetName = keyof Measures;

const MB = 1024 * 1024;

export const LIMITS = {
	answers: {
		limit: 0,
		why: "Every request of the mix has one right status.",
	},
	invariants: {
		limit: 0,
		why: "Nothing lost, nothing twice, and nothing told to who may not know it.",
	},
	frames: { limit: 0, why: "Each reader who paid is told once." },
	jobs: { limit: 0, why: "No delivery dies, and none is left behind." },
	held: {
		limit: 0,
		why: "No transaction waits on the network. A healthy one is idle between two statements for far less than the 500 ms counted.",
	},
	waiting: {
		limit: 1000,
		why: "Half the delay of the gateway: a write that waits for it takes longer.",
	},
	latency: { limit: 2000, why: "Catches a hang, nothing finer." },
	delay: {
		limit: 10_000,
		why: "The worker looks for due work every second: ten times that.",
	},
	stop: {
		limit: 5000,
		why: "Only the jobs that run are waited for, a second each here.",
	},
	/**
	 * Provisional, each one. They are the highest median of 5 runs of 5 pairs on
	 * an Apple M2 (8 cores, Bun 1.4.4, other work running) times 1.5, rounded:
	 * plans 2.23, mine 1.60, editions 1.21. A single pair went from 0.73 to
	 * 2.74, so never fewer than 5 are judged.
	 *
	 * One run of the CI job (Linux, pull request #952) then gave plans 2.33,
	 * mine 1.63 and editions 1.39 (pairs 1.31 to 1.43). `editions` has the
	 * least room: that run is already above the M2 highest, and 1.3 times it is
	 * 1.8. All three are to be set again as the highest of 5 runs on the CI
	 * runner times 1.3.
	 */
	cost: {
		limit: { plans: 3.4, mine: 2.4, editions: 1.8 } as Readonly<
			Record<string, number>
		>,
		why: "What the layers of the application cost over the same route by hand.",
	},
	memory: {
		limit: { by: 8 * MB, ratio: 0.1 },
		why: "A healthy process stays flat; 10 % of its heap is about 1.4 MB.",
	},
} as const;

export interface Verdict {
	readonly budget: BudgetName;
	readonly ok: boolean;
	/** What was measured and what the limit is, in words. */
	readonly told: string;
}

/**
 * Judges each budget of `expected`. One with no value fails: a run that
 * measured nothing proves nothing.
 */
export function judge(
	measures: Measures,
	expected: readonly BudgetName[],
): Verdict[] {
	return expected.map((budget) => {
		const verdict = (ok: boolean, told: string) => ({ budget, ok, told });
		const value = measures[budget];
		if (value === undefined) return verdict(false, "nothing was measured");
		if (budget === "invariants") {
			const broken = value as readonly string[];
			return verdict(broken.length === 0, broken.join("; ") || "all hold");
		}
		if (budget === "cost") {
			const routes = Object.entries(value as Record<string, number>);
			if (routes.length === 0) return verdict(false, "nothing was measured");
			return verdict(
				routes.every(
					([route, ratio]) => ratio <= (LIMITS.cost.limit[route] ?? 0),
				),
				routes
					.map(
						([route, ratio]) =>
							`${route} ${ratio.toFixed(2)}x (limit ${LIMITS.cost.limit[route]}x)`,
					)
					.join(", "),
			);
		}
		if (budget === "memory") {
			const { by, ratio } = value as NonNullable<Measures["memory"]>;
			const { limit } = LIMITS.memory;
			return verdict(
				by <= limit.by && ratio <= limit.ratio,
				`grew ${(by / MB).toFixed(2)} MB, ${(ratio * 100).toFixed(1)} % (limit ${limit.by / MB} MB and ${limit.ratio * 100} %)`,
			);
		}
		const { limit } = LIMITS[budget] as { limit: number };
		return verdict(
			(value as number) <= limit,
			`${Math.round(value as number)} (limit ${limit})`,
		);
	});
}

/**
 * Whether a control broke the budget it names and no other. One that "broke"
 * it with nothing measured proved nothing.
 */
export function brokeOnly(
	verdicts: readonly Verdict[],
	measures: Measures,
	budget: BudgetName,
) {
	const failed = verdicts.filter((one) => !one.ok);
	return (
		failed.length === 1 &&
		failed[0]?.budget === budget &&
		measures[budget] !== undefined
	);
}
