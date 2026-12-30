import { describe, expect, test } from "bun:test";
import { normalized } from "./render.ts";
import { type LoadRecord, withLoad } from "./render-load.ts";

const record: LoadRecord = {
	recordedAt: "2027-01-02T00:00:00.000Z",
	afora: { version: "27.2.0", commit: "abc1234" },
	versions: { Postgres: "17.0" },
	runs: [
		{
			database: "postgres",
			machine: {
				cpu: "A processor",
				cores: 8,
				memoryGB: 16,
				platform: "linux x64",
				bun: "1.4.4",
			},
			steadySeconds: 1800,
			operations: {
				mine: { count: 10, perSecond: 5, p50: 1.5, p95: 3, p99: 12 },
			},
			delay: { p95: 1200 },
			payToFrame: { p95: 2000 },
			stopMs: 1000,
			connections: { peak: 10, held: 0 },
			measures: { memory: { by: 1024 * 1024, ratio: 0.05 } },
		},
	],
	cost: {
		plans: {
			ratio: 1.8,
			ratios: [1.5, 1.8, 2],
			differenceUs: 100,
			p50Ms: { afora: 0.3, hand: 0.2 },
		},
	},
};
const PAGE = "# Page\n\n<!-- load:start -->\n<!-- load:end -->\n";

describe("the block of the load run", () => {
	test("bench:check fails when the block is not what the file gives (#694)", () => {
		const written = withLoad(PAGE, record);
		// What `--check` compares: the page against itself rendered again.
		const current = (page: string) =>
			normalized(page) === normalized(withLoad(page, record));
		expect(current(written)).toBe(true);
		expect(current(written.replace("1.80x", "1.10x"))).toBe(false);
		expect(current(PAGE)).toBe(false);
		expect(written).toContain("A processor");
		expect(withLoad(written, undefined)).toContain("No run has been recorded");
	});
});
