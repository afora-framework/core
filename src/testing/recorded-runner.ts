import type { ContractRunner } from "./provider-contract";

/**
 * How one case of a kit ended. `assertions` counts the calls of `expect` it
 * made: one that passed with none was not tried, as a kit returns early from
 * what a provider does not take.
 *
 * @experimental
 */
export interface RecordedCase {
	/** The names of its groups and its own, joined by ` > `. */
	readonly path: string;
	readonly state: "passed" | "failed" | "not-run";
	readonly assertions: number;
}

/** The cases of a run of a kit. @experimental */
export interface RecordedReport {
	/** The name of the outermost group of the first case. */
	readonly kit: string;
	readonly cases: readonly RecordedCase[];
}

/**
 * A runner to give to a kit in place of `runner`, which records how each case
 * ended. `report()` is read after the cases ran, in an `afterAll`, for
 * instance. The cases of a runner run one at a time.
 *
 * @experimental
 */
export function recordedRunner(runner: ContractRunner): {
	readonly runner: ContractRunner;
	report(): RecordedReport;
} {
	type Entry = { -readonly [Key in keyof RecordedCase]: RecordedCase[Key] };
	const cases: Entry[] = [];
	let groups: readonly string[] = [];
	let running: Entry | undefined;
	return {
		runner: {
			describe(name, body) {
				// A runner may call the body later: the names are taken now.
				const own = [...groups, name];
				runner.describe(name, () => {
					const outer = groups;
					groups = own;
					try {
						body();
					} finally {
						groups = outer;
					}
				});
			},
			it(name, body) {
				const entry: Entry = {
					path: [...groups, name].join(" > "),
					state: "not-run",
					assertions: 0,
				};
				cases.push(entry);
				runner.it(name, async () => {
					// One still running passed its time: what it asserts from here
					// on cannot be told apart, so neither is trusted as holding.
					if (running) running.state = "failed";
					running = entry;
					entry.assertions = 0;
					try {
						await body();
						if (running === entry) entry.state = "passed";
					} catch (error) {
						entry.state = "failed";
						throw error;
					} finally {
						if (running === entry) running = undefined;
					}
				});
			},
			expect(value) {
				if (running) running.assertions += 1;
				return runner.expect(value);
			},
		},
		report: () => ({
			kit: cases[0]?.path.split(" > ")[0] ?? "",
			cases: cases.map((entry) => ({ ...entry })),
		}),
	};
}
