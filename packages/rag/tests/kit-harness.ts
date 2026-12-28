import { expect } from "bun:test";
import type { ContractRunner } from "@afora/core/testing";

/** Runs the cases a kit declares, and gives the names of those that fail. */
export async function failuresOf(
	kit: (runner: ContractRunner) => void,
): Promise<string[]> {
	const cases: { name: string; body: () => unknown }[] = [];
	kit({
		describe: (_, body) => body(),
		it: (name, body) => {
			cases.push({ name, body });
		},
		expect,
	});
	if (cases.length === 0) throw new Error("the kit declared no case");
	const failed: string[] = [];
	for (const { name, body } of cases) {
		try {
			await body();
		} catch {
			failed.push(name);
		}
	}
	return failed;
}
