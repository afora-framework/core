import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { cpus } from "node:os";
import { dirname, join } from "node:path";
import { generate, repairSpec, type Spec, validateSpec } from "@afora/codegen";
import { stages } from "./catalogs.ts";
import { type Evaluation, invariantsOf } from "./eval/invariants.ts";
import { readCalls, repairsOf, replay } from "./scripts/replay.ts";

/**
 * The repair of `@afora/codegen` on what agents wrote: the first
 * `afora_spec_write` of each run of the second evaluation (27.1.0-beta.5).
 * Offline: the specs are read from the recorded calls and the invariants run
 * on the code generated from them, as `eval/check.ts` runs them on a run.
 */

const RUNS = "runs";
const ROUND = "2026-12-15T03";
const OUT = ".tmp/repair";
/** The runs whose first write was not JSON: it never reached a tool, so it was not recorded. */
const UNPARSED = [
	"2026-12-15T03-30-32-claude-sonnet-5-5-b3-memory-5",
	"2026-12-15T03-31-23-claude-sonnet-5-5-b2-memory-4",
];
/**
 * The runs whose first write has issues of its own beside the collisions:
 * commands left with no use case, and a malformed `errors`.
 */
const INVALID = [
	"2026-12-15T03-30-32-claude-sonnet-5-5-b3-memory-6",
	"2026-12-15T03-31-23-claude-sonnet-5-5-b2-memory-5",
];

// biome-ignore lint/suspicious/noExplicitAny: the spec an agent wrote, of any shape
type Json = any;
interface Written {
	readonly run: string;
	readonly brief: 2 | 3;
	readonly checks: number;
	readonly spec: Json;
}

const runs = (await readdir(RUNS)).filter((run) => run.startsWith(ROUND));
const written: Written[] = [];
for (const run of runs.sort()) {
	const json = async (name: string): Promise<Json> =>
		JSON.parse(await readFile(join(RUNS, run, name), "utf8"));
	const call = (await json("tool-calls.json")).find(
		({ tool }: { tool: string }) => tool === "afora_spec_write",
	);
	if (call === undefined) continue;
	const { brief, checks } = await json("run.json");
	written.push({ run, brief, checks, spec: call.arguments.spec });
}

const codes = (spec: Json) =>
	validateSpec(spec, {}, { stages }).map(
		({ code, path }) => `${code}@${path.join(".")}`,
	);
const repair = (spec: Json) =>
	repairSpec(spec, validateSpec(spec, {}, { stages }));

/** `spec` with each command `<Name>` renamed `Cmd<Name>`, as an agent that renames the commands would. */
function withCommandsRenamed(spec: Json): Spec {
	const next = structuredClone(spec);
	const names = new Map(
		Object.keys(spec.commands).map((name) => [name, `Cmd${name}`]),
	);
	const byKey = (value: Json, rename: (key: string) => string) =>
		Object.fromEntries(
			Object.entries(value).map(([key, held]) => [rename(key), held]),
		);
	next.commands = byKey(next.commands, (key) => names.get(key) as string);
	for (const output of Object.values<Json>(next.outputs)) {
		output.commands = output.commands.map((name: string) => names.get(name));
		for (const { options } of output.pipe) {
			if (options?.route === undefined) continue;
			options.route = byKey(options.route, (id) => {
				const [command = "", operation] = id.split(".");
				return `${names.get(command)}.${operation}`;
			});
		}
	}
	return next;
}

/** Code without what a longer name changes in its layout: spaces, trailing commas, the order of imported names and `{ A: A }` for `{ A }`. */
const layoutOut = (code: string) =>
	code
		.replace(/(import(?: type)? )\{([^}]*)\}/g, (_, start, names: string) => {
			const sorted = names
				.split(",")
				.map((name) => name.trim())
				.filter(Boolean)
				.sort();
			return `${start}{${sorted.join(",")}}`;
		})
		.replace(/\b(\w+): \1\b/g, "$1")
		.replace(/\s+/g, "")
		.replace(/,(?=[)\]}])/g, "");

beforeAll(() => rm(OUT, { recursive: true, force: true }));
afterAll(() => rm(OUT, { recursive: true, force: true }));

describe("the repair on the first spec write of the 27.1.0-beta.5 runs", () => {
	test("28 of the 30 runs recorded one, and each has a name_collision (#464)", () => {
		expect(runs).toHaveLength(30);
		const recorded = new Set(written.map(({ run }) => run));
		expect(runs.filter((run) => !recorded.has(run))).toEqual(UNPARSED);
		for (const { spec } of written) {
			expect(codes(spec).join()).toContain("name_collision");
		}
	});

	test("no name_collision is left, and what a spec had besides is told as before (#464)", () => {
		for (const { run, spec } of written) {
			const { spec: fixed, repaired } = repair(spec);
			expect(repaired).toHaveLength(3);
			const left = codes(fixed);
			if (!INVALID.includes(run)) expect([run, left]).toEqual([run, []]);
			else {
				// its own mistakes, which renaming the commands by hand leaves too
				expect(left.length).toBeGreaterThan(0);
				expect(left.join()).not.toContain("name_collision");
				expect(left.map((code) => code.replace(/Repository\b/g, ""))).toEqual(
					codes(withCommandsRenamed(spec)).map((code) =>
						code.replace(/\bCmd/g, ""),
					),
				);
			}
		}
	});

	test("the code generated is the same apart from the renamed names (#464)", () => {
		for (const { run, spec } of written) {
			if (INVALID.includes(run)) continue;
			const { spec: fixed } = repair(spec);
			// The spec as written generates nothing, so both sides get other
			// commands: they differ only by what the repair renamed.
			const code = (of: Spec, names: readonly string[] = []) =>
				generate(of, {}, { stages }).map(({ path, contents }) => [
					path,
					layoutOut(
						names.reduce(
							(text, name) =>
								text.replace(new RegExp(`\\b${name}Repository\\b`, "g"), name),
							contents,
						),
					),
				]);
			expect(
				code(withCommandsRenamed(fixed), Object.keys(spec.repositories)),
			).toEqual(code(withCommandsRenamed(spec)));
		}
	});

	test("the invariants of the evaluation pass on the repaired specs (#464)", async () => {
		const queue = written.filter(({ run }) => !INVALID.includes(run));
		const failed: Record<string, string[]> = {};
		const worker = async () => {
			for (let next = queue.shift(); next; next = queue.shift()) {
				const { run, brief, checks, spec } = next;
				const dir = join(OUT, run);
				for (const file of generate(repair(spec).spec, {}, { stages })) {
					const path = join(dir, file.path);
					await mkdir(dirname(path), { recursive: true });
					await writeFile(path, file.contents);
				}
				const child = Bun.spawn(
					[
						process.execPath,
						"eval/check.ts",
						"afora",
						dir,
						String(brief),
						"memory",
						String(checks),
					],
					{ stdout: "pipe", stderr: "pipe" },
				);
				const [out, error] = await Promise.all([
					new Response(child.stdout).text(),
					new Response(child.stderr).text(),
					child.exited,
				]);
				const last = out.trim().split("\n").at(-1);
				if (!last) {
					failed[run] = [error.trim().split("\n")[0] ?? "no output"];
					continue;
				}
				const { passed, checks: made } = JSON.parse(last) as Evaluation;
				const bad = made.filter(({ ok }) => !ok);
				if (bad.length > 0 || !invariantsOf(brief).every((id) => passed[id])) {
					failed[run] = bad.map(
						({ invariant, name, detail }) => `${invariant}: ${name}: ${detail}`,
					);
				}
			}
		};
		await Promise.all(
			Array.from({ length: Math.min(4, cpus().length) }, worker),
		);
		expect(failed).toEqual({});
	}, 180_000);
});

describe("replaying a run made before writes were repaired", () => {
	// its first write was refused, and the generation after it failed
	const calls = `${RUNS}/2026-12-15T18-49-58-claude-sonnet-5-5-b2-memory-10/tool-calls.json`;

	/**
	 * The calls with the one query the validator refuses since 27.1.0-rc.2 written
	 * right (#459): a field of the entity goes under `where`.
	 */
	const readWithQuery = async () =>
		JSON.parse(JSON.stringify(await readCalls(calls)), (_key, value) =>
			typeof value?.find === "string" && value.args?.[0]?.eventId
				? { ...value, args: [{ where: value.args[0] }] }
				: value,
		) as Awaited<ReturnType<typeof readCalls>>;

	test("a spec its server refused is refused on replay: the replay is the run (#464)", async () => {
		const recorded = await readWithQuery();
		const dir = join(OUT, "replay");
		await replay(recorded, dir);
		const spec = JSON.parse(await readFile(join(dir, "afora.json"), "utf8"));
		expect(Object.keys(spec.repositories)).not.toContain("EventsRepository");
		// a server that repairs writes it, so the recorded failure does not happen
		await expect(replay(recorded, dir, { repairs: true })).rejects.toThrow(
			"succeeded on replay but failed in the run",
		);
	}, 60_000);

	test("another write that would be repaired throws, never a silent difference (#464)", async () => {
		const entities = { Post: { fields: { title: "text" } } };
		const upsert = {
			tool: "afora_spec_upsert",
			arguments: {
				kind: "repository",
				name: "Post",
				declaration: { entity: "Post", actions: ["findById"] },
			},
			isError: false,
		};
		const write = {
			tool: "afora_spec_write",
			arguments: { spec: { version: 1, entities } },
			isError: false,
		};
		const dir = join(OUT, "upsert");
		await expect(replay([write, upsert], dir)).rejects.toThrow(
			"was repaired on replay",
		);
		await replay([write, upsert], dir, { repairs: true });
	}, 60_000);

	test("run.json says whether its server repaired; without it, the version does (#464)", () => {
		const of = (aforaVersion?: string, repairs?: boolean) =>
			repairsOf({ aforaVersion, repairs });
		expect([undefined, "27.1.0-rc.1", "26.9.0"].map((v) => of(v))).toEqual([
			false,
			false,
			false,
		]);
		expect(["27.2.0-beta.1", "27.10.0", "28.0.0"].map((v) => of(v))).toEqual([
			true,
			true,
			true,
		]);
		expect(of("27.1.0-rc.1", true)).toBe(true);
		expect(of("27.2.0-beta.1", false)).toBe(false);
	});
});
