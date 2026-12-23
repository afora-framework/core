import { randomBytes } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { dirname, join, posix } from "node:path";
import { generate, InvalidSpecError, type Spec } from "@afora/codegen";
import { bunCommand, childPath, NO_INSTALL, ToolError } from "./extract";
import type { ProbeReport } from "./probe-checks";
import { run } from "./process";
import { isObject } from "./receipt";
import {
	codegenOptionsOf,
	type Project,
	readSpec,
	targetSpec,
	validateInProject,
} from "./spec-file";

const START = "\n<<<AFORA_PROBE>>>\n";
const END = "\n<<<END_AFORA_PROBE>>>\n";
const DIR = "domain";
const TIMEOUT_MS = 60_000;

/** The packages the generated code may import: afora itself and its sinks that answer a `Request`. */
const PACKAGES = /^(?:@afora\/(?:core|hono|elysia)|typebox)(?:\/|$)/;
/** The variables the subprocess keeps, to find Bun and a directory to write to. */
const KEPT = ["PATH", "HOME", "TMPDIR", "TMP", "TEMP", "SystemRoot"];

/** `spec` with every repository in memory and nothing written to a log. */
function inMemory(spec: Spec): Spec {
	const {
		log: _log,
		trace: _trace,
		...rest
	} = spec as Spec & {
		log?: unknown;
		trace?: unknown;
	};
	const providers = isObject(rest.providers) ? rest.providers : undefined;
	return {
		...rest,
		output: { dir: DIR },
		provider: "inMemory",
		...(providers
			? {
					providers: Object.fromEntries(
						Object.keys(providers).map((name) => [name, "inMemory"]),
					),
				}
			: {}),
	} as Spec;
}

/** The first thing the generated `files` import that is neither one of them nor a package of `PACKAGES`. */
function foreignImport(
	files: readonly { readonly path: string; readonly contents: string }[],
): string | undefined {
	const own = new Set(files.map(({ path }) => path.replace(/\.ts$/, "")));
	for (const { path, contents } of files) {
		for (const [, from = ""] of contents.matchAll(
			/\b(?:from|import)\b\s*\(?\s*"([^"]*)"/g,
		)) {
			const generated =
				from.startsWith("./") &&
				own.has(posix.join(posix.dirname(path), from).replace(/\.[jt]s$/, ""));
			if (!generated && !PACKAGES.test(from)) return from;
		}
	}
	return undefined;
}

/** The variables `{ "env": NAME }` names in `value`. */
function variablesIn(value: unknown): string[] {
	if (typeof value !== "object" || value === null) return [];
	return Object.entries(value).flatMap(([key, held]) =>
		key === "env" && typeof held === "string" ? [held] : variablesIn(held),
	);
}

/**
 * Generates the spec of the project into a directory of its own, on
 * repositories in memory, calls it in a Bun subprocess and gives what does
 * not hold. The directory is removed; the project is not changed. A spec
 * whose code imports anything of the project, or a package that is not of
 * `PACKAGES`, is refused: the server runs none of it.
 */
export async function probeProject(project: Project): Promise<ProbeReport> {
	const file = await targetSpec(project, undefined);
	const spec = await readSpec(project, file);
	if (!spec) throw new ToolError(`There is no ${file.path} to probe.`);
	const probed = inMemory(spec);
	const { issues, complete, extended } = await validateInProject(
		project,
		probed,
		file,
	);
	if (issues.length > 0) {
		throw new ToolError(
			`Only a valid spec is probed; afora_spec_validate gives its issues. The first: ${issues[0]?.message}`,
		);
	}
	let files: ReturnType<typeof generate>;
	try {
		files = generate(complete, extended, await codegenOptionsOf(project));
	} catch (error) {
		if (error instanceof InvalidSpecError) throw new ToolError(error.message);
		throw error;
	}
	const foreign = foreignImport(files);
	if (foreign !== undefined) {
		throw new ToolError(
			`The probe runs only code generated from the spec, and this one imports ${JSON.stringify(foreign)}. Test it in the project, with testApplicationOf of @afora/core/testing.`,
		);
	}
	const env: Record<string, string> = {};
	for (const name of variablesIn(complete)) {
		env[name] = randomBytes(32).toString("hex");
	}
	for (const name of KEPT) {
		const value = process.env[name];
		if (value !== undefined) env[name] = value;
	}
	// Inside the project, where its packages resolve.
	const dir = await mkdtemp(join(project.root, ".afora-probe-"));
	try {
		await writeFile(join(dir, ".gitignore"), "*\n");
		await mkdir(join(dir, DIR), { recursive: true });
		for (const { path, contents } of files) {
			await mkdir(dirname(join(dir, path)), { recursive: true });
			await writeFile(join(dir, path), contents);
		}
		const entry = join(dir, "entry.ts");
		await writeFile(
			entry,
			`export { App } from "./${DIR}/index";\nexport { testApplicationOf } from "@afora/core/testing";\n`,
		);
		// It runs its own copy: the next write need not wait for it.
		project.leaveTurn?.();
		const child = await run(
			bunCommand(),
			[NO_INSTALL, childPath("probe-child"), entry],
			{
				cwd: dir,
				timeoutMs: TIMEOUT_MS,
				env,
			},
		);
		return reportOf(child);
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
}

function reportOf(child: Awaited<ReturnType<typeof run>>): ProbeReport {
	if (child.missing) {
		throw new ToolError("Bun is needed to probe and was not found on PATH.");
	}
	if (child.timedOut) {
		throw new ToolError(`The probe took over ${TIMEOUT_MS / 1000} seconds.`);
	}
	const start = child.output.lastIndexOf(START);
	const end = child.output.indexOf(END, start);
	if (start === -1 || end === -1) {
		throw new ToolError(`The probe ended with code ${child.code}.`);
	}
	const result = JSON.parse(child.output.slice(start + START.length, end)) as
		| ProbeReport
		| { readonly error: string };
	if ("error" in result) {
		throw new ToolError(
			`The application could not be probed: ${result.error || "it did not start"}`,
		);
	}
	return result;
}
