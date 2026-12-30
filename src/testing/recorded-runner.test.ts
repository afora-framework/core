import { describe, expect, it } from "bun:test";
import { InvalidRepositoryQuery, inMemoryProvider } from "../index";
import { providerContract } from "./provider-contract";
import { recordedRunner } from "./recorded-runner";

/** A runner that runs nothing by itself: the cases are run by hand. */
function byHand() {
	const bodies: (() => unknown)[] = [];
	const runner = {
		describe: (_: string, body: () => void) => body(),
		it: (_: string, body: () => unknown) => {
			bodies.push(body);
		},
		expect,
	};
	const run = async () => {
		for (const body of bodies) await Promise.resolve(body()).catch(() => {});
	};
	return { runner, run };
}

describe("recordedRunner", () => {
	it("a case with no assertion is not told as holding (#692)", async () => {
		const { runner, run } = byHand();
		const recorded = recordedRunner(runner);
		recorded.runner.describe("kit", () => {
			recorded.runner.describe("group", () => {
				recorded.runner.it("asserts", () => {
					recorded.runner.expect(1).toBe(1);
				});
				recorded.runner.it("returns early", async () => {});
				recorded.runner.it("fails", () => {
					recorded.runner.expect(1).toBe(2);
				});
			});
		});
		expect(recorded.report().cases.map(({ state }) => state)).toEqual([
			"not-run",
			"not-run",
			"not-run",
		]);
		await run();
		expect(recorded.report()).toEqual({
			kit: "kit",
			cases: [
				{ path: "kit > group > asserts", state: "passed", assertions: 1 },
				{ path: "kit > group > returns early", state: "passed", assertions: 0 },
				{ path: "kit > group > fails", state: "failed", assertions: 1 },
			],
		});
	});

	it("a case still running when the next starts is not told as holding (#692)", async () => {
		const bodies: (() => unknown)[] = [];
		const recorded = recordedRunner({
			describe: (_, body) => body(),
			it: (_, body) => {
				bodies.push(body);
			},
			expect,
		});
		let release = () => {};
		recorded.runner.it(
			"slow",
			() =>
				new Promise<void>((resolve) => {
					release = resolve;
				}),
		);
		recorded.runner.it("next", () => {
			recorded.runner.expect(1).toBe(1);
		});
		const slow = bodies[0]?.();
		await bodies[1]?.();
		release();
		await slow;
		expect(recorded.report().cases.map(({ state }) => state)).toEqual([
			"failed",
			"passed",
		]);
	});

	describe("on a provider without increment", () => {
		const recorded = recordedRunner({ describe, it, expect });
		providerContract(recorded.runner, () => {
			const provider = inMemoryProvider();
			return Object.assign(Object.create(provider), {
				capabilities: { ...provider.capabilities, atomic: false },
			});
		});

		it("a case that stops at a capability after asserting is not holding (#692)", () => {
			const states = new Map(
				recorded
					.report()
					.cases.map(({ path, assertions }) => [path, assertions]),
			);
			const kit = "provider contract > encrypted keys > ";
			expect(
				states.get(`${kit}increment encrypts what it sets and creates`),
			).toBe(0);
			expect(states.get(`${kit}patch encrypts what it writes`)).toBeGreaterThan(
				0,
			);
		});
	});

	describe("on a provider that refuses every search and text query", () => {
		// Only the cases that take a refusal for an answer: the others fail on one.
		const refusing = /or refuses|finds what is written after the first search/;
		const recorded = recordedRunner({
			describe,
			expect,
			it: (name, body) => {
				if (refusing.test(name)) it(name, async () => void (await body()));
			},
		});
		providerContract(recorded.runner, () => {
			const provider = inMemoryProvider();
			const refuse = (query: unknown) => {
				if (
					/"(search|startsWith|contains)":/.test(JSON.stringify(query ?? {}))
				) {
					throw new InvalidRepositoryQuery({
						source: "Refusing",
						details: { reason: "not served" },
					});
				}
			};
			return new Proxy(provider, {
				get(target, key) {
					const held = Reflect.get(target, key);
					if (key === "capabilities")
						return { ...(held as object), search: true };
					if (key !== "findMany" && key !== "count") {
						return typeof held === "function" ? held.bind(target) : held;
					}
					return async (context: never, query: never) => {
						refuse(query);
						return (held as Function).call(target, context, query);
					};
				},
			});
		});

		it("a case that only saw a refusal asserted nothing (#692)", () => {
			const refused = recorded
				.report()
				.cases.filter(
					({ path, state }) => refusing.test(path) && state === "passed",
				);
			expect(refused.length).toBeGreaterThan(3);
			expect(refused.filter(({ assertions }) => assertions > 0)).toEqual([]);
		});
	});

	describe("on memory", () => {
		const recorded = recordedRunner({ describe, it, expect });
		providerContract(recorded.runner, () => inMemoryProvider(), {
			indexes: true,
		});

		// Registered last, so it sees how every case above ended.
		it("on memory every case that runs asserts (#692)", () => {
			const { cases } = recorded.report();
			expect(cases.length).toBeGreaterThan(100);
			expect(
				cases.filter(
					({ state, assertions }) => state !== "passed" || !assertions,
				),
			).toEqual([]);
		});
	});
});
