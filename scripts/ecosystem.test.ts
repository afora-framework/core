/**
 * The check of the packages listed in ecosystem.json: the list, the runner, the
 * workflows and the report. No network and no Docker: `bun run test:ecosystem`.
 */
import { describe, expect, test } from "bun:test";
import {
	mkdirSync,
	mkdtempSync,
	readFileSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	type Deps,
	type ExecOptions,
	exitCodeOf,
	IMAGE,
	ownEntry,
	packageDirs,
	RunnerError,
	runEntry,
} from "./ecosystem.ts";
import { parseEcosystem, readEcosystem } from "./ecosystem-list.ts";
import { namesOf, readResults, report, TITLE } from "./ecosystem-report.ts";

const root = join(import.meta.dir, "..");

const entry = {
	name: "some-package",
	repository: "https://github.com/owner/repository",
	ref: "0123456789abcdef0123456789abcdef01234567",
	test: "bun test",
};

const listOf = (...entries: unknown[]) => JSON.stringify({ packages: entries });
const refused = (change: object) => () =>
	parseEcosystem(listOf({ ...entry, ...change }));

describe("ecosystem.json", () => {
	test("the repository's list is valid (#345)", () => {
		const entries = readEcosystem(join(root, "ecosystem.json"));
		expect(entries.map(({ name }) => name)).toContain("afora-blog");
		expect(parseEcosystem(listOf())).toEqual([]);
		expect(
			parseEcosystem(
				listOf({
					...entry,
					name: "@scope/name",
					ref: "refs/tags/v1.0.0+build",
					directory: "packages/one",
					uses: ["@afora/core"],
					control: "27.1.0-rc.4",
				}),
			),
		).toHaveLength(1);
	});

	test("a branch as ref, an empty test, an unknown key, a directory with .. and a non-GitHub repository are refused (#345)", () => {
		for (const ref of ["main", "refs/heads/main", "v1.0.0", "0123abc"])
			expect(refused({ ref })).toThrow(/some-package.*ref/);
		for (const command of ["", "  ", "bun test\nrm -rf /", undefined])
			expect(refused({ test: command })).toThrow(/some-package.*test/);
		expect(refused({ branch: "main" })).toThrow(/some-package.*branch/);
		for (const directory of ["..", "a/../../b", "/etc", "a\\..\\b", ""])
			expect(refused({ directory })).toThrow(/some-package.*directory/);
		for (const repository of [
			"https://gitlab.com/owner/repository",
			"http://github.com/owner/repository",
			"https://user:token@github.com/owner/repository",
			"https://github.com/owner/repository.git",
			"https://github.com/owner/repository?ref=main",
			"https://github.com/owner/..",
			"git@github.com:owner/repository",
		])
			expect(refused({ repository })).toThrow(/some-package.*repository/);
		expect(refused({ name: "Upper" })).toThrow(/name/);
		expect(refused({ name: "a".repeat(215) })).toThrow(/name/);
		expect(refused({ uses: ["left-pad"] })).toThrow(/some-package.*uses/);
		expect(refused({ control: "latest" })).toThrow(/some-package.*control/);
		expect(() => parseEcosystem(listOf(entry, entry))).toThrow(
			/some-package.*name/,
		);
		expect(() => parseEcosystem('{"packages":[],"more":1}')).toThrow(/more/);
		expect(() => parseEcosystem("[]")).toThrow(/packages/);
		expect(() => parseEcosystem(listOf(null))).toThrow(/entry 0/);
	});
});

describe("pack", () => {
	test("only the folders of packages/ that hold a package.json are packed (#345)", () => {
		const dir = temp();
		for (const folder of ["packages/one", "packages/empty"])
			mkdirSync(join(dir, folder), { recursive: true });
		writeFileSync(join(dir, "packages/one/package.json"), "{}");
		// a file beside the packages, as packages/maturity.json is
		writeFileSync(join(dir, "packages/maturity.json"), "{}");
		expect(packageDirs(dir)).toEqual([".", "packages/one"]);
	});
});

describe("selftest", () => {
	test("selftest takes its own entry by name, wherever it is in the list (#345)", () => {
		const blog = { ...entry, name: "afora-blog" };
		expect(ownEntry([entry, blog])).toBe(blog);
		expect(() => ownEntry([entry])).toThrow(/afora-blog/);
	});
});

const STOP = /^::stop-commands::([0-9a-f-]{36})\n$/;

interface Call {
	argv: string[];
	options: ExecOptions;
}

/**
 * A runner whose commands are recorded. `answer` says how git ends and what the
 * command of a container exits with; `docker` how the docker CLI itself ends.
 */
function fake(
	answer: (call: Call, side: string) => number | "timeout" = () => 0,
	docker: (argv: string[]) => number = () => 0,
) {
	const calls: Call[] = [];
	const events: string[] = [];
	const containers = new Map<string, { call: Call; side: string }>();
	const exits = new Map<string, number>();
	let side = "";
	const deps: Deps = {
		exec: async (argv, options) => {
			const call = { argv, options };
			calls.push(call);
			events.push(`exec ${argv[0]} ${argv[1]}`);
			const done = (code: number | "timeout") =>
				code === "timeout"
					? { code: 137, timedOut: true }
					: { code, timedOut: false };
			if (argv[0] !== "docker") return done(answer(call, side));
			const name = argv.at(-1) as string;
			if (argv[1] === "create") {
				if (argv.includes("/runner/prepare.ts"))
					side = JSON.parse(name).version ? "control" : "new";
				containers.set(argv[argv.indexOf("--name") + 1] as string, {
					call,
					side,
				});
			}
			if (argv[1] === "logs") {
				const made = containers.get(name);
				if (!made) throw new Error(`no container ${name}`);
				const code = answer(made.call, made.side);
				if (code === "timeout") return done(code);
				exits.set(name, code);
			}
			const failed = docker(argv);
			return argv[1] === "wait" && failed === 0
				? { ...done(0), stdout: `${exits.get(name)}\n` }
				: done(failed);
		},
		write: (text) => void events.push(text),
		latest: async () => "27.0.0",
	};
	return { deps, calls, events };
}

const isPrepare = ({ argv }: Call) =>
	argv[1] === "create" && argv.includes("/runner/prepare.ts");
const isTest = ({ argv }: Call) => argv[1] === "create" && argv.includes("sh");

const run = (deps: Deps, change: object = {}) =>
	runEntry({
		entry: { ...entry, ...change },
		packages: "/tmp/packages",
		core: "27.2.0",
		sha: "a".repeat(40),
		deps,
	});

describe("the runner", () => {
	test("control pass and new fail is a regression, control fail never blocks (#345)", async () => {
		const outcomeOf = async (
			answer: Parameters<typeof fake>[0],
		): Promise<string> => {
			const { result, flaky } = await run(fake(answer).deps);
			return `${result.outcome}${flaky ? " flaky" : ""}`;
		};
		expect(await outcomeOf(() => 0)).toBe("pass");
		expect(
			await outcomeOf((call, side) => (isTest(call) && side === "new" ? 1 : 0)),
		).toBe("regression");
		expect(
			await outcomeOf((call, side) =>
				isPrepare(call) && side === "new" ? 1 : 0,
			),
		).toBe("regression");
		expect(
			await outcomeOf((call, side) =>
				isTest(call) && side === "new" ? "timeout" : 0,
			),
		).toBe("regression");
		for (const fails of [isTest, isPrepare])
			expect(await outcomeOf((call) => (fails(call) ? 1 : 0))).toBe(
				"control-failed",
			);
		expect(
			await outcomeOf(({ argv }) => (argv.includes("fetch") ? 128 : 0)),
		).toBe("control-failed");
		expect(exitCodeOf("regression")).toBe(1);
		expect(exitCodeOf("control-failed")).toBe(0);
		expect(exitCodeOf("pass")).toBe(0);

		// a failing test and a failing install are tried once more, a hang is not
		let failures = 0;
		expect(
			await outcomeOf((call, side) =>
				isTest(call) && side === "new" && failures++ === 0 ? 1 : 0,
			),
		).toBe("pass flaky");
		failures = 0;
		expect(
			await outcomeOf((call) => (isPrepare(call) && failures++ === 0 ? 1 : 0)),
		).toBe("pass");
		const hang = fake((call, side) =>
			isTest(call) && side === "new" ? "timeout" : 0,
		);
		await run(hang.deps);
		expect(hang.calls.filter(isTest)).toHaveLength(2);

		// docker's own failure is no verdict on the package
		for (const command of ["create", "start", "wait", "image"])
			await expect(
				run(
					fake(
						() => 0,
						([, sub]) =>
							sub === command || (command === "image" && sub === "pull")
								? 1
								: 0,
					).deps,
				),
			).rejects.toThrow(RunnerError);

		// while a test that exits 125 is a test that failed
		expect(await outcomeOf((call) => (isTest(call) ? 125 : 0))).toBe(
			"control-failed",
		);
		expect(
			await outcomeOf((call, side) =>
				isTest(call) && side === "new" ? 125 : 0,
			),
		).toBe("regression");

		// a package of ours that is not built here is no verdict on either side
		const missing = fake((call, side) =>
			isPrepare(call) && side === "new" ? 3 : 0,
		);
		expect((await run(missing.deps)).result.outcome).toBe("untestable");
		expect(missing.calls.filter(isPrepare)).toHaveLength(2);
		expect(exitCodeOf("untestable")).toBe(0);

		const { result } = await run(fake().deps);
		expect(result).toEqual({
			name: "some-package",
			outcome: "pass",
			control: "27.0.0",
			core: "27.2.0",
			sha: "a".repeat(40),
		});
	});

	test("the test runs with no network and no environment of the host (#345)", async () => {
		process.env.ECOSYSTEM_SENTINEL = "host-secret";
		const { deps, calls } = fake();
		await run(deps);
		delete process.env.ECOSYSTEM_SENTINEL;

		expect(calls.filter(isTest)).toHaveLength(2);
		for (const { argv, options } of calls) {
			expect(["git", "docker"]).toContain(argv[0] as string);
			expect(Object.values(options.env)).not.toContain("host-secret");
			if (argv[1] !== "create") continue;
			const text = argv.join(" ");
			expect(text).toContain("--cap-drop ALL");
			expect(text).toContain("--security-opt no-new-privileges");
			expect(text).toContain("--pids-limit 512");
			expect(text).toContain("--memory 4g");
			expect(text).not.toMatch(/--env|--privileged|--volume| -v |docker\.sock/);
			expect(argv.filter((_, i) => argv[i - 1] === "-e")).toEqual([
				"HOME=/tmp",
			]);
			expect(argv).toContain(IMAGE);
			// the checkout and the tarballs are read-only wherever they are
			for (const mount of argv.filter((_, i) => argv[i - 1] === "--mount"))
				if (!mount.includes("target=/work")) expect(mount).toMatch(/readonly$/);
		}
		for (const { argv } of calls.filter(isTest)) {
			expect(argv.join(" ")).toContain("--network none");
			expect(argv.join(" ")).not.toContain("target=/src");
		}
		// each side installs into a folder of its own
		const works = calls
			.filter(isPrepare)
			.map(({ argv }) => argv.find((a) => a.endsWith("target=/work")));
		expect(new Set(works).size).toBe(2);
		expect(IMAGE).toMatch(/@sha256:[0-9a-f]{64}$/);
	});

	test("a test command is one argument, never a shell string of the host (#345)", async () => {
		const command = 'bun test -t "a b"; touch /tmp/x #$(id)`id`';
		const { deps, calls } = fake();
		await run(deps, { test: command });
		for (const call of calls.filter(isTest)) {
			expect(call.argv.slice(call.argv.indexOf(IMAGE) + 1)).toEqual([
				"sh",
				"-c",
				'cd /work/package && exec sh -c "$0"',
				command,
			]);
		}
		for (const call of calls.filter((call) => !isTest(call)))
			expect(call.argv.join(" ")).not.toContain(command);
	});

	test("the output of a package cannot issue workflow commands (#345)", async () => {
		const { deps, events } = fake();
		await run(deps);
		const tokens = new Set<string>();
		let open: string | undefined;
		let guarded = 0;
		for (const event of events) {
			const token = STOP.exec(event)?.[1];
			if (token) {
				expect(open).toBeUndefined();
				expect(tokens.has(token)).toBe(false);
				tokens.add(token);
				open = token;
			} else if (open && event === `\n::${open}::\n`) open = undefined;
			// git and the containers print what the package and its server say
			else if (/^exec (git|docker logs)/.test(event)) {
				expect(open).toBeDefined();
				guarded++;
			}
		}
		expect(open).toBeUndefined();
		// init, fetch, checkout, and two installs and two tests
		expect(guarded).toBe(7);
	});
});

// biome-ignore lint/suspicious/noExplicitAny: a parsed workflow, read and mutated
type Workflow = any;

const workflow = (name: string): Workflow =>
	Bun.YAML.parse(readFileSync(join(root, ".github/workflows", name), "utf8"));

/**
 * Why a workflow may not run the code of others; empty when it may. Given the
 * parsed file, so that the same rules are asked of a copy that breaks one.
 */
function unsafe(file: Workflow): string[] {
	const found: string[] = [];
	const readOnly = (permissions: unknown) =>
		JSON.stringify(permissions) === '{"contents":"read"}';
	if (!readOnly(file.permissions)) found.push("permissions of the workflow");
	for (const event of Object.keys(file.on))
		if (!["workflow_call", "workflow_dispatch"].includes(event))
			found.push(`event ${event}`);
	if (file["cache-mode"] !== "none") found.push("cache of the workflow");
	const text = JSON.stringify(file);
	for (const word of [
		/secrets\b/i,
		/github\.token|GITHUB_TOKEN|GH_TOKEN/,
		/id-token/,
		/toJSON\(github\)/,
		/actions\/cache/,
	])
		if (word.test(text)) found.push(`text ${word.source}`);
	for (const [id, job] of Object.entries<Workflow>(file.jobs)) {
		if (job.permissions !== undefined && !readOnly(job.permissions))
			found.push(`permissions of ${id}`);
		if (job.environment !== undefined) found.push(`environment of ${id}`);
		if (job["cache-mode"] !== undefined) found.push(`cache of ${id}`);
		for (const step of [job, ...(job.steps ?? [])]) {
			const uses: string | undefined = step.uses;
			if (uses && !/^(\.\/|\$\/)|@[0-9a-f]{40}$/.test(uses))
				found.push(`${uses} is not pinned`);
			if (
				uses?.startsWith("actions/checkout@") &&
				step.with?.["persist-credentials"] !== false
			)
				found.push(`${id} keeps the credentials of the checkout`);
			if (
				uses?.startsWith("oven-sh/setup-bun@") &&
				step.with?.["no-cache"] !== true
			)
				found.push(`${id} uses a cache`);
			if (
				uses?.startsWith("actions/upload-artifact@") &&
				step.with?.overwrite !== true
			)
				found.push(`${id} cannot be run again`);
			if (step.run?.includes("${{"))
				found.push(`${id} has an expression in a script`);
		}
	}
	return found;
}

describe("the workflows", () => {
	test("ecosystem.yml has no write permission, secret, id-token or environment (#345)", () => {
		const file = workflow("ecosystem.yml");
		expect(unsafe(file)).toEqual([]);
		expect(Object.keys(file.jobs)).toEqual(["pack", "run", "selftest", "gate"]);

		// each rule fails on a copy that breaks it
		const broken: ((copy: Workflow) => void)[] = [
			(copy) => {
				delete copy["cache-mode"];
			},
			(copy) => {
				copy.jobs.pack["cache-mode"] = "write";
			},
			(copy) => {
				copy.permissions.issues = "write";
			},
			(copy) => {
				copy.jobs.run.permissions = { contents: "read", issues: "write" };
			},
			(copy) => {
				copy.jobs.run.secrets = "inherit";
			},
			(copy) => {
				copy.on.pull_request_target = null;
			},
			(copy) => {
				copy.on.pull_request = null;
			},
			(copy) => {
				copy.jobs.run.environment = "npm";
			},
			(copy) => {
				copy.jobs.run.permissions = { "id-token": "write" };
			},
			(copy) => {
				copy.jobs.run.steps[0].uses = "actions/checkout@v7";
			},
			(copy) => {
				delete copy.jobs.run.steps[0].with["persist-credentials"];
			},
			(copy) => {
				delete copy.jobs.run.steps[1].with["no-cache"];
			},
			(copy) => {
				// biome-ignore lint/suspicious/noTemplateCurlyInString: an expression of Actions
				copy.jobs.run.steps.push({ run: 'echo "${{ matrix.name }}"' });
			},
			(copy) => {
				delete copy.jobs.run.steps.at(-1).with.overwrite;
			},
		];
		for (const change of broken) {
			const copy = structuredClone(file);
			change(copy);
			expect(unsafe(copy)).not.toEqual([]);
		}
	});

	test("one job of ecosystem.yml says whether the whole check passed (#345)", () => {
		const { jobs } = workflow("ecosystem.yml");
		expect(jobs.gate.name).toBe("Ecosystem");
		expect(jobs.gate.needs).toEqual(["pack", "run", "selftest"]);
		expect(jobs.gate.if).toBe("always()");
		const [step] = jobs.gate.steps;
		expect(Object.keys(step.env)).toEqual(["PACK", "SELFTEST", "RUN", "NAMES"]);
		const passes = (
			PACK: string,
			RUN: string,
			NAMES: string,
			SELFTEST = "success",
		) =>
			Bun.spawnSync(["bash", "-e", "-c", step.run], {
				env: { PACK, RUN, NAMES, SELFTEST },
			}).exitCode === 0;
		expect(passes("success", "success", '["a"]')).toBe(true);
		expect(passes("success", "skipped", "[]")).toBe(true);
		expect(passes("success", "skipped", '["a"]')).toBe(false);
		expect(passes("success", "failure", '["a"]')).toBe(false);
		expect(passes("success", "cancelled", '["a"]')).toBe(false);
		expect(passes("failure", "skipped", "")).toBe(false);
		expect(passes("cancelled", "skipped", "[]")).toBe(false);
		for (const selftest of ["failure", "cancelled", "skipped"])
			expect(passes("success", "success", '["a"]', selftest)).toBe(false);
	});

	test("the runner is tried in containers by this workflow and on a change to its files, never by the unit tests (#345)", () => {
		const command = "bun scripts/ecosystem.ts selftest";
		const runs = (job: { steps?: { run?: string }[] }) =>
			job.steps?.some(({ run }) => run === command);
		expect(runs(workflow("ecosystem.yml").jobs.selftest)).toBe(true);
		const ci = workflow("ci.yml");
		expect(Object.values<Workflow>(ci.jobs).some(runs)).toBeFalsy();
		expect(
			ci.jobs.test.steps.some(
				({ run }: { run?: string }) => run === "bun run test:ecosystem",
			),
		).toBe(true);
		expect(workflow("ecosystem-changes.yml")).toEqual({
			name: "Ecosystem on a change",
			on: {
				pull_request: {
					// a release pull request is already checked by ci.yml
					"branches-ignore": ["main", "release/**"],
					paths: [
						"ecosystem.json",
						"scripts/ecosystem*",
						"tests/ecosystem/**",
						".github/workflows/ecosystem*",
					],
				},
			},
			permissions: { contents: "read" },
			jobs: {
				ecosystem: {
					permissions: { contents: "read" },
					uses: "$/.github/workflows/ecosystem.yml",
				},
			},
		});
	});

	test("the release pull request runs the check (#345)", () => {
		const ci = workflow("ci.yml");
		expect(Object.keys(ci.on)).toContain("pull_request");
		expect(ci.jobs.ecosystem).toEqual({
			if: "github.event_name == 'pull_request' && (github.base_ref == 'main' || startsWith(github.base_ref, 'release/'))",
			permissions: { contents: "read" },
			uses: "$/.github/workflows/ecosystem.yml",
			// biome-ignore lint/suspicious/noTemplateCurlyInString: an expression of Actions
			with: { ref: "${{ github.event.pull_request.head.sha }}" },
		});
	});
});

const sha = (digit: string) => digit.repeat(40);
const result = (change: object = {}) => ({
	name: "some-package",
	outcome: "regression" as const,
	control: "27.1.0",
	core: "27.2.0-beta.8",
	sha: sha("b"),
	...change,
});

/** A folder as `gh run download` writes it: one folder for each artifact. */
function artifacts(dir: string, contents: unknown[]) {
	contents.forEach((content, index) => {
		const folder = join(dir, `ecosystem-result-${index}`);
		mkdirSync(folder, { recursive: true });
		writeFileSync(
			join(folder, "result.json"),
			typeof content === "string" ? content : JSON.stringify(content),
		);
	});
}

const temp = () => mkdtempSync(join(tmpdir(), "afora-report-test-"));

interface FakeGitHub {
	/** The results of each run, by its id; 1 is the current one. */
	readonly runs: Record<number, unknown[]>;
	readonly issues?: { number: number; title: string; login: string }[];
	/** Who made an earlier run; this repository's schedule when not said. */
	readonly made?: Record<number, { event?: string; repository?: string }>;
}

function github({ runs, issues = [], made = {} }: FakeGitHub) {
	const calls: string[][] = [];
	const bodies: string[] = [];
	const gh = (args: string[]) => {
		calls.push(args);
		const option = (name: string) => args[args.indexOf(name) + 1] as string;
		if (args.includes("--body-file"))
			bodies.push(readFileSync(option("--body-file"), "utf8"));
		const command = `${args[0]} ${args[1]}`;
		if (command === "run download") {
			const found = runs[Number(args[2])];
			if (!found?.length) throw new Error("no valid artifacts found");
			artifacts(option("--dir"), found);
			return "";
		}
		if (command === "run list")
			return option("--commit") === sha("b") ? '[{"number":124}]' : "[]";
		if (args[0] === "api" && args[1]?.includes("/actions/workflows/")) {
			// as GitHub does: the runs of one event, when one is asked for
			const event = /[?&]event=(\w+)/.exec(args[1])?.[1];
			return JSON.stringify({
				workflow_runs: Object.keys(runs)
					.map(Number)
					.sort((a, b) => b - a)
					.filter((id) => !event || (made[id]?.event ?? "schedule") === event)
					.map((id) => ({
						id,
						head_repository: {
							full_name: made[id]?.repository ?? "owner/core",
						},
					})),
			});
		}
		if (args[0] === "api")
			return JSON.stringify(
				issues.map(({ login, ...issue }) => ({ ...issue, user: { login } })),
			);
		if (command === "issue create") issues.push(bot(7));
		return "";
	};
	const written = () =>
		calls.filter(
			([first, second]) => first === "issue" && second !== undefined,
		);
	return { gh, calls, bodies, written };
}

const bot = (number: number) => ({
	number,
	title: TITLE,
	login: "github-actions[bot]",
});

const reportOf = (
	gh: ReturnType<typeof github>["gh"],
	names = ["some-package"],
) =>
	report({
		gh,
		names,
		repository: "owner/core",
		server: "https://github.com",
		runId: 1,
	});

describe("the report", () => {
	test("a hostile result (unknown name, newline, mention, extra key) is dropped (#345)", () => {
		const dir = temp();
		artifacts(dir, [
			result(),
			result({ name: "not-listed" }),
			result({ name: "some-package\n@someone" }),
			result({ control: "27.1.0 @someone" }),
			result({ core: "27.1.0\n## @team/all" }),
			result({ sha: "@someone" }),
			result({ outcome: "@someone" }),
			result({ note: "@someone" }),
			result({ core: ["27.1.0"] }),
			{ name: "some-package" },
			[result()],
			"null",
			"not json @someone",
			JSON.stringify(result()) + " ".repeat(5000),
			// the same entry twice
			result({ outcome: "pass" }),
		]);
		mkdirSync(join(dir, "linked"));
		symlinkSync(
			join(dir, "ecosystem-result-0/result.json"),
			join(dir, "linked/result.json"),
		);
		const read = readResults(dir, ["some-package"]);
		expect(read.results).toEqual([result()]);
		expect(read.dropped).toBe(15);

		const hub = github({ runs: { 1: [result(), result({ note: "@x" })] } });
		reportOf(hub.gh);
		expect(hub.bodies).toHaveLength(1);
		expect(hub.bodies[0]).not.toContain("@x");
		expect(hub.bodies[0]).toContain("1 result file");

		// a scoped name is in code wherever it is written, so it mentions nobody
		const scoped = github({ runs: { 1: [result({ name: "@scope/a" })] } });
		reportOf(scoped.gh, ["@scope/a", "@scope/b"]);
		const body = scoped.bodies[0] as string;
		expect(body).toContain("`@scope/a`");
		expect(body).toContain("`@scope/b`");
		expect(body.replace(/`[^`\n]*`/g, "")).not.toContain("@");

		expect(namesOf('["a","@scope/b"]')).toEqual(["a", "@scope/b"]);
		for (const names of ['["a b"]', '["@x"]', "[1]", "{}"])
			expect(() => namesOf(names)).toThrow(/names/);
	});

	test("a regression opens one issue, then updates it, and ignores another author's (#345)", () => {
		const issues = [{ number: 3, title: TITLE, login: "someone" }];
		const hub = github({ runs: { 1: [result()] }, issues });
		reportOf(hub.gh);
		expect(hub.written().map((args) => args.slice(0, 2))).toEqual([
			["issue", "create"],
		]);
		expect(hub.written()[0]).toContain(TITLE);

		reportOf(hub.gh);
		expect(hub.written().map((args) => args.slice(0, 3))[1]).toEqual([
			"issue",
			"edit",
			"7",
		]);
		expect(hub.written()).toHaveLength(2);

		for (const outcome of ["pass", "control-failed"]) {
			const green = github({ runs: { 1: [result({ outcome })] } });
			expect(reportOf(green.gh)).toContain("No regression");
			expect(green.written()).toEqual([]);
		}
		// nothing listed, nothing asked
		const empty = github({ runs: {} });
		reportOf(empty.gh, []);
		expect(empty.calls).toEqual([]);
	});

	test("the hint gives the commits and alpha numbers since the last pass (#345)", () => {
		const hub = github({
			runs: {
				1: [result()],
				// the run before also failed, and the one before that had passed
				9: [result({ sha: sha("c") })],
				8: [result({ sha: sha("a"), outcome: "pass" })],
			},
		});
		reportOf(hub.gh, ["some-package", "silent"]);
		const body = hub.bodies[0] as string;
		expect(body).toContain(
			`https://github.com/owner/core/compare/${sha("a")}...${sha("b")}`,
		);
		expect(body).toContain(`${sha("b")} (release run #124)`);
		expect(body).toContain(`Last passing: ${sha("a")}\n`);
		expect(body).toContain("No result");
		expect(body).toContain("`silent`");
		expect(body).toContain("https://github.com/owner/core/actions/runs/1");
		const listed = hub.calls.find((args) =>
			args[1]?.includes("/actions/workflows/ecosystem-scheduled.yml/runs"),
		);
		expect(listed?.[1]).toContain("branch=main");

		const first = github({
			runs: {
				1: [result()],
				9: [result({ outcome: "control-failed" })],
				8: [],
			},
		});
		reportOf(first.gh);
		expect(first.bodies[0]).toContain("No passing run on record");
		expect(first.bodies[0]).not.toContain("/compare/");
	});
});

describe("what the report trusts", () => {
	test("an earlier run counts only when it is a schedule or a dispatch of this repository (#345)", () => {
		const forged = result({ sha: sha("f"), outcome: "pass" });
		const hub = github({
			runs: {
				1: [result()],
				9: [forged],
				8: [forged],
				7: [result({ sha: sha("a"), outcome: "pass" })],
				6: [result({ sha: sha("e"), outcome: "pass" })],
			},
			// a fork's branch can be called main, and its run is listed here;
			// run 9 differs by its event alone, run 8 by its repository alone
			made: {
				9: { event: "pull_request" },
				8: { repository: "someone/core" },
				7: { event: "workflow_dispatch" },
			},
		});
		reportOf(hub.gh);
		expect(hub.bodies[0]).toContain(`Last passing: ${sha("a")}`);
		expect(hub.bodies[0]).not.toContain(sha("f"));
		const downloaded = hub.calls
			.filter((args) => args[1] === "download")
			.map((args) => args[2]);
		// the newest first, across both events
		expect(downloaded).toEqual(["1", "7"]);
		const queries = hub.calls
			.map((args) => args[1] ?? "")
			.filter((path) => path.includes("/actions/workflows/"));
		expect(queries.map((path) => /event=(\w+)/.exec(path)?.[1])).toEqual([
			"schedule",
			"workflow_dispatch",
		]);
	});

	test("a run that left no result at all reads as no result, not as a crash (#345)", () => {
		const hub = github({ runs: {} });
		const text = reportOf(hub.gh);
		expect(text).toContain("No result");
		expect(text).toContain("`some-package`");
		expect(hub.written()).toEqual([]);

		const none = () => {
			throw new Error(
				"gh run download failed: no artifact matches any of the names or patterns provided",
			);
		};
		expect(reportOf(none)).toContain("No result");
		const down = () => {
			throw new Error("gh run download failed: HTTP 502");
		};
		expect(() => reportOf(down)).toThrow(/502/);
	});

	test("a package that cannot be tested here is said, and opens no issue (#345)", () => {
		const hub = github({ runs: { 1: [result({ outcome: "untestable" })] } });
		const text = reportOf(hub.gh);
		expect(text).toContain("Cannot be tested here");
		expect(text).toContain("`some-package`");
		expect(text).not.toContain("No result");
		expect(hub.written()).toEqual([]);
	});
});

/** Why the scheduled workflow gives or runs too much; empty when it does not. */
function overreaching(file: Workflow): string[] {
	const found: string[] = [];
	const same = (a: unknown, b: unknown) =>
		JSON.stringify(a) === JSON.stringify(b);
	if (!same(file.permissions, { contents: "read" }))
		found.push("permissions of the workflow");
	const jobs = Object.values<Workflow>(file.jobs);
	if (
		file["cache-mode"] !== "none" ||
		jobs.some((job) => job["cache-mode"] !== undefined)
	)
		found.push("cache");
	if (!same(Object.keys(file.on), ["schedule", "workflow_dispatch"]))
		found.push("events");
	if (/secrets\b|id-token|pull_request/i.test(JSON.stringify(file)))
		found.push("text");
	if (
		!same(file.jobs.run, {
			permissions: { contents: "read" },
			uses: "$/.github/workflows/ecosystem.yml",
			with: { ref: "dev" },
		})
	)
		found.push("the job that runs the packages");
	if (!same(Object.keys(file.jobs), ["run", "report"])) found.push("jobs");
	const { report: job } = file.jobs;
	if (
		!same(job.permissions, {
			contents: "read",
			actions: "read",
			issues: "write",
		})
	)
		found.push("permissions of report");
	const [checkout, bun, script, ...more] = job.steps;
	if (more.length > 0) found.push("another step");
	if (
		!/^actions\/checkout@[0-9a-f]{40}$/.test(checkout?.uses ?? "") ||
		!same(checkout.with, { "persist-credentials": false })
	)
		found.push("checkout of something else");
	if (!/^oven-sh\/setup-bun@[0-9a-f]{40}$/.test(bun?.uses ?? ""))
		found.push("setup of something else");
	if (script?.run !== "bun scripts/ecosystem-report.ts")
		found.push("another command");
	return found;
}

describe("the scheduled workflow", () => {
	test("only the report job writes, only issues, and runs no third-party code (#345)", () => {
		const file = workflow("ecosystem-scheduled.yml");
		expect(overreaching(file)).toEqual([]);
		// the script has nothing to install: built-ins and files of this folder
		for (const name of [
			"ecosystem-report.ts",
			"ecosystem-list.ts",
			"release-channel.ts",
		]) {
			const source = readFileSync(join(import.meta.dir, name), "utf8");
			for (const [, from] of source.matchAll(
				/^(?:import|\} from)[^"]*"([^"]+)"/gm,
			))
				expect(from).toMatch(/^(node:|\.\/)/);
		}

		const broken: ((copy: Workflow) => void)[] = [
			(copy) => {
				copy["cache-mode"] = "write";
			},
			(copy) => {
				copy.jobs.run["cache-mode"] = "write";
			},
			(copy) => {
				copy.permissions.issues = "write";
			},
			(copy) => {
				copy.jobs.run.permissions.issues = "write";
			},
			(copy) => {
				copy.jobs.run.secrets = "inherit";
			},
			(copy) => {
				copy.jobs.report.permissions.contents = "write";
			},
			(copy) => {
				copy.on.pull_request_target = null;
			},
			(copy) => {
				copy.jobs.report.steps.push({ run: "bun install" });
			},
			(copy) => {
				copy.jobs.report.steps[0].with.repository = "owner/other";
			},
			(copy) => {
				copy.jobs.report.steps[0].with.ref = "dev";
			},
			(copy) => {
				copy.jobs.report.steps[1].uses = "someone/action@v1";
			},
			(copy) => {
				copy.jobs.report.steps[2].run = "bun test";
			},
		];
		for (const change of broken) {
			const copy = structuredClone(file);
			change(copy);
			expect(overreaching(copy)).not.toEqual([]);
		}
	});
});

describe("examples/agent-built", () => {
	// The reason docs/limits.md gives for leaving it out. Once it installs the
	// packages, it can be listed, and the reason has to go.
	test("is not listed while it declares no package of this repository (#345)", () => {
		const { dependencies, devDependencies } = JSON.parse(
			readFileSync(join(root, "examples/agent-built/package.json"), "utf8"),
		);
		const own = Object.keys({ ...dependencies, ...devDependencies }).filter(
			(name) => name.startsWith("@afora/"),
		);
		expect(own).toEqual([]);
		expect(
			readEcosystem(join(root, "ecosystem.json")).map(({ name }) => name),
		).not.toContain("afora-agent-built");
	});
});
