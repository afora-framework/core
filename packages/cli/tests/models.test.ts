/** `afora models check`, against a list of models answered without a network. */
import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type Io, run } from "../src";

const dirs: string[] = [];
const restores: (() => void)[] = [];
afterEach(async () => {
	for (const restore of restores.splice(0)) restore();
	await Promise.all(
		dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })),
	);
});

const CATALOG = {
	data: [
		{ id: "a/full", supported_parameters: ["tools", "structured_outputs"] },
		{ id: "a/plain", supported_parameters: [] },
		{ id: "a/full:free", supported_parameters: ["tools"] },
		{
			id: "a/named",
			canonical_slug: "a/named-20260101",
			supported_parameters: ["tools"],
		},
	],
};

/** A `fetch` that answers `response`, and keeps what was asked. */
function listed(response: () => Response = () => Response.json(CATALOG)) {
	const asked: [string, RequestInit | undefined][] = [];
	const spy = spyOn(globalThis, "fetch").mockImplementation((async (
		url: string,
		init?: RequestInit,
	) => {
		asked.push([String(url), init]);
		return response();
	}) as unknown as typeof fetch);
	restores.push(() => spy.mockRestore());
	return asked;
}

const service = (models: object) => ({
	use: "openRouterModel",
	options: { models },
});

const specOf = (models: object, more: object = {}) => ({
	version: 1,
	services: { model: service(models) },
	...more,
});

/** Runs `afora models check` on `spec`. */
async function check(spec: unknown, ...flags: string[]) {
	const dir = await mkdtemp(join(tmpdir(), "afora-models-"));
	dirs.push(dir);
	await writeFile(join(dir, "afora.json"), JSON.stringify(spec));
	const io = {
		stdout: "",
		stderr: "",
		out: (text: string) => {
			io.stdout += text;
		},
		err: (text: string) => {
			io.stderr += text;
		},
		env: { OPENROUTER_API_KEY: "sk-or-marked-key-0000" },
		isTTY: false,
		cwd: dir,
	};
	const code = await run(["models", "check", ...flags], io satisfies Io);
	expect(io.stdout + io.stderr).not.toContain("sk-or-marked");
	return { code, ...io };
}

const TOOLS = {
	outputs: {
		Assistant: {
			useCases: [],
			pipe: [{ sink: "modelTools", options: { include: [] } }],
		},
	},
};

const asks = (args: object) => ({
	useCases: {
		Ask: {
			implementation: {
				steps: [{ service: "model.generate", args: [args], as: "answer" }],
			},
		},
	},
});

describe("afora models check", () => {
	test("says nothing is wrong, asking the public list once without a key (#491)", async () => {
		const asked = listed();
		const given = await check(
			specOf({
				fast: { id: "a/full:nitro", fallback: ["a/full:free", "a/plain"] },
				careful: { id: "a/named-20260101" },
			}),
		);
		expect(given.stderr).toBe("");
		expect(given.code).toBe(0);
		expect(given.stdout).toContain("4 model ids");
		expect(asked).toHaveLength(1);
		expect(asked[0]?.[0]).toBe("https://openrouter.ai/api/v1/models");
		expect(JSON.stringify(asked[0]?.[1]?.headers ?? {})).not.toContain("sk-or");
	});

	test("an id that does not exist, a fallback too, exits 1 (#491)", async () => {
		listed();
		const given = await check(
			specOf({ fast: { id: "a/full", fallback: ["a/gone"] } }),
		);
		expect(given.code).toBe(1);
		expect(given.stderr).toContain(
			'services.model: the model "a/gone" of "fast" does not exist.',
		);
		expect(given.stderr).not.toContain('"a/full"');
	});

	test("with modelTools in an output, a model without tools exits 1 (#491)", async () => {
		listed();
		const given = await check(
			specOf({ fast: { id: "a/full", fallback: ["a/plain"] } }, TOOLS),
		);
		expect(given.code).toBe(1);
		expect(given.stderr).toContain('"a/plain" of "fast" does not take tools');
		expect(given.stderr).not.toContain("structured");
	});

	test("what a step asks is checked for the alias it names (#491)", async () => {
		listed();
		const given = await check(
			specOf(
				{ fast: { id: "a/plain" }, careful: { id: "a/plain" } },
				asks({ model: "fast", output: {}, tools: "$input.tools" }),
			),
			"--json",
		);
		expect(given.code).toBe(1);
		const document = JSON.parse(given.stdout);
		expect(document).toMatchObject({
			command: "models",
			ok: false,
			exitCode: 1,
		});
		expect(
			document.problems.map((p: { alias: string; problem: string }) => [
				p.alias,
				p.problem,
			]),
		).toEqual([
			["fast", "no_tools"],
			["fast", "no_structured_output"],
		]);
	});

	test("the tools of the message formula are asked of its alias (#491)", async () => {
		listed();
		const message = (model: string, tools?: string[]) => ({
			fields: { thread: "Thread" },
			formulas: [{ use: "message", model, ...(tools && { tools }) }],
		});
		const given = await check(
			specOf(
				{
					fast: { id: "a/plain" },
					careful: { id: "a/plain" },
					other: { id: "a/plain" },
				},
				{
					entities: {
						Message: message("fast", ["Orders.find"]),
						Note: message("careful"),
						Reply: message("other", []),
					},
				},
			),
			"--json",
		);
		expect(
			JSON.parse(given.stdout).problems.map((p: { alias: string }) => p.alias),
		).toEqual(["fast"]);
	});

	test("a spec without openRouterModel asks nothing (#491)", async () => {
		const asked = listed();
		const given = await check({ version: 1 });
		expect(given.code).toBe(0);
		expect(given.stdout).toContain("openRouterModel");
		expect(asked).toEqual([]);
	});

	test("a variant listed after its base does not take its place (#491)", async () => {
		listed(() =>
			Response.json({
				data: [
					{
						id: "a/x",
						canonical_slug: "a/x-20260101",
						supported_parameters: ["tools"],
					},
					{
						id: "a/x:free",
						canonical_slug: "a/x-20260101",
						supported_parameters: [],
					},
					{ id: "a/y:batch", canonical_slug: "a/y", supported_parameters: [] },
					{ id: "a/y", canonical_slug: "a/y", supported_parameters: ["tools"] },
				],
			}),
		);
		const given = await check(
			specOf({ fast: { id: "a/x-20260101" }, careful: { id: "a/y" } }, TOOLS),
		);
		expect(given.stderr).toBe("");
		expect(given.code).toBe(0);
	});

	for (const [name, response] of [
		[
			"a status that is not a success",
			() => new Response("no", { status: 500 }),
		],
		["what is not a list", () => Response.json({ other: 1 })],
		["what is not JSON", () => new Response("no")],
		["a body that is null", () => Response.json(null)],
		["an entry that is null", () => Response.json({ data: [null] })],
		[
			"parameters that are no list",
			() =>
				Response.json({ data: [{ id: "a/full", supported_parameters: 3 }] }),
		],
	] as const) {
		test(`${name} exits 1 and says the list was not read (#491)`, async () => {
			listed(response);
			const given = await check(specOf({ fast: { id: "a/full" } }));
			expect(given.code).toBe(1);
			expect(given.stderr).toContain("Could not read the list of models");
			expect(given.stderr).not.toMatch(
				/TypeError|is not a function|null|destructure/i,
			);
		});
	}

	test("a spec that cannot be read exits 1, and `models` alone is a misuse (#491)", async () => {
		const given = await check({}, "missing.json");
		expect(given.code).toBe(1);
		expect(given.stderr).toContain("missing.json");
		const io = { out() {}, err() {}, env: {}, isTTY: false, cwd: "." };
		expect(await run(["models"], io)).toBe(2);
		expect(await run(["models", "list"], io)).toBe(2);
	});
});
