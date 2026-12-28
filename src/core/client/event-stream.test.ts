import { describe, expect, spyOn, test } from "bun:test";
import { readEvents } from "./event-stream";

// #675: what reading a stream of events costs.

describe("readEvents", () => {
	test("looks at each character once, however long the line (#675)", async () => {
		const chunks = ["data: ", ...Array(256).fill("x".repeat(1024)), "\n\n"];
		const total = chunks.join("").length;
		let scanned = 0;
		const real = RegExp.prototype.exec;
		const exec = spyOn(RegExp.prototype, "exec").mockImplementation(function (
			this: RegExp,
			text: string,
		) {
			const from = this.lastIndex;
			const found = real.call(this, text);
			if (this.source === "\\r\\n|\\r|\\n") {
				scanned += (found ? this.lastIndex : text.length) - from;
			}
			return found;
		});
		try {
			let next = 0;
			const events = readEvents({
				read: async () => {
					const chunk = chunks[next++];
					return chunk === undefined
						? { done: true }
						: { done: false, value: new TextEncoder().encode(chunk) };
				},
			});
			const lengths: number[] = [];
			for await (const { data } of events) lengths.push(data.length);
			expect(lengths).toEqual([256 * 1024]);
		} finally {
			exec.mockRestore();
		}
		expect(scanned).toBeGreaterThan(0);
		expect(scanned).toBeLessThanOrEqual(total);
	});
});
