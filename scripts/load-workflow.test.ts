import { describe, expect, test } from "bun:test";

const root = new URL("..", import.meta.url).pathname;

interface Workflow {
	readonly on: Record<string, unknown>;
	readonly permissions: Record<string, string>;
	readonly jobs: Record<
		string,
		{
			readonly name?: string;
			readonly permissions?: Record<string, string>;
			readonly "timeout-minutes"?: number;
			readonly steps: ReadonlyArray<{
				readonly run?: string;
				readonly env?: Record<string, string>;
			}>;
		}
	>;
}

const read = async (name: string) => {
	const text = await Bun.file(`${root}.github/workflows/${name}`).text();
	return { text, workflow: Bun.YAML.parse(text) as Workflow };
};

const runsOf = (job: Workflow["jobs"][string]) =>
	job.steps.flatMap((step) => step.run ?? []).join("\n");

describe("the load workflows", () => {
	test("the load workflows read and write nothing (#694)", async () => {
		const short = await read("ci.yml");
		const long = await read("load.yml");
		const jobs = [short.workflow.jobs.load, long.workflow.jobs.long];
		for (const [n, { workflow }] of [short, long].entries()) {
			expect(workflow.permissions).toEqual({ contents: "read" });
			const job = jobs[n];
			if (!job) throw new Error("The load job is gone.");
			expect(job.permissions).toBeUndefined();
			expect(job["timeout-minutes"]).toBeGreaterThan(0);
			expect(JSON.stringify(job)).not.toContain("secrets.");
			expect(runsOf(job)).not.toMatch(/\bgit\b|\bgh\b|publish/);
		}
		expect(Object.keys(long.workflow.on).sort()).toEqual([
			"schedule",
			"workflow_dispatch",
		]);
		const [ci, weekly] = jobs.map((job) => runsOf(job as never));
		expect(ci).toContain("--database sqlite");
		expect(ci).toContain("--database postgres");
		// The tests the unit tests skip run here, and the job fails if they did not.
		const tests = jobs[0]?.steps.find((step) => step.run?.includes(" load/"));
		expect(tests?.env?.MEMBERSHIPS_LOAD).toBe("1");
		expect(ci).toContain("[1-9][0-9]* skip");
		expect(weekly).toContain("--long --database sqlite");
		expect(weekly).toContain("--long --database postgres");
		expect(weekly).toContain("--variant leak --expect memory");
	});
});
