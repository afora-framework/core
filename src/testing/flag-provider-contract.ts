import { flagOf } from "../core/flags/flag";
import type { FlagStore } from "../core/flags/types/flags.interface";
import { BooleanProperty } from "../std/properties/primitives";
import type { ContractRunner } from "./provider-contract";

/**
 * Registers the behavior of a `FlagProvider`: what it gives for a flag with
 * no rules, that it gives the rules as they were saved, and whose rules a
 * tenant gets. Pass the `describe`, `it` and `expect` of your runner and a
 * factory of providers, which may share a store: every case uses flags of its
 * own. For a service whose rules are kept elsewhere, give a `save` that puts
 * them there.
 *
 * @experimental
 */
export function flagProviderContract(
	runner: ContractRunner,
	makeProvider: () => FlagStore | Promise<FlagStore>,
): void {
	const { describe, it, expect } = runner;
	const flag = () =>
		flagOf({
			name: `contract_${crypto.randomUUID().replaceAll("-", "")}`,
			field: BooleanProperty,
			default: false,
		});
	const on = { rules: [{ value: true }] };
	const off = { salt: "s", rules: [{ percent: 12.5, value: false }] };

	describe("flag provider contract", () => {
		it("gives nothing for a flag with no rules", async () => {
			const provider = await makeProvider();
			expect(await provider.rulesOf(flag().name, {})).toBe(undefined);
			expect(await provider.rulesOf(flag().name, { tenant: "a" })).toBe(
				undefined,
			);
		});

		it("gives the rules as they were last saved, each flag its own", async () => {
			const provider = await makeProvider();
			const [first, second] = [flag(), flag()];
			await provider.save(first, on);
			await provider.save(second, off);
			expect(await provider.rulesOf(first.name, {})).toEqual(on);
			expect(await provider.rulesOf(second.name, {})).toEqual(off);
			await provider.save(first, off);
			expect(await provider.rulesOf(first.name, {})).toEqual(off);
		});

		it("gives a tenant its own rules, else those of every tenant", async () => {
			const provider = await makeProvider();
			const mine = flag();
			await provider.save(mine, off, { tenant: "acme" });
			expect(await provider.rulesOf(mine.name, {})).toBe(undefined);
			expect(await provider.rulesOf(mine.name, { tenant: "other" })).toBe(
				undefined,
			);
			await provider.save(mine, on);
			expect(await provider.rulesOf(mine.name, { tenant: "acme" })).toEqual(
				off,
			);
			expect(await provider.rulesOf(mine.name, { tenant: "other" })).toEqual(
				on,
			);
			await provider.save(mine, on, { tenant: 7 });
			expect(await provider.rulesOf(mine.name, { tenant: 7 })).toEqual(on);
		});
	});
}
