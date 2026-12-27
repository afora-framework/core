import { describe, expect, test } from "bun:test";
import { endChanges, inChanges, noteChange, startChanges } from "./changes";

describe("the changes of an attempt", () => {
	const taking = () => {
		const taken: object[] = [];
		const changes = startChanges((record) => {
			taken.push(record);
			return () => {};
		});
		if (changes === undefined) throw new Error("no AsyncLocalStorage");
		return { taken, changes };
	};

	test("take the state of a record once, in each attempt around the change", async () => {
		const [first, second] = [{}, {}];
		const outer = taking();
		await inChanges(outer.changes, async () => {
			noteChange(first);
			const inner = taking();
			await inChanges(inner.changes, async () => {
				await Promise.resolve();
				for (const record of [first, second, first, second]) {
					noteChange(record);
				}
			});
			expect(inner.taken).toEqual([first, second]);
			expect([...outer.changes.undo.keys()]).toEqual([first, second]);
			endChanges(inner.changes);
			expect(inner.changes.undo.size).toBe(0);
		});
		endChanges(outer.changes);
	});

	test("leave out what is changed outside, or after the end", async () => {
		const outer = taking();
		const inner = inChanges(outer.changes, taking);
		noteChange({});
		const late = {};
		const go = Promise.withResolvers<void>();
		// A promise the attempt did not wait for.
		const left = inChanges(inner.changes, async () => {
			await go.promise;
			noteChange(late);
		});
		endChanges(inner.changes);
		go.resolve();
		await left;
		expect(inner.taken).toEqual([]);
		expect(outer.taken).toEqual([late]);
		endChanges(outer.changes);
	});
});
