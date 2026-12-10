import {
	existsSync,
	readFileSync,
	renameSync,
	rmSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { basename, dirname, relative, resolve } from "node:path";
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
	DEFAULT_MAX_BYTES,
	DEFAULT_TIMEOUT,
	fetchDocument,
	isUrlReference,
	urlProblem,
} from "./remote-fetch";
import {
	lineDiff,
	remoteCodeIssues,
	remoteDocumentIssues,
	remoteDocumentsOfPin,
	remoteFiles,
	remotePinOf,
	remotePinPath,
	remotePinText,
	remoteSkippedIssues,
	remotesOf,
} from "./remotes";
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
import { confinePath, writeGenerated } from "./write";

/** The usage of `afora-codegen`; `afora` of `@afora/cli` runs the same commands. */
export const USAGE = `afora-codegen: generate @afora/core code from an afora.json
(the same commands are \`afora <command>\` with @afora/cli: afora check, afora generate...)

Usage:
  afora-codegen check [afora.json] [--out dir] [--providers module] [--stages module] [--policies module] [--services module] [--no-discover]
                                                    validate the spec, and the pin of its remotes
                                                    against their files (no network)
  afora-codegen generate [afora.json] [--out dir] [--check] [--max-bytes n] [--timeout ms] [--providers module] [--stages module] [--policies module] [--services module] [--no-discover]
                                                    write the code (to output.dir, or --out) and
                                                    read and pin the contracts of the remotes; with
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
generate reads the contracts of each of "remotes" (an https: URL, or http: to the machine
itself, or a JSON file of the project) as JSON only, at most --max-bytes (1000000 by default)
within --timeout (30000 ms), following a redirect only to the same origin; it refuses a
document with code (remote_code) and writes nothing then, and pins each document with its
sha256 in <spec>.remotes.lock.json beside the spec. check and generate --check read the pin,
never the network.
client fetches the URL as JSON only, under the same rules, and loads or runs nothing from it; a standard use case or one without a route is reported and fails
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
	for (const item of issues) {
		console.error(
			`${item.path.join(".") || "(root)"}: [${item.code}] ${item.message}`,
		);
	}
	console.error(`${issues.length} problem${issues.length === 1 ? "" : "s"}.`);
}

/** The application `target` (`file.ts#Name`) exports; prints why not and gives `undefined`. */
async function loadApplication(
	target: string | undefined,
	command: string,
): Promise<Parameters<typeof extractSpec>[0] | undefined> {
	if (!target?.includes("#")) {
		console.error(`${command} needs <file.ts>#ExportName.\n`);
		console.error(usage());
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
		console.error(`${path} does not export an application named ${name}.`);
		return undefined;
	}
	return app as Parameters<typeof extractSpec>[0];
}

/** `schema lock` and `schema check`; gives the exit code. */
async function schema(args: string[]): Promise<number> {
	const sub = args.shift();
	if (sub !== "lock" && sub !== "check") {
		console.error(usage());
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
		console.error(`${file} does not exist: write it with ${bin} schema lock.`);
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
		for (const problem of check.problems) console.error(problem);
		for (const missing of check.missingSteps) {
			if (missing.bump) {
				console.error(
					`${missing.entity}: schemaVersion must go above ${missing.locked} for its upgrade step.`,
				);
			}
		}
		if (check.missingSteps.length > 0) {
			console.error("\nAdd to the options of entityOf:\n");
			for (const missing of check.missingSteps) {
				console.error(`${stubOf(missing)}\n`);
			}
		}
	};
	if (sub === "lock") {
		if (blocking && !force) {
			for (const change of check?.unsatisfied ?? []) {
				console.error(changeLine(change));
			}
			explain();
			console.error(
				`Not written: declare what the changes need, or pass --force.`,
			);
			return 1;
		}
		writeFileSync(file, `${JSON.stringify(current, null, "\t")}\n`);
		console.log(`wrote ${file}`);
		return 0;
	}
	const changes = check?.changes ?? [];
	if (changes.length === 0 && !blocking) {
		console.log(`${file} is up to date.`);
		return 0;
	}
	for (const change of changes) console.error(changeLine(change));
	explain();
	if (changes.length > 0) {
		console.error(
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
			console.error(`refused ${item.path}: ${item.reason}`);
		}
		return 1;
	}
	for (const path of written.written) console.log(`wrote ${path}`);
	if (written.written.length === 0) console.log("Everything is up to date.");
	for (const item of result.issues) {
		console.error(
			`skipped ${item.path.join(".")}: [${item.code}] ${item.message}`,
		);
	}
	if (result.issues.length > 0) {
		console.error(
			`${result.issues.length} declaration${result.issues.length === 1 ? " has" : "s have"} no validator.`,
		);
		return allowSkipped ? 0 : 1;
	}
	return 0;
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
		console.error(
			`client needs --from <url | afora.json>${rest.length > 0 ? `, not ${rest.join(" ")}` : ""}, and --max-bytes and --timeout whole numbers (bytes and milliseconds), 1 or more.\n\n${usage()}`,
		);
		return 2;
	}
	const remote = isUrlReference(from);
	if (remote && !/^https?:/i.test(from)) {
		console.error(
			`client --from reads an http(s) URL or a file, not ${from}.\n\n${usage()}`,
		);
		return 2;
	}
	// The rules of every read of the network: https, or http to the machine itself.
	const refused = remote ? urlProblem(from) : undefined;
	if (refused !== undefined) {
		console.error(`${refused} Nothing was written.`);
		return 1;
	}
	let spec: unknown;
	let extended: Awaited<ReturnType<typeof loadSpec>>["extended"] = {};
	if (remote) {
		const answer = await fetchDocument(from, { maxBytes: limit, timeout });
		if ("reason" in answer) {
			console.error(`${answer.reason} Nothing was written.`);
			return 1;
		}
		try {
			spec = JSON.parse(answer.text);
		} catch {
			console.error(`${from} did not answer JSON. Nothing was written.`);
			return 1;
		}
		// The contracts are data: a key that holds or names code is refused, as for a remote.
		const code = remoteCodeIssues(spec).filter(
			(found) => found.path.join(".") !== "extends",
		);
		if (code.length > 0) {
			report(code);
			console.error("Nothing was written.");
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
			console.error("Nothing was written.");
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
		console.error("Nothing was written.");
		return 1;
	}
	const result = generateClient(spec as Spec, extended, {
		...options,
		dir: out,
	});
	const written = await writeGenerated(process.cwd(), result.files);
	if (written.refused.length > 0) {
		for (const item of written.refused) {
			console.error(`refused ${item.path}: ${item.reason}`);
		}
		return 1;
	}
	for (const path of written.written) console.log(`wrote ${path}`);
	if (written.written.length === 0) console.log("Everything is up to date.");
	for (const item of result.issues) {
		console.error(
			`skipped ${item.path.join(".")}: [${item.code}] ${item.message}`,
		);
	}
	if (result.issues.length > 0) {
		console.error(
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
	for (const entry of replaced) console.error(replacedLine(entry));
	return { options, issues: discovered.issues };
}

/** `diagram`: a diagram of a spec, or of an application through `extract`; gives the exit code. */
async function diagram(args: string[]): Promise<number> {
	const view = (flag(args, "--view") ?? "entities") as DiagramView;
	const format = (flag(args, "--format") ?? "mermaid") as DiagramFormat;
	if (!DIAGRAM_VIEWS.includes(view)) {
		console.error(
			`Unknown view "${view}": use ${DIAGRAM_VIEWS.join(", ")}.\n\n${usage()}`,
		);
		return 2;
	}
	if (!DIAGRAM_FORMATS.includes(format)) {
		console.error(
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
		console.log(`wrote ${resolve(out)}`);
	} else process.stdout.write(text);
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
		console.error(
			`init needs --agent ${AGENTS.join("|")}${rest.length > 0 ? `, not ${rest.join(" ")}` : ""}.\n\n${usage()}`,
		);
		return 2;
	}
	if (app !== undefined && !APP_REFERENCE.test(app)) {
		console.error(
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
			console.error(`refused ${item.path}: ${item.reason}`);
		}
		console.error("Nothing was written.");
		return 1;
	}
	for (const change of plan.changes) {
		if (dryRun) {
			console.log(
				change.action === "unchanged"
					? `unchanged ${change.path}`
					: `would ${change.action} ${change.path}:\n${change.contents}`,
			);
		} else {
			console.log(
				`${change.action === "unchanged" ? "unchanged" : change.action === "create" ? "created" : "updated"} ${change.path}`,
			);
		}
	}
	if (!dryRun) await applyPlan(root, plan);
	return 0;
}

/** Whether `text` is a pin of remotes that `generate` wrote. */
function isRemotePinText(text: string | undefined): boolean {
	if (text === undefined) return false;
	try {
		const pin = JSON.parse(text);
		return (
			typeof pin === "object" &&
			pin !== null &&
			pin.lockVersion === 1 &&
			typeof pin.remotes === "object"
		);
	} catch {
		return false;
	}
}

/**
 * Where the pin of the spec at `file` is, held to the rules of every
 * generated file (\`confinePath\`): inside the directory of the spec, not a
 * symbolic link, not through one that leaves it. Its text when it exists.
 */
async function pinOf(file: string): Promise<
	| {
			readonly ok: true;
			readonly absolute: string;
			readonly text: string | undefined;
	  }
	| { readonly ok: false; readonly reason: string }
> {
	const confined = await confinePath(
		dirname(file),
		basename(remotePinPath(file)),
	);
	if (!confined.ok) return confined;
	if (!existsSync(confined.absolute)) {
		return { ok: true, absolute: confined.absolute, text: undefined };
	}
	if (!statSync(confined.absolute).isFile()) {
		return { ok: false, reason: "is not a regular file" };
	}
	return {
		ok: true,
		absolute: confined.absolute,
		text: readFileSync(confined.absolute, "utf8"),
	};
}

/** The limits of a read of the network, from `--max-bytes` and `--timeout`; `undefined` when one is not a whole number above 0. */
function limitsOf(
	maxBytes: string | undefined,
	timeout: string | undefined,
): { readonly maxBytes: number; readonly timeout: number } | undefined {
	const limit = maxBytes === undefined ? DEFAULT_MAX_BYTES : Number(maxBytes);
	const wait = timeout === undefined ? DEFAULT_TIMEOUT : Number(timeout);
	if (!Number.isInteger(limit) || limit < 1) return undefined;
	if (!Number.isInteger(wait) || wait < 1) return undefined;
	return { maxBytes: limit, timeout: wait };
}

/** The documents the pin of the spec at `file` holds for its remotes; prints why not and gives `undefined`. Reads no network. */
async function pinnedDocuments(
	file: string,
	spec: Spec,
): Promise<Record<string, Record<string, unknown>> | undefined> {
	const pinFile = remotePinPath(file);
	const pin = await pinOf(file);
	if (!pin.ok) {
		console.error(`refused ${relative(dirname(file), pinFile)}: ${pin.reason}`);
		return undefined;
	}
	const { documents, issues } = remoteDocumentsOfPin(
		remotesOf(spec),
		pin.text,
		pinFile,
		bin,
	);
	if (issues.length > 0) {
		report(issues);
		return undefined;
	}
	return documents;
}

/** Prints the use cases of the remotes their services leave out: a warning, as `client` reports them. */
function reportSkipped(
	spec: Spec,
	documents: Record<string, Record<string, unknown>>,
): void {
	const skipped = remoteSkippedIssues(remotesOf(spec), documents);
	for (const item of skipped) {
		console.error(
			`skipped ${item.path.join(".")}: [${item.code}] ${item.message}`,
		);
	}
	if (skipped.length > 0) {
		console.error(
			`${skipped.length} use case${skipped.length === 1 ? " of the remotes is" : "s of the remotes are"} not in their services: a client cannot call ${skipped.length === 1 ? "it" : "them"}.`,
		);
	}
}

/**
 * `check` for the remotes of a spec, without the network: the pin holds a
 * document for each, of the same reference and unchanged (its hash), and
 * the files generated from it are those on disk; prints a diff for each
 * that differs.
 */
async function remotesMatchPin(
	file: string,
	spec: Spec,
	out: string | undefined,
): Promise<boolean> {
	const documents = await pinnedDocuments(file, spec);
	if (documents === undefined) return false;
	reportSkipped(spec, documents);
	// Where generate wrote them: --out when given, as for generate.
	let dir = (out ?? spec.output?.dir ?? "src/domain").replace(/^\.\//, "");
	while (dir.endsWith("/")) dir = dir.slice(0, -1);
	const root = dirname(file);
	let differ = 0;
	for (const [name, remote] of Object.entries(remotesOf(spec))) {
		const { files } = remoteFiles(
			name,
			remote,
			documents[name] as Record<string, unknown>,
			dir,
		);
		for (const generated of files) {
			const confined = await confinePath(root, generated.path);
			const absolute = confined.ok ? confined.absolute : undefined;
			const current =
				absolute !== undefined && existsSync(absolute)
					? readFileSync(absolute, "utf8")
					: undefined;
			if (current === generated.contents) continue;
			differ++;
			console.error(lineDiff(generated.path, current, generated.contents));
		}
	}
	if (differ > 0) {
		console.error(
			`${differ} file${differ === 1 ? "" : "s"} of the remotes differ${differ === 1 ? "s" : ""} from the pin ${remotePinPath(file)}: run ${bin} generate, and review the diff.`,
		);
		return false;
	}
	return true;
}

/**
 * Reads the contracts document of each remote of the spec at `file`: from
 * its URL (through \`fetchDocument\`: https only, a size limit, a timeout,
 * no redirect to another origin) or from a JSON file inside the project,
 * then checks it as data (\`remoteDocumentIssues\`). Prints why one cannot
 * be used and gives \`undefined\`: then nothing is written.
 */
async function readRemotes(
	file: string,
	spec: Spec,
	limits: { readonly maxBytes: number; readonly timeout: number },
): Promise<Record<string, Record<string, unknown>> | undefined> {
	const documents: Record<string, Record<string, unknown>> = {};
	const root = dirname(file);
	let failed = false;
	for (const [name, remote] of Object.entries(remotesOf(spec))) {
		let text: string;
		if (isUrlReference(remote.spec)) {
			const answer = await fetchDocument(remote.spec, limits);
			if ("reason" in answer) {
				console.error(`remotes.${name}: ${answer.reason}`);
				failed = true;
				continue;
			}
			text = answer.text;
		} else {
			const confined = await confinePath(root, remote.spec);
			if (!confined.ok) {
				console.error(`remotes.${name}: ${remote.spec} is ${confined.reason}.`);
				failed = true;
				continue;
			}
			if (!existsSync(confined.absolute)) {
				console.error(`remotes.${name}: ${remote.spec} does not exist.`);
				failed = true;
				continue;
			}
			const stats = statSync(confined.absolute);
			if (!stats.isFile() || stats.size > limits.maxBytes) {
				console.error(
					`remotes.${name}: ${remote.spec} is ${stats.isFile() ? `more than ${limits.maxBytes} bytes (--max-bytes)` : "not a file"}.`,
				);
				failed = true;
				continue;
			}
			text = readFileSync(confined.absolute, "utf8");
		}
		let document: unknown;
		try {
			document = JSON.parse(text);
		} catch {
			console.error(`remotes.${name}: ${remote.spec} is not JSON.`);
			failed = true;
			continue;
		}
		const issues = remoteDocumentIssues(document, name);
		if (issues.length > 0) {
			report(issues);
			failed = true;
			continue;
		}
		documents[name] = document as Record<string, unknown>;
	}
	return failed ? undefined : documents;
}

/** How `main` is run. */
export interface MainOptions {
	/**
	 * The command the user typed (`afora` for `@afora/cli`), named by the
	 * usage, the hints and the `afora:check` script of `init`;
	 * `afora-codegen` by default.
	 */
	readonly bin?: string;
}

/** Runs the CLI; returns the exit code. */
export async function main(
	argv: string[],
	options: MainOptions = {},
): Promise<number> {
	bin = options.bin ?? DEFAULT_BIN;
	const args = [...argv];
	const command = args.shift();
	try {
		if (command === "check" || command === "generate") {
			const out = flag(args, "--out");
			const maxBytes = flag(args, "--max-bytes");
			const timeoutFlag = flag(args, "--timeout");
			const checkOnly = command === "generate" && args.includes("--check");
			if (checkOnly) args.splice(args.indexOf("--check"), 1);
			const limits = limitsOf(maxBytes, timeoutFlag);
			if (limits === undefined) {
				console.error(
					`--max-bytes and --timeout are whole numbers (bytes and milliseconds), 1 or more.\n\n${usage()}`,
				);
				return 2;
			}
			const catalogs = await catalogOptions(args);
			const options = catalogs.options;
			const file = resolve(args[0] ?? "afora.json");
			const { spec, extended } = await loadSpec(file);
			const issues = [
				...catalogs.issues,
				...validateSpec(spec, extended, options),
			];
			if (issues.length > 0) {
				report(issues);
				return 1;
			}
			const remotes = remotesOf(spec);
			const hasRemotes = Object.keys(remotes).length > 0;
			const pinFile = remotePinPath(file);
			// The pin as the other files are printed: from the directory of the spec.
			const pinName = relative(dirname(file), pinFile);
			if (command === "check") {
				if (hasRemotes && !(await remotesMatchPin(file, spec, out))) {
					return 1;
				}
				console.log(`${file} is valid.`);
				return 0;
			}
			// The pin is held to the rules of every generated file, before anything is read.
			const pin = await pinOf(file);
			if (!pin.ok) {
				if (hasRemotes || existsSync(pinFile)) {
					console.error(`refused ${pinName}: ${pin.reason}`);
					console.error("Nothing was written.");
					return 1;
				}
			}
			const stalePin = !hasRemotes && pin.ok && isRemotePinText(pin.text);
			// Only generate reads the network, and only for the remotes; --check reads the pin.
			let documents: Record<string, Record<string, unknown>> = {};
			if (hasRemotes) {
				const read = checkOnly
					? await pinnedDocuments(file, spec)
					: await readRemotes(file, spec, limits);
				if (read === undefined) {
					console.error("Nothing was written.");
					return 1;
				}
				documents = read;
				reportSkipped(spec, documents);
			}
			const files = generate(
				out ? { ...spec, output: { dir: out } } : spec,
				extended,
				hasRemotes ? { ...options, remotes: documents } : options,
			);
			const result = await writeGenerated(dirname(file), files, {
				dryRun: checkOnly,
			});
			if (result.refused.length > 0) {
				for (const item of result.refused) {
					console.error(`refused ${item.path}: ${item.reason}`);
				}
				return 1;
			}
			const pinText = hasRemotes
				? remotePinText(remotePinOf(remotes, documents))
				: undefined;
			if (checkOnly) {
				const stale = [...result.written, ...result.removed];
				// A pin the spec no longer needs is a file generate would remove.
				if (stalePin) stale.push(pinName);
				for (const path of stale) console.error(`stale ${path}`);
				if (stale.length > 0) {
					console.error(
						`${stale.length} generated file${stale.length === 1 ? " differs" : "s differ"} from what the spec gives; run ${bin} generate.`,
					);
					return 1;
				}
				console.log("The generated files are up to date.");
				return 0;
			}
			for (const path of result.written) console.log(`wrote ${path}`);
			for (const path of result.removed) console.log(`removed ${path}`);
			let pinWritten = false;
			const pinChange =
				stalePin || (pinText !== undefined && pin.ok && pin.text !== pinText);
			if (pinChange) {
				// Confined again right before the change: the fetches took time.
				const again = await pinOf(file);
				if (!again.ok) {
					console.error(`refused ${pinName}: ${again.reason}`);
					return 1;
				}
				if (pinText === undefined) {
					// The spec names no remote any more: its pin goes with its services.
					rmSync(again.absolute);
					console.log(`removed ${pinName}`);
				} else {
					// Written beside it, then renamed over it: a link put there meanwhile is replaced, never followed.
					const temporary = `${again.absolute}.${process.pid}.tmp`;
					writeFileSync(temporary, pinText, { flag: "wx" });
					renameSync(temporary, again.absolute);
					console.log(`wrote ${pinName}`);
				}
				pinWritten = true;
			}
			if (
				result.written.length === 0 &&
				result.removed.length === 0 &&
				!pinWritten
			) {
				console.log("Everything is up to date.");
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
				console.error("extract needs <file.ts>#ExportName.\n");
				console.error(usage());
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
				console.error(`${path} does not export an application named ${name}.`);
				return 1;
			}
			const spec = extractSpec(app as Parameters<typeof extractSpec>[0], {
				...(outputDir ? { outputDir } : {}),
				...(Object.keys(imports).length > 0 ? { imports } : {}),
			});
			console.log(JSON.stringify(spec, null, "\t"));
			return 0;
		}
		console.error(usage());
		return command === undefined || command === "--help" || command === "-h"
			? 0
			: 2;
	} catch (error) {
		if (error instanceof InvalidSpecError) {
			report(error.issues);
		} else if (error instanceof SpecLoadError) {
			console.error(error.message);
		} else {
			console.error(error instanceof Error ? error.message : String(error));
		}
		return 1;
	}
}
