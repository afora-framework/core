/**
 * The check of the packages listed in ecosystem.json: the list, the runner, the
 * workflows and the report. No network and no Docker: `bun run test:ecosystem`.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
	type Deps,
	type ExecOptions,
	exitCodeOf,
	IMAGE,
	RunnerError,
	runEntry,
} from "./ecosystem.ts";
import { parseEcosystem, readEcosystem } from "./ecosystem-list.ts";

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
		expect(entries.map(({ name }) => name)).toEqual(["afora-blog"]);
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
