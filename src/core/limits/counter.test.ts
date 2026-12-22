import { describe, expect, test } from "bun:test";
import { withRuntime } from "../../index";
import { manualClock } from "../../testing/clock";
import { memoryCounter } from "./counter";

const MINUTE = 60_000;

describe("memoryCounter (#272)", () => {
	test("holds maxKeys at most, and forgets the lowest counts first (#272)", async () => {
		const counter = memoryCounter({ maxKeys: 10 });
		for (let time = 0; time < 5; time++) counter.add("blocked", MINUTE);
		for (let key = 0; key < 100; key++) counter.add(`flood:${key}`, MINUTE);
		expect(await counter.add("blocked", MINUTE)).toMatchObject({ count: 6 });
		// Forgotten, so counted from 1 again.
		expect(await counter.add("flood:0", MINUTE)).toMatchObject({ count: 1 });
	});

	test("holds one key when that is all it may (#272)", async () => {
		const counter = memoryCounter({ maxKeys: 1 });
		counter.add("a", MINUTE);
		expect(await counter.add("a", MINUTE)).toMatchObject({ count: 2 });
		counter.add("b", MINUTE);
		expect(await counter.add("a", MINUTE)).toMatchObject({ count: 1 });
	});

	test("makes room of the windows that ended before any other (#272)", async () => {
		const clock = manualClock("2027-01-01T00:00:00Z");
		await withRuntime({ clock }, async () => {
			const counter = memoryCounter({ maxKeys: 2 });
			for (let time = 0; time < 9; time++) counter.add("ended", 1000);
			counter.add("open", MINUTE);
			clock.advance(2000);
			counter.add("new", MINUTE);
			expect(await counter.add("open", MINUTE)).toMatchObject({ count: 2 });
		});
	});

	test("a clock that goes back does not keep a key for longer than its window (#272)", async () => {
		const clock = manualClock("2030-01-01T00:00:00Z");
		await withRuntime({ clock }, async () => {
			const counter = memoryCounter();
			counter.add("a", MINUTE);
			clock.set("2027-01-01T00:00:00Z");
			const { count, resetsAt } = await counter.add("a", MINUTE);
			expect([count, resetsAt - clock()]).toEqual([2, MINUTE]);
		});
	});

	test.each([0, -1, 1.5, Number.NaN])(
		"refuses maxKeys %p (#272)",
		(maxKeys) => {
			expect(() => memoryCounter({ maxKeys })).toThrow(TypeError);
		},
	);
});
