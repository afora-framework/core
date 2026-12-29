/**
 * The check of the packages listed in ecosystem.json: the list, the runner, the
 * workflows and the report. No network and no Docker: `bun run test:ecosystem`.
 */
import { describe, expect, test } from "bun:test";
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

/** A runner whose commands answer what `answer` says, and are recorded. */
function fake(
	answer: (call: Call, side: string) => number | "timeout" = () => 0,
) {
	const calls: Call[] = [];
	const events: string[] = [];
	let side = "";
	const deps: Deps = {
		exec: async (argv, options) => {
			const call = { argv, options };
			calls.push(call);
			events.push(`exec ${argv[0]} ${argv[1]}`);
			if (argv.includes("/runner/prepare.ts"))
				side = JSON.parse(argv.at(-1) as string).version ? "control" : "new";
			const code = answer(call, side);
			return code === "timeout"
				? { code: 137, timedOut: true }
				: { code, timedOut: false };
		},
		write: (text) => void events.push(text),
		latest: async () => "27.0.0",
	};
	return { deps, calls, events };
}

const isPrepare = ({ argv }: Call) => argv.includes("/runner/prepare.ts");
const isTest = ({ argv }: Call) => argv[1] === "run" && argv.includes("sh");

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
		for (const fails of [isTest, isPrepare])
			await expect(
				run(fake((call) => (fails(call) ? 125 : 0)).deps),
			).rejects.toThrow(RunnerError);
		await expect(
			run(
				fake(({ argv }) => (argv[1] === "image" || argv[1] === "pull" ? 1 : 0))
					.deps,
			),
		).rejects.toThrow(RunnerError);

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
			if (argv[1] !== "run") continue;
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
			else if (/^exec (git|docker run)/.test(event)) {
				expect(open).toBeDefined();
				guarded++;
			}
		}
		expect(open).toBeUndefined();
		// init, fetch, checkout, and two installs and two tests
		expect(guarded).toBe(7);
	});
});
