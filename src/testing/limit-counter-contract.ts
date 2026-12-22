import { currentTime } from "../core/clock";
import type { LimitCounter } from "../core/limits/types/counter.interface";
import type { ContractRunner } from "./provider-contract";

/** What {@link limitCounterContract} takes besides the counter. */
export interface LimitCounterContractOptions {
	/**
	 * Lets `ms` milliseconds pass for the counter: a timer by default. Give one
	 * that moves the clock of a counter that takes one.
	 */
	readonly wait?: (ms: number) => Promise<void> | void;
}

const LONG = 60_000;
const SHORT = 1000;

/**
 * Registers the behavior of a `LimitCounter`: that a key counts from 1 in a
 * window its first count opens, that no two calls at the same time get the
 * same count, and what `undo` and `reset` do. Pass the `describe`, `it` and
 * `expect` of your runner and a factory of counters, which may share a store:
 * every case counts under keys of its own.
 */
export function limitCounterContract(
	runner: ContractRunner,
	makeCounter: () => LimitCounter | Promise<LimitCounter>,
	options: LimitCounterContractOptions = {},
): void {
	const { describe, it, expect } = runner;
	const {
		wait = (ms) => new Promise<void>((resolve) => setTimeout(resolve, ms)),
	} = options;
	const keyOf = (name: string) => `contract:${name}:${crypto.randomUUID()}`;

	describe("limit counter contract", () => {
		it("counts each key from 1, on its own", async () => {
			const counter = await makeCounter();
			const [a, b] = [keyOf("a"), keyOf("b")];
			expect((await counter.add(a, LONG)).count).toBe(1);
			expect((await counter.add(a, LONG)).count).toBe(2);
			expect((await counter.add(b, LONG)).count).toBe(1);
		});

		it("gives each of several calls at once a count of its own", async () => {
			const counter = await makeCounter();
			const key = keyOf("race");
			const counts = await Promise.all(
				Array.from({ length: 25 }, async () => {
					const { count } = await counter.add(key, LONG);
					return count;
				}),
			);
			expect(counts.sort((a, b) => a - b)).toEqual(
				Array.from({ length: 25 }, (_, index) => index + 1),
			);
		});

		it("starts again when the window ends, which a later count does not extend", async () => {
			const counter = await makeCounter();
			const key = keyOf("window");
			const first = await counter.add(key, SHORT);
			await wait(SHORT * 0.6);
			const second = await counter.add(key, SHORT);
			expect(second.count).toBe(2);
			// A store that keeps a time to live may be off by some milliseconds.
			expect(Math.abs(second.resetsAt - first.resetsAt) < 250).toBe(true);
			await wait(SHORT * 0.6);
			expect((await counter.add(key, SHORT)).count).toBe(1);
		});

		it("takes one back with undo, never below 0", async () => {
			const counter = await makeCounter();
			const key = keyOf("undo");
			await counter.undo(key, currentTime() + LONG);
			const { count, resetsAt } = await counter.add(key, LONG);
			expect(count).toBe(1);
			await counter.add(key, LONG);
			await counter.undo(key, resetsAt);
			expect((await counter.add(key, LONG)).count).toBe(2);
			for (let times = 0; times < 4; times++) await counter.undo(key, resetsAt);
			expect((await counter.add(key, LONG)).count).toBe(1);
		});

		it("takes nothing back from the window after the one that counted", async () => {
			const counter = await makeCounter();
			const key = keyOf("late undo");
			const { resetsAt } = await counter.add(key, SHORT);
			await wait(SHORT * 1.2);
			expect((await counter.add(key, LONG)).count).toBe(1);
			await counter.undo(key, resetsAt);
			expect((await counter.add(key, LONG)).count).toBe(2);
		});

		it("forgets a key with reset, and only that one", async () => {
			const counter = await makeCounter();
			const [a, b] = [keyOf("a"), keyOf("b")];
			await counter.add(a, LONG);
			await counter.add(b, LONG);
			await counter.reset(a);
			expect((await counter.add(a, LONG)).count).toBe(1);
			expect((await counter.add(b, LONG)).count).toBe(2);
		});
	});
}
