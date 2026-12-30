import { afterAll, describe, expect, it } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	cellOf,
	comparable,
	digestOf,
	heldOn,
	howToRecord,
	junitCases,
	kitPaths,
	mergedCases,
	render,
	rowsOf,
	runKits,
	servicePaths,
	unnamed,
} from "./gen-support";
import { PROVIDER_ROWS, SERVICES } from "./support-map";

const root = join(import.meta.dir, "..");
const folder = mkdtempSync(join(tmpdir(), "afora-support-test-"));
afterAll(() => rmSync(folder, { recursive: true, force: true }));

describe("gen-support", () => {
	it("a case in no row fails (#692)", () => {
		const paths = kitPaths();
		expect(rowsOf(paths, PROVIDER_ROWS).problems).toEqual([]);
		expect(
			rowsOf([...paths, "provider contract > new > thing"], PROVIDER_ROWS)
				.problems,
		).toEqual([
			'no row of scripts/support-map.ts takes "provider contract > new > thing".',
		]);
		expect(rowsOf([], PROVIDER_ROWS).problems).toContain(
			'row "writes" has no case.',
		);
	});

	it("a case that asserted nothing, with no declared reason, fails (#692)", () => {
		const path =
			"provider contract > unique keys > insert throws for a repeated unique key";
		const results = { memory: { source: "a", cases: { [path]: "empty" } } };
		expect(render(results as never, { memory: "a" }).problems.join()).toContain(
			"asserted nothing and declares no reason",
		);
	});

	it("a case that did not run is not told as holding (#692)", () => {
		const [first] = kitPaths().filter((path) =>
			path.includes("> unique keys >"),
		);
		const results = {
			memory: { source: "a", cases: { [first as string]: "holds" } },
		};
		const { data } = render(results as never, { memory: "a" });
		const memory = data.slice(data.indexOf('"memory": {'));
		expect(memory).toContain('"unique": {\n\t\t\t"state": "not run"');
	});

	it("an edited cell fails --check (#692)", async () => {
		const page = join(folder, "support.md");
		const real = readFileSync(join(root, "docs/support.md"), "utf8");
		const run = async (text: string) => {
			writeFileSync(page, text);
			const child = Bun.spawn(
				[process.execPath, "scripts/gen-support.ts", "--check", "--page", page],
				{ cwd: root, stdout: "ignore", stderr: "pipe" },
			);
			return [await child.exited, await new Response(child.stderr).text()];
		};
		expect((await run(real))[0]).toBe(0);
		const edited = real.replace("[holds](", "[not run](");
		expect(edited).not.toBe(real);
		const [code, said] = await run(edited);
		expect(code).toBe(1);
		expect(said).toContain("is stale");
	});

	it("changed adapter source shows stale (#692)", () => {
		const before = digestOf([["provider.ts", "export const limit = 1;"]]);
		expect(digestOf([["provider.ts", "// said\nexport const limit=1;"]])).toBe(
			before,
		);
		const after = digestOf([["provider.ts", "export const limit = 2;"]]);
		expect(after).not.toBe(before);
		const cases = Object.fromEntries(kitPaths().map((path) => [path, "holds"]));
		const results = { memory: { source: before, cases } };
		expect(render(results as never, { memory: before }).block).not.toContain(
			"(stale)",
		);
		expect(render(results as never, { memory: after }).block).toContain(
			"(stale)",
		);
	});

	it("a declared row whose cases did not run is not told as not offered (#692)", () => {
		const reason = { reason: "none", page: "x.md" };
		expect(cellOf(["a", "b"], {}, reason)).toEqual({ state: "not run" });
		expect(cellOf(["a", "b"], { a: "holds" }, reason)).toEqual({
			state: "not run",
		});
		// The kit ran, and registered none of the row.
		expect(cellOf(["k > a"], { "k > z": "holds" }, reason)).toEqual({
			state: "not offered",
			reason,
		});
	});

	it("a run of bun test that fails records nothing (#692)", async () => {
		const out = mkdtempSync(join(folder, "kits-"));
		const ran = await runKits(out, async (_, __, env) => {
			writeFileSync(
				join(
					(env as { AFORA_SUPPORT_DIR: string }).AFORA_SUPPORT_DIR,
					"m.json",
				),
				JSON.stringify({
					adapter: "memory",
					cases: [{ path: "a", state: "passed", assertions: 1 }],
				}),
			);
			return 1;
		});
		expect(ran.cases).toEqual({});
		expect(ran.problems.join()).toContain("bun test ended with 1");
	});

	it("what depends on the version of Node is not a difference (#692)", () => {
		const one = { application: "holds" } as const;
		expect(comparable("node", { ...one, passwords: "holds" })).toEqual(one);
		expect(comparable("bun", { passwords: "holds" })).toEqual({
			passwords: "holds",
		});
	});

	it("a result kept from a newer Node keeps the version and the code it ran on (#692)", () => {
		const old = heldOn("node", { passwords: "holds" }, undefined, "a", "24.21");
		const kept = heldOn("node", {}, old, "b", "22.23");
		expect(kept.on).toEqual({ passwords: { node: "24.21", source: "a" } });
		expect(render({ node: kept }, { node: "b" }).block).toContain(
			"[holds](../scripts/smoke.mjs) on Node 24.21 (stale)",
		);
		expect(render({ node: old }, { node: "a" }).block).toContain(
			"[holds](../scripts/smoke.mjs) on Node 24.21 |",
		);
	});

	it("the page says which kits have no row (#692)", () => {
		expect(render({}, {}).block).toContain("No row yet for");
	});

	it("storage has a row for each case of its kit, and a column per backend (#692)", () => {
		const [storage] = SERVICES;
		const paths = servicePaths("storage");
		expect(rowsOf(paths, storage?.rows ?? []).problems).toEqual([]);
		const cases = Object.fromEntries(paths.map((path) => [path, "holds"]));
		const { block } = render(
			{ "storage-memory": { source: "a", cases } } as never,
			{
				"storage-memory": "a",
			},
		);
		expect(block).toContain("### Storage");
		expect(block).toContain(
			"| Capability | In memory | Local disk | S3 (MinIO) |",
		);
		expect(block).toContain(
			"| [not run](../packages/storage/src/contract.ts) |",
		);
		expect(block).toContain("No row yet for hubs");
	});

	it("mail has a row for each case of its kit, under a describe of its own or not (#692)", () => {
		const mail = SERVICES.find(({ id }) => id === "mail");
		expect(rowsOf(servicePaths("mail"), mail?.rows ?? []).problems).toEqual([]);
		expect(
			unnamed("mail", "STARTTLS > service contract (mail: a) > cases > x"),
		).toBe("mail contract > cases > x");
	});

	it("payments has a row for each case, webhook signatures included, and a gateway never run reads not run (#692)", () => {
		const service = SERVICES.find(({ id }) => id === "payments");
		const paths = servicePaths("payments");
		expect(rowsOf(paths, service?.rows ?? []).problems).toEqual([]);
		expect(paths.some((path) => path.includes("> webhook signatures >"))).toBe(
			true,
		);
		const cases = Object.fromEntries(paths.map((path) => [path, "holds"]));
		const { block } = render(
			{ "payments-memory": { source: "a", cases } } as never,
			{ "payments-memory": "a" },
		);
		expect(block).toContain(
			"| Refunds | [holds](../packages/payments/src/contract.ts) | [not run](../packages/payments/src/contract.ts) |",
		);
	});

	it("says what to set to record a column that --all does not ask for (#692)", () => {
		expect(howToRecord("storage-s3")).toContain("STORAGE_INTEGRATION=1");
		expect(howToRecord("mail-smtp")).toContain("MAIL_INTEGRATION=1");
		expect(howToRecord("sqlite")).toStartWith(
			"run `bun run docs:support --all`",
		);
	});

	it("merges the runs of an adapter, and reads a junit report (#692)", () => {
		const one = (state: string, assertions: number) =>
			[{ path: "a", state, assertions }] as never;
		expect(mergedCases([one("passed", 0), one("passed", 2)])).toEqual({
			a: "holds",
		});
		expect(mergedCases([one("passed", 2), one("failed", 1)])).toEqual({
			a: "fails",
		});
		expect(mergedCases([one("not-run", 0)])).toEqual({});
		expect(
			junitCases(
				'<testcase name="a &quot;b&quot;" classname="g" file="x.test.ts" assertions="1" />' +
					'<testcase name="s" classname="g" file="x.test.ts" assertions="0"><skipped /></testcase>' +
					'<testcase name="f" classname="g" file="x.test.ts" assertions="1"><failure /></testcase>' +
					'<testcase name="z" classname="g" file="x.test.ts" assertions="0" />',
			),
		).toEqual([
			{ file: "x.test.ts", name: 'g a "b"', state: "holds" },
			{ file: "x.test.ts", name: "g f", state: "fails" },
			{ file: "x.test.ts", name: "g z", state: "empty" },
		]);
	});
});
