import { describe, expect, it } from "bun:test";
import {
	applicationOf,
	blueprintOf,
	inMemoryProvider,
	useCaseOf,
} from "../../index";
import { declareAs } from "./declared";

const made = () =>
	class Ping extends useCaseOf({
		name: "Ping",
		blueprint: blueprintOf(() => ({})),
		response: blueprintOf(() => ({})),
	}) {
		async execute() {
			return {};
		}
	};

const describedOf = (Ping: ReturnType<typeof made>) =>
	applicationOf({
		name: "app",
		provider: inMemoryProvider(),
		useCases: { Ping },
	}).describe().useCases.Ping;

describe("what a package declares a use case as", () => {
	it("is told by describe, as frozen data (#372)", () => {
		const Ping = made();
		const value = { role: "send", list: [1, "a", true, null], at: { x: 1 } };
		declareAs(Ping, { kind: "notification", name: "mention", value });
		value.role = "other";
		const declared = describedOf(Ping)?.declared;
		expect(declared).toEqual({
			kind: "notification",
			name: "mention",
			value: {
				role: "send",
				list: [1, "a", true, null],
				at: { x: 1 },
			},
		});
		expect(Object.isFrozen(declared)).toBe(true);
		const { at } = (declared as { value: { at: object } }).value;
		expect(Object.isFrozen(at)).toBe(true);
	});

	it("is absent otherwise, and of a class with an execute of its own (#372)", () => {
		expect(describedOf(made())).not.toHaveProperty("declared");
		const Ping = made();
		declareAs(Ping, { kind: "k", name: "n", value: {} });
		class Mine extends Ping {
			override async execute() {
				return {};
			}
		}
		expect(describedOf(Mine as never)).not.toHaveProperty("declared");
	});

	it("is data only: no function, class or other object (#372)", () => {
		const cycle: Record<string, unknown> = {};
		cycle.self = cycle;
		for (const value of [
			{ run: () => 1 },
			{ of: class Held {} },
			{ at: new Date() },
			{ items: new Map() },
			{ none: undefined },
			{ n: Number.NaN },
			{ big: 1n },
			{ s: Symbol("s") },
			cycle,
		]) {
			expect(() => declareAs(made(), { kind: "k", name: "n", value })).toThrow(
				/data/,
			);
		}
		for (const wrong of [
			{ kind: "", name: "n", value: {} },
			{ kind: "k", name: "", value: {} },
		]) {
			expect(() => declareAs(made(), wrong)).toThrow();
		}
	});
});
