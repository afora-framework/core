/**
 * Records a run of a kit for `scripts/gen-support.ts` (#692): with
 * `AFORA_SUPPORT_DIR`, how each case ended is written there under the name of
 * the adapter. Without it, the runner is given back as it came.
 */
import { afterAll } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ContractRunner } from "../../src/testing/provider-contract";
import { recordedRunner } from "../../src/testing/recorded-runner";

let written = 0;

export function recorded(
	adapter: string,
	runner: ContractRunner,
): ContractRunner {
	const folder = process.env.AFORA_SUPPORT_DIR;
	if (!folder) return runner;
	const made = recordedRunner(runner);
	written += 1;
	const file = join(folder, `${adapter}-${process.pid}-${written}.json`);
	afterAll(() => {
		writeFileSync(file, JSON.stringify({ adapter, ...made.report() }));
	});
	return made.runner;
}
