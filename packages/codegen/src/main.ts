import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { loadCatalog } from "./catalog-module";
import { DEFAULT_CLIENT_DIR, generateClient } from "./client";
import {
	DIAGRAM_FORMATS,
	DIAGRAM_VIEWS,
	type DiagramFormat,
	type DiagramView,
	diagramOf,
} from "./diagram";
import { discoverCatalog, mergeCatalogs, replacedLine } from "./discover";
import { extractSpec } from "./extract";
import { generate, InvalidSpecError } from "./generate";
import { AGENTS, type Agent, APP_REFERENCE, applyPlan, initPlan } from "./init";
import { loadSpec, SpecLoadError } from "./load";
import {
	changeLine,
	lockOfApplication,
	schemaCheckOf,
	stubOf,
} from "./schema-lock";
import type {
	CodegenOptions,
	EventPolicyCatalogEntry,
	ProviderCatalogEntry,
	ServiceCatalogEntry,
	Spec,
	SpecIssue,
	StageCatalogEntry,
} from "./spec/types";
import { validateSpec } from "./validate";
import {
	generateValidators,
	type ValidatorsOptions,
	type ValidatorsResult,
} from "./validators";
import { generateApplicationValidators } from "./validators/application";
import { writeGenerated } from "./write";

/** The usage of `afora-codegen`; `afora` of `@afora/cli` runs the same commands. */
export const USAGE = `afora-codegen: generate @afora/core code from an afora.json
(the same commands are \`afora <command>\` with @afora/cli: afora check, afora generate...)

Usage:
  afora-codegen check [afora.json] [--providers module] [--stages module] [--policies module] [--services module] [--no-discover]
                                                    validate the spec
  afora-codegen generate [afora.json] [--out dir] [--check] [--providers module] [--stages module] [--policies module] [--services module] [--no-discover]
                                                    write the code (to output.dir, or --out); with
                                                    --check, write nothing and fail when it would
  afora-codegen extract <file.ts>#App [--output-dir dir] [--import key=./file.ts#name]...
                                                    print the afora.json of an application
  afora-codegen schema lock <file.ts>#App [--out afora.lock.json] [--force]
                                                    write the schema lock of the application
  afora-codegen schema check <file.ts>#App [--lock afora.lock.json]
                                                    fail when the lock is stale or a change
                                                    is not declared
  afora-codegen validators [afora.json | <file.ts>#App] [--out dir] [--allow-skipped] [--services module] [--no-discover]
                                                    write validators for a client, which parse
                                                    as the blueprints do without @afora/core
                                                    (to <output.dir>/validators, or --out)
  afora-codegen client --from <url | afora.json> [--out dir] [--max-bytes n] [--timeout ms] [--allow-skipped] [--providers module] [--stages module] [--policies module] [--services module] [--no-discover]
                                                    write a typed client (contractOf + clientOf) of
                                                    the use cases of a spec, or of the contracts a
                                                    server serves (to src/client, or --out)
  afora-codegen diagram [afora.json | <file.ts>#App] [--view entities|operations|events] [--format mermaid|plantuml] [--out file] [--providers module] [--stages module] [--policies module] [--services module] [--no-discover] [--import key=./file.ts#name]...
                                                    print a diagram of the application
  afora-codegen init --agent claude|agents|cursor [--app <file.ts>#App] [--dry-run] [--force]
                                                    set up an agent for the project: its MCP
                                                    entry, its instructions and a check script

The catalogs are first read from the "afora" field of the package.json of each package the
project (the current directory) lists in dependencies or devDependencies, and of its own; the
catalog flags add to them, and an entry given by flag replaces a discovered one of the same
name. --no-discover reads only the flags.
--providers is a module exporting \`providers\` (or a default export): an array of
{ name, module, export } entries for the providers "use" may name (inMemory is built in).
--stages is the same for the stages an output pipe may name: a module exporting \`stages\`
(or a default export), an array of { name, module, export, kind? } entries (select and openapi
are built in).
--policies is the same for the event policies a command may name: a module exporting \`policies\`
(or a default export), an array of { name, module, export } entries (publishEvents is built in).
--services is the same for the service builders "services.<name>.use" may name: a module exporting
\`services\` (or a default export), an array of { name, module, export, description?, options? }
entries, options being the JSON Schema of the builder's options (none is built in).
--import maps what cannot be described to the export it is imported from: a provider
created without providerOf ("provider", "repositories.<Name>.provider" or
"providers.<key>"), a use case
with a hand-written execute ("useCases.<Name>") or a run function of a steps use case
("useCases.<Name>.run.<name>"), a command handler ("commands.<Name>.events" or
"commands.<Name>.onEventError"), a publisher ("publishers.<key>"), a service ("services.<name>"), a stage written by hand
or a sink given hooks ("outputs.<Name>.pipe.<index>") or an upgrade step of an entity ("entities.<Name>.upgrade.<n>").
validators writes one module per property, blueprint, record and entity (the JSON of a
record or entity, as <Name>Json) and a runtime.ts they share; a declaration it cannot write
(an opaque property, a field holding a record) is reported and fails the command, unless
--allow-skipped. --providers, --stages, --policies and --services are read as for generate.
client fetches the URL as JSON only, at most --max-bytes (1000000 by default), and loads
or runs nothing from it; a standard use case or one without a route is reported and fails
the command, unless --allow-skipped.
schema lock refuses to replace a lock when a change needs a declaration the code lacks
(a fill, renamedFrom, previousNames or an upgrade step) unless --force; schema check prints
an upgrade stub for each missing step.
extract imports the file: use Bun, or Node >= 22.18 for TypeScript files.`;

/** The binary of `afora-codegen`, which `main` names by default. */
const DEFAULT_BIN = "afora-codegen";

/**
 * The command the user typed, which the usage and the hints name: `afora`
 * when `@afora/cli` runs `main`, `afora-codegen` otherwise. Set by `main`
 * for the length of one call.
 */
let bin = DEFAULT_BIN;

/** The usage, naming the command the user typed. */
const usage = () =>
	bin === DEFAULT_BIN ? USAGE : USAGE.split("afora-codegen").join(bin);

/** What a file of `generate`, `validators` or `client` came to. */
export type FileStatus =
	| "wrote"
	| "unchanged"
	| "removed"
	| "refused"
	/** `generate --check`: the file differs from what the spec gives. */
	| "stale";

/**
 * What `main` reports while it runs, in the order it happens. Each event is
 * printed by `printReporter` as the lines `linesOf` gives, which are the
 * output of `afora-codegen`; another reporter (the interface of `afora`)
 * can show the same facts its own way.
 */
export type CodegenEvent =
	/** A line of output as it is printed (`raw`: without a newline added). */
	| {
			readonly kind: "line";
			readonly stream: "out" | "err";
			readonly text: string;
			readonly raw?: boolean;
	  }
	/** The spec `check` or `generate` read, before it is validated. Prints nothing. */
	| {
			readonly kind: "loaded";
			readonly command: string;
			readonly file: string;
			readonly spec: unknown;
	  }
	/** The problems of a spec: nothing is written. */
	| { readonly kind: "issues"; readonly issues: readonly SpecIssue[] }
	/** `check` found the spec valid. */
	| { readonly kind: "valid"; readonly file: string }
	/** A generated file and what was done with it. */
	| {
			readonly kind: "file";
			readonly status: FileStatus;
			readonly path: string;
			readonly reason?: string;
	  };

/** Takes every event `main` reports. */
export type Reporter = (event: CodegenEvent) => void;

/** One line printed for an event. */
export interface PrintedLine {
	readonly stream: "out" | "err";
	readonly text: string;
	/** Written as it is, without a newline. */
	readonly raw?: boolean;
}

/** The lines `afora-codegen` prints for `event`, byte for byte. */
export function linesOf(event: CodegenEvent): readonly PrintedLine[] {
	switch (event.kind) {
		case "line":
			return [event];
		case "loaded":
			return [];
		case "issues":
			return [
				...event.issues.map((item) => ({
					stream: "err" as const,
					text: `${item.path.join(".") || "(root)"}: [${item.code}] ${item.message}`,
				})),
				{
					stream: "err",
					text: `${event.issues.length} problem${event.issues.length === 1 ? "" : "s"}.`,
				},
			];
		case "valid":
			return [{ stream: "out", text: `${event.file} is valid.` }];
		case "file":
			switch (event.status) {
				case "wrote":
				case "removed":
					return [{ stream: "out", text: `${event.status} ${event.path}` }];
				case "unchanged":
					return [];
				case "refused":
					return [
						{ stream: "err", text: `refused ${event.path}: ${event.reason}` },
					];
				case "stale":
					return [{ stream: "err", text: `stale ${event.path}` }];
			}
	}
}

/** The reporter of `afora-codegen`: prints the lines of each event to the process. */
export const printReporter: Reporter = (event) => {
	for (const line of linesOf(event)) {
		if (line.raw) process.stdout.write(line.text);
		else if (line.stream === "out") console.log(line.text);
		else console.error(line.text);
	}
};

/** The reporter of the current call of `main`. */
let reporter: Reporter = printReporter;

const say = (text: string) => reporter({ kind: "line", stream: "out", text });
const warn = (text: string) => reporter({ kind: "line", stream: "err", text });
const fileEvent = (status: FileStatus, path: string, reason?: string) =>
	reporter({
		kind: "file",
		status,
		path,
		...(reason === undefined ? {} : { reason }),
	});

/** Takes every `--import key=value` out of `args`. */
function importFlags(args: string[]): Record<string, string> {
	const imports: Record<string, string> = {};
	for (
		let value = flag(args, "--import");
		value !== undefined;
		value = flag(args, "--import")
	) {
		const at = value.indexOf("=");
		if (at <= 0)
			throw new Error(`--import expects key=./file.ts#name, got "${value}".`);
		imports[value.slice(0, at)] = value.slice(at + 1);
	}
	return imports;
}

function flag(args: string[], name: string): string | undefined {
	const index = args.indexOf(name);
	if (index === -1) return undefined;
	const [, value] = args.splice(index, 2);
	return value;
}

function report(issues: readonly SpecIssue[]): void {
	reporter({ kind: "issues", issues });
}

/** The application `target` (`file.ts#Name`) exports; prints why not and gives `undefined`. */
async function loadApplication(
	target: string | undefined,
	command: string,
): Promise<Parameters<typeof extractSpec>[0] | undefined> {
	if (!target?.includes("#")) {
		warn(`${command} needs <file.ts>#ExportName.\n`);
		warn(usage());
		return undefined;
	}
	const [path, name] = target.split("#") as [string, string];
	const module = (await import(pathToFileURL(resolve(path)).href)) as Record<
		string,
		unknown
	>;
	const app = module[name];
	if (
		typeof app !== "object" ||
		app === null ||
		typeof (app as { describe?: unknown }).describe !== "function"
	) {
		warn(`${path} does not export an application named ${name}.`);
		return undefined;
	}
	return app as Parameters<typeof extractSpec>[0];
}

/** `schema lock` and `schema check`; gives the exit code. */
async function schema(args: string[]): Promise<number> {
	const sub = args.shift();
	if (sub !== "lock" && sub !== "check") {
		warn(usage());
		return 2;
	}
	const file = resolve(
		flag(args, sub === "lock" ? "--out" : "--lock") ?? "afora.lock.json",
	);
	const force = args.includes("--force");
	const app = await loadApplication(
		args.find((arg) => arg !== "--force"),
		`schema ${sub}`,
	);
	if (!app) return 1;
	const current = lockOfApplication(app);
	const exists = existsSync(file);
	if (!exists && sub === "check") {
		warn(`${file} does not exist: write it with ${bin} schema lock.`);
		return 1;
	}
	const check = exists
		? schemaCheckOf(JSON.parse(readFileSync(file, "utf8")), current)
		: undefined;
	const blocking =
		check !== undefined &&
		(check.unsatisfied.length > 0 ||
			check.problems.length > 0 ||
			check.missingSteps.length > 0);
	const explain = () => {
		if (!check) return;
		for (const problem of check.problems) warn(problem);
		for (const missing of check.missingSteps) {
			if (missing.bump) {
				warn(
					`${missing.entity}: schemaVersion must go above ${missing.locked} for its upgrade step.`,
				);
			}
		}
		if (check.missingSteps.length > 0) {
			warn("\nAdd to the options of entityOf:\n");
			for (const missing of check.missingSteps) {
				warn(`${stubOf(missing)}\n`);
			}
		}
	};
	if (sub === "lock") {
		if (blocking && !force) {
			for (const change of check?.unsatisfied ?? []) {
				warn(changeLine(change));
			}
			explain();
			warn(`Not written: declare what the changes need, or pass --force.`);
			return 1;
		}
		writeFileSync(file, `${JSON.stringify(current, null, "\t")}\n`);
		say(`wrote ${file}`);
		return 0;
	}
	const changes = check?.changes ?? [];
	if (changes.length === 0 && !blocking) {
		say(`${file} is up to date.`);
		return 0;
	}
	for (const change of changes) warn(changeLine(change));
	explain();
	if (changes.length > 0) {
		warn(
			`${file} is stale: ${changes.length} change${changes.length === 1 ? "" : "s"}; update it with ${bin} schema lock.`,
		);
	}
	return 1;
}

/** `validators`: writes the validators of a spec or of an application; gives the exit code. */
async function validators(args: string[]): Promise<number> {
	const out = flag(args, "--out");
	const allowSkipped = args.includes("--allow-skipped");
	const catalogs = await catalogOptions(args);
	const options: ValidatorsOptions = {
		...catalogs.options,
		...(out ? { dir: out } : {}),
	};
	const target = args.find((arg) => arg !== "--allow-skipped");
	let result: ValidatorsResult;
	let root: string;
	if (target?.includes("#")) {
		const app = await loadApplication(target, "validators");
		if (!app) return 1;
		result = generateApplicationValidators(app, options);
		root = process.cwd();
	} else {
		const file = resolve(target ?? "afora.json");
		const { spec, extended } = await loadSpec(file);
		const issues = [
			...catalogs.issues,
			...validateSpec(spec, extended, options),
		];
		if (issues.length > 0) {
			report(issues);
			return 1;
		}
		result = generateValidators(spec, extended, options);
		root = dirname(file);
	}
	const written = await writeGenerated(root, result.files);
	if (written.refused.length > 0) {
		for (const item of written.refused) {
			fileEvent("refused", item.path, item.reason);
		}
		return 1;
	}
	for (const path of written.written) fileEvent("wrote", path);
	if (written.written.length === 0) say("Everything is up to date.");
	for (const item of result.issues) {
		warn(`skipped ${item.path.join(".")}: [${item.code}] ${item.message}`);
	}
	if (result.issues.length > 0) {
		warn(
			`${result.issues.length} declaration${result.issues.length === 1 ? " has" : "s have"} no validator.`,
		);
		return allowSkipped ? 0 : 1;
	}
	return 0;
}

/** The most bytes `client --from <url>` reads, unless `--max-bytes` says otherwise. */
const DEFAULT_MAX_BYTES = 1_000_000;
/** The most milliseconds `client --from <url>` waits for the whole answer, unless `--timeout` says otherwise. */
const DEFAULT_TIMEOUT = 30_000;

/** The text of the answer of `url`, at most `limit` bytes; why not, as `reason`. */
async function fetchText(
	url: string,
	limit: number,
	timeout: number,
): Promise<{ readonly text: string } | { readonly reason: string }> {
	// One deadline for the answer and its body; a redirect is followed only to http(s), as fetch does.
	const signal = AbortSignal.timeout(timeout);
	const failed = (error: unknown) => ({
		reason: signal.aborted
			? `${url} did not answer in ${timeout} ms (--timeout).`
			: `${url} could not be fetched: ${error instanceof Error ? error.message : String(error)}`,
	});
	let response: Response;
	try {
		response = await fetch(url, {
			headers: { accept: "application/json" },
			signal,
		});
	} catch (error) {
		return failed(error);
	}
	if (!response.ok) {
		await response.body?.cancel().catch(() => {});
		return { reason: `${url} answered ${response.status}.` };
	}
	const tooLarge = {
		reason: `${url} answered more than ${limit} bytes (--max-bytes).`,
	};
	const declared = Number(response.headers.get("content-length"));
	if (Number.isFinite(declared) && declared > limit) {
		await response.body?.cancel().catch(() => {});
		return tooLarge;
	}
	const chunks: Uint8Array[] = [];
	let size = 0;
	if (response.body) {
		const reader = response.body.getReader();
		try {
			for (;;) {
				const { done, value } = await reader.read();
				if (done) break;
				size += value.byteLength;
				if (size > limit) {
					await reader.cancel().catch(() => {});
					return tooLarge;
				}
				chunks.push(value);
			}
		} catch (error) {
			return failed(error);
		}
	}
	const bytes = new Uint8Array(size);
	let at = 0;
	for (const chunk of chunks) {
		bytes.set(chunk, at);
		at += chunk.byteLength;
	}
	return { text: new TextDecoder().decode(bytes) };
}

/**
 * `client --from`: writes the client of a spec file, or of the contracts a
 * server serves at a URL, which is only ever read as JSON; gives the exit code.
 */
async function client(args: string[]): Promise<number> {
	const from = flag(args, "--from");
	const out = flag(args, "--out") ?? DEFAULT_CLIENT_DIR;
	const maxBytes = flag(args, "--max-bytes");
	const timeoutFlag = flag(args, "--timeout");
	const allowSkipped = args.includes("--allow-skipped");
	const catalogs = await catalogOptions(args);
	const options = catalogs.options;
	const rest = args.filter((arg) => arg !== "--allow-skipped");
	const limit = maxBytes === undefined ? DEFAULT_MAX_BYTES : Number(maxBytes);
	const timeout =
		timeoutFlag === undefined ? DEFAULT_TIMEOUT : Number(timeoutFlag);
	if (
		from === undefined ||
		rest.length > 0 ||
		!Number.isInteger(limit) ||
		limit < 1 ||
		!Number.isInteger(timeout) ||
		timeout < 1
	) {
		warn(
			`client needs --from <url | afora.json>${rest.length > 0 ? `, not ${rest.join(" ")}` : ""}, and --max-bytes and --timeout whole numbers (bytes and milliseconds), 1 or more.\n\n${usage()}`,
		);
		return 2;
	}
	const remote = /^https?:\/\//i.test(from);
	if (!remote && /^[a-z][a-z0-9+.-]*:\/\//i.test(from)) {
		warn(
			`client --from reads an http(s) URL or a file, not ${from}.\n\n${usage()}`,
		);
		return 2;
	}
	let spec: unknown;
	let extended: Awaited<ReturnType<typeof loadSpec>>["extended"] = {};
	if (remote) {
		const answer = await fetchText(from, limit, timeout);
		if ("reason" in answer) {
			warn(`${answer.reason} Nothing was written.`);
			return 1;
		}
		try {
			spec = JSON.parse(answer.text);
		} catch {
			warn(`${from} did not answer JSON. Nothing was written.`);
			return 1;
		}
		// The contracts are data: a spec they extend would be read from elsewhere.
		if (
			typeof spec === "object" &&
			spec !== null &&
			Object.hasOwn(spec, "extends")
		) {
			report([
				{
					path: ["extends"],
					code: "invalid_extends",
					message:
						'A spec read from a URL cannot extend another one: "extends" names files or packages it would read.',
				},
			]);
			warn("Nothing was written.");
			return 1;
		}
	} else {
		const loaded = await loadSpec(resolve(from));
		spec = loaded.spec;
		extended = loaded.extended;
	}
	const issues = [...catalogs.issues, ...validateSpec(spec, extended, options)];
	if (issues.length > 0) {
		report(issues);
		warn("Nothing was written.");
		return 1;
	}
	const result = generateClient(spec as Spec, extended, {
		...options,
		dir: out,
	});
	const written = await writeGenerated(process.cwd(), result.files);
	if (written.refused.length > 0) {
		for (const item of written.refused) {
			fileEvent("refused", item.path, item.reason);
		}
		return 1;
	}
	for (const path of written.written) fileEvent("wrote", path);
	if (written.written.length === 0) say("Everything is up to date.");
	for (const item of result.issues) {
		warn(`skipped ${item.path.join(".")}: [${item.code}] ${item.message}`);
	}
	if (result.issues.length > 0) {
		warn(
			`${result.issues.length} declaration${result.issues.length === 1 ? " is" : "s are"} not in the client.`,
		);
		return allowSkipped ? 0 : 1;
	}
	return 0;
}

/** What `catalogOptions` gives: the catalogs, and the problems of the ones discovered. */
interface Catalogs {
	readonly options: CodegenOptions;
	readonly issues: readonly SpecIssue[];
}

/**
 * The catalogs of the command: those the packages of the project declare in
 * their `"afora"` field (`discoverCatalog` of the current directory), unless
 * `--no-discover`, with those `--providers`, `--stages`, `--policies` and
 * `--services` name added (taken out of `args`). An entry given by flag wins
 * over a discovered one of the same name, and a line says so.
 */
async function catalogOptions(args: string[]): Promise<Catalogs> {
	const noDiscover = args.indexOf("--no-discover");
	if (noDiscover !== -1) args.splice(noDiscover, 1);
	const providers = await loadCatalog<ProviderCatalogEntry>(
		flag(args, "--providers"),
		"providers",
	);
	const stages = await loadCatalog<StageCatalogEntry>(
		flag(args, "--stages"),
		"stages",
	);
	const policies = await loadCatalog<EventPolicyCatalogEntry>(
		flag(args, "--policies"),
		"policies",
	);
	const services = await loadCatalog<ServiceCatalogEntry>(
		flag(args, "--services"),
		"services",
	);
	const given: CodegenOptions = {
		...(providers ? { providers } : {}),
		...(stages ? { stages } : {}),
		...(policies ? { policies } : {}),
		...(services ? { services } : {}),
	};
	if (noDiscover !== -1) return { options: given, issues: [] };
	const discovered = await discoverCatalog(process.cwd());
	const { options, replaced } = mergeCatalogs(discovered, given);
	for (const entry of replaced) warn(replacedLine(entry));
	return { options, issues: discovered.issues };
}

/** `diagram`: a diagram of a spec, or of an application through `extract`; gives the exit code. */
async function diagram(args: string[]): Promise<number> {
	const view = (flag(args, "--view") ?? "entities") as DiagramView;
	const format = (flag(args, "--format") ?? "mermaid") as DiagramFormat;
	if (!DIAGRAM_VIEWS.includes(view)) {
		warn(
			`Unknown view "${view}": use ${DIAGRAM_VIEWS.join(", ")}.\n\n${usage()}`,
		);
		return 2;
	}
	if (!DIAGRAM_FORMATS.includes(format)) {
		warn(
			`Unknown format "${format}": use ${DIAGRAM_FORMATS.join(" or ")}.\n\n${usage()}`,
		);
		return 2;
	}
	const out = flag(args, "--out");
	const catalogs = await catalogOptions(args);
	const { services } = catalogs.options;
	const imports = importFlags(args);
	const target = args[0] ?? "afora.json";
	let text: string;
	if (target.includes("#")) {
		const app = await loadApplication(target, "diagram");
		if (!app) return 1;
		const spec = extractSpec(app, {
			...(Object.keys(imports).length > 0 ? { imports } : {}),
			...(services ? { services } : {}),
		});
		text = diagramOf(spec, { view, format });
	} else {
		const { spec, extended } = await loadSpec(resolve(target));
		const issues = [
			...catalogs.issues,
			...validateSpec(spec, extended, catalogs.options),
		];
		if (issues.length > 0) {
			report(issues);
			return 1;
		}
		text = diagramOf(spec, { view, format, extended });
	}
	if (out) {
		writeFileSync(resolve(out), text);
		say(`wrote ${resolve(out)}`);
	} else reporter({ kind: "line", stream: "out", text, raw: true });
	return 0;
}

/** `init --agent`: writes the files that set up an agent, inside the current directory; gives the exit code. */
async function init(args: string[]): Promise<number> {
	const agent = flag(args, "--agent") as Agent | undefined;
	const app = flag(args, "--app");
	const dryRun = args.includes("--dry-run");
	const force = args.includes("--force");
	const rest = args.filter((arg) => arg !== "--dry-run" && arg !== "--force");
	if (!agent || !AGENTS.includes(agent) || rest.length > 0) {
		warn(
			`init needs --agent ${AGENTS.join("|")}${rest.length > 0 ? `, not ${rest.join(" ")}` : ""}.\n\n${usage()}`,
		);
		return 2;
	}
	if (app !== undefined && !APP_REFERENCE.test(app)) {
		warn(
			`--app needs <file.ts>#ExportName, with letters, digits and _ . / @ - in the path.\n\n${usage()}`,
		);
		return 2;
	}
	const root = process.cwd();
	const plan = await initPlan(root, {
		agent,
		force,
		command: bin,
		...(app ? { app } : {}),
	});
	if (plan.refused.length > 0) {
		for (const item of plan.refused) {
			fileEvent("refused", item.path, item.reason);
		}
		warn("Nothing was written.");
		return 1;
	}
	for (const change of plan.changes) {
		if (dryRun) {
			say(
				change.action === "unchanged"
					? `unchanged ${change.path}`
					: `would ${change.action} ${change.path}:\n${change.contents}`,
			);
		} else {
			say(
				`${change.action === "unchanged" ? "unchanged" : change.action === "create" ? "created" : "updated"} ${change.path}`,
			);
		}
	}
	if (!dryRun) await applyPlan(root, plan);
	return 0;
}

/** How `main` is run. */
export interface MainOptions {
	/**
	 * The command the user typed (`afora` for `@afora/cli`), named by the
	 * usage, the hints and the `afora:check` script of `init`;
	 * `afora-codegen` by default.
	 */
	readonly bin?: string;
	/**
	 * Takes what the command reports instead of printing it (`printReporter`
	 * by default, the output of `afora-codegen`). `afora` passes its own to
	 * show `check` and `generate` in a terminal, or as one JSON document.
	 */
	readonly reporter?: Reporter;
}

/** The clients `init --agent` sets up, for a prompt that picks one. */
export { AGENTS } from "./init";

/** Runs the CLI; returns the exit code. */
export async function main(
	argv: string[],
	options: MainOptions = {},
): Promise<number> {
	bin = options.bin ?? DEFAULT_BIN;
	reporter = options.reporter ?? printReporter;
	const args = [...argv];
	const command = args.shift();
	try {
		if (command === "check" || command === "generate") {
			const out = flag(args, "--out");
			const checkOnly = command === "generate" && args.includes("--check");
			if (checkOnly) args.splice(args.indexOf("--check"), 1);
			const catalogs = await catalogOptions(args);
			const options = catalogs.options;
			const file = resolve(args[0] ?? "afora.json");
			const { spec, extended } = await loadSpec(file);
			reporter({ kind: "loaded", command, file, spec });
			const issues = [
				...catalogs.issues,
				...validateSpec(spec, extended, options),
			];
			if (issues.length > 0) {
				report(issues);
				return 1;
			}
			if (command === "check") {
				reporter({ kind: "valid", file });
				return 0;
			}
			const files = generate(
				out ? { ...spec, output: { dir: out } } : spec,
				extended,
				options,
			);
			const result = await writeGenerated(dirname(file), files, {
				dryRun: checkOnly,
			});
			if (result.refused.length > 0) {
				for (const item of result.refused) {
					fileEvent("refused", item.path, item.reason);
				}
				return 1;
			}
			if (checkOnly) {
				const stale = [...result.written, ...result.removed];
				const unchanged = new Set(result.unchanged);
				// In the order of the files, the unchanged ones among them (which print nothing).
				for (const { path } of files) {
					fileEvent(unchanged.has(path) ? "unchanged" : "stale", path);
				}
				for (const path of result.removed) fileEvent("stale", path);
				if (stale.length > 0) {
					warn(
						`${stale.length} generated file${stale.length === 1 ? " differs" : "s differ"} from what the spec gives; run ${bin} generate.`,
					);
					return 1;
				}
				say("The generated files are up to date.");
				return 0;
			}
			const unchanged = new Set(result.unchanged);
			// In the order of the files: the unchanged ones print nothing.
			for (const { path } of files) {
				fileEvent(unchanged.has(path) ? "unchanged" : "wrote", path);
			}
			for (const path of result.removed) fileEvent("removed", path);
			if (result.written.length === 0 && result.removed.length === 0) {
				say("Everything is up to date.");
			}
			return 0;
		}
		if (command === "schema") return await schema(args);
		if (command === "validators") return await validators(args);
		if (command === "diagram") return await diagram(args);
		if (command === "client") return await client(args);
		if (command === "init") return await init(args);
		if (command === "extract") {
			const outputDir = flag(args, "--output-dir");
			const imports = importFlags(args);
			const target = args[0];
			if (!target?.includes("#")) {
				warn("extract needs <file.ts>#ExportName.\n");
				warn(usage());
				return 2;
			}
			const [path, name] = target.split("#") as [string, string];
			const module = (await import(
				pathToFileURL(resolve(path)).href
			)) as Record<string, unknown>;
			const app = module[name];
			if (
				typeof app !== "object" ||
				app === null ||
				typeof (app as { describe?: unknown }).describe !== "function"
			) {
				warn(`${path} does not export an application named ${name}.`);
				return 1;
			}
			const spec = extractSpec(app as Parameters<typeof extractSpec>[0], {
				...(outputDir ? { outputDir } : {}),
				...(Object.keys(imports).length > 0 ? { imports } : {}),
			});
			say(JSON.stringify(spec, null, "\t"));
			return 0;
		}
		warn(usage());
		return command === undefined || command === "--help" || command === "-h"
			? 0
			: 2;
	} catch (error) {
		if (error instanceof InvalidSpecError) {
			report(error.issues);
		} else if (error instanceof SpecLoadError) {
			warn(error.message);
		} else {
			warn(error instanceof Error ? error.message : String(error));
		}
		return 1;
	}
}
