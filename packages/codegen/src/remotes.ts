import { createHash } from "node:crypto";
import { basename, dirname, join } from "node:path";
import { specifierProblem } from "./boundary";
import { generateClient } from "./client";
import { isUrlReference, urlProblem } from "./remote-fetch";
import { isRooted } from "./rooted";
import { issue } from "./scope";
import { isObject } from "./spec/field";
import type { RemoteSpec, Spec, SpecIssue } from "./spec/types";
import { validateSpec } from "./validate";

/**
 * Deployed afora applications referenced from afora.json (`remotes`), as
 * data: the spec names where their contracts are read and where they are
 * called; `generate` reads the document (through `remote-fetch.ts`, the only
 * path to the network), validates it as a spec, pins it next to the spec and
 * writes a `remoteServiceOf` service from it. Nothing of a document is ever
 * loaded, compiled or run.
 */

type Json = Record<string, unknown>;
type Path = readonly (string | number)[];

/** A remote name: lower camel case, as a key of `services`. */
const REMOTE_NAME = /^[a-z][A-Za-z0-9]*$/;
/** The names the generated module of a remote binds besides the remote. */
const RESERVED_REMOTE_NAMES = new Set([
	"contracts",
	"env",
	"fetchTransport",
	"remoteServiceOf",
]);
/**
 * The reserved words of JavaScript and TypeScript, in any mode, and the
 * globals a module must not shadow: a remote is a \`const\` of its name.
 */
export const RESERVED_WORDS = new Set(
	(
		"break case catch class const continue debugger default delete do else enum export extends false finally for function if import in instanceof new null return super switch this throw true try typeof var void while with " +
		"yield let static implements interface package private protected public await async of " +
		"arguments eval undefined globalThis"
	).split(" "),
);
/** A header name: a token, in lower case. */
const HEADER_NAME = /^[a-z0-9!#$%&'*+.^_`|~-]+$/;
/** An environment variable name. */
const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;
/** Control characters and line breaks, which no header prefix holds. */
// biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are what is refused.
const CONTROL = /[\u0000-\u001f\u007f]/;
/** The headers a remote call never takes from the spec: the transport sets them. */
const FORBIDDEN_HEADERS = new Set([
	"host",
	"content-length",
	"content-type",
	"transfer-encoding",
	"connection",
]);

/** The keys of a remote document that hold or name code, at any depth outside the names of fields. */
const CODE_KEYS = new Set([
	"import",
	"run",
	"fn",
	"use",
	"handler",
	"steps",
	"implementation",
	"extends",
]);

/**
 * The keys of the spec whose value is a map of names the author chose (a
 * declaration, a field, the tag of a variant, a dependency, an exception
 * of `statuses`, a version of `upgrade`...): its keys are names, never keys
 * of the spec, so a variant tagged `run` is data.
 */
const NAME_MAPS = new Set([
	"properties",
	"blueprints",
	"records",
	"entities",
	"views",
	"environments",
	"repositories",
	"exceptions",
	"useCases",
	"commands",
	"outputs",
	"services",
	"providers",
	"publishers",
	"remotes",
	"fields",
	"of",
	"dependencies",
	"statuses",
	"indexes",
	"upgrade",
	"headers",
	"setCookie",
]);

/**
 * The keys of the spec whose value is data at every depth (a default, an
 * example, the options of a property or of a builder, a route, an access
 * rule): nothing under them is a key of the spec. A builder itself is
 * named by `use`, which is refused where it stands.
 */
const DATA_KEYS = new Set([
	"default",
	"examples",
	"example",
	"options",
	"with",
	"description",
	"route",
	"access",
	"enum",
	"list",
	"tags",
]);

/** The keys of the options of a standard use case that name code: its hooks, each \`{ "import": ... }\`. */
const USE_CASE_OPTION_CODE = ["before", "after"] as const;

/** The keys of a remote entry. */
const REMOTE_KEYS = new Set(["spec", "baseUrl", "headers", "description"]);

/** The version of the pin format. */
const REMOTE_PIN_VERSION = 1;

/** One remote in the pin: the reference it was read from, its hash and the document. */
export interface RemotePinEntry {
	readonly spec: string;
	/** `sha256` of `JSON.stringify(document)`, in hex. */
	readonly sha256: string;
	readonly document: Json;
}

/** The pin of the remotes of a spec (`afora.remotes.lock.json`). */
export interface RemotePin {
	readonly lockVersion: 1;
	readonly remotes: Readonly<Record<string, RemotePinEntry>>;
}

/** The pin file of the spec at `specFile`: `afora.json` gives `afora.remotes.lock.json`, beside it. */
export function remotePinPath(specFile: string): string {
	const name = basename(specFile);
	const base = name.endsWith(".json") ? name.slice(0, -5) : name;
	return join(dirname(specFile), `${base}.remotes.lock.json`);
}

/** The hash a pin holds for `document`: sha256 of its JSON, in hex. */
export const documentHash = (document: unknown): string =>
	createHash("sha256").update(JSON.stringify(document)).digest("hex");

/** The pin of `documents`, by remote name, each read from the `spec` of its remote. */
export function remotePinOf(
	remotes: Readonly<Record<string, RemoteSpec>>,
	documents: Readonly<Record<string, Json>>,
): RemotePin {
	const entries: Record<string, RemotePinEntry> = {};
	for (const name of Object.keys(remotes).sort()) {
		const document = documents[name] as Json;
		entries[name] = {
			spec: (remotes[name] as RemoteSpec).spec,
			sha256: documentHash(document),
			document,
		};
	}
	return { lockVersion: REMOTE_PIN_VERSION, remotes: entries };
}

/** The text of a pin, as written. */
export const remotePinText = (pin: RemotePin): string =>
	`${JSON.stringify(pin, null, "\t")}\n`;

/**
 * The documents a pin holds for the remotes of a spec, or why they cannot be
 * used: a pin that is missing, not JSON, of another reference, edited (its
 * hash differs) or holding a document a remote may not hold. Reads nothing
 * but `text`.
 */
export function remoteDocumentsOfPin(
	remotes: Readonly<Record<string, RemoteSpec>>,
	text: string | undefined,
	pinName: string,
	command: string,
): { readonly documents: Record<string, Json>; readonly issues: SpecIssue[] } {
	const issues: SpecIssue[] = [];
	const documents: Record<string, Json> = {};
	const names = Object.keys(remotes);
	if (names.length === 0) return { documents, issues };
	if (text === undefined) {
		issues.push(
			issue(
				["remotes"],
				"remote_unpinned",
				`${pinName} does not exist: run ${command} generate, which reads the remotes and pins them.`,
			),
		);
		return { documents, issues };
	}
	let pin: unknown;
	try {
		pin = JSON.parse(text);
	} catch {
		pin = undefined;
	}
	if (
		!isObject(pin) ||
		pin.lockVersion !== REMOTE_PIN_VERSION ||
		!isObject(pin.remotes)
	) {
		issues.push(
			issue(
				["remotes"],
				"remote_pin",
				`${pinName} is not a pin of remotes ({ "lockVersion": 1, "remotes": { ... } }): run ${command} generate.`,
			),
		);
		return { documents, issues };
	}
	const pinned = pin.remotes;
	for (const name of names) {
		const path = ["remotes", name];
		const entry = pinned[name];
		const remote = remotes[name] as RemoteSpec;
		if (!isObject(entry)) {
			issues.push(
				issue(
					path,
					"remote_unpinned",
					`"${name}" is not in ${pinName}: run ${command} generate.`,
				),
			);
			continue;
		}
		if (entry.spec !== remote.spec) {
			issues.push(
				issue(
					path,
					"remote_pin",
					`${pinName} holds "${name}" as read from ${String(entry.spec)}, not ${remote.spec}: run ${command} generate.`,
				),
			);
			continue;
		}
		if (
			!isObject(entry.document) ||
			entry.sha256 !== documentHash(entry.document)
		) {
			issues.push(
				issue(
					path,
					"remote_pin",
					`The document of "${name}" in ${pinName} does not match its sha256: it was changed by hand. Run ${command} generate to read it again.`,
				),
			);
			continue;
		}
		const problems = remoteDocumentIssues(entry.document, name);
		if (problems.length > 0) {
			issues.push(...problems);
			continue;
		}
		documents[name] = entry.document;
	}
	for (const name of Object.keys(pinned)) {
		if (!Object.hasOwn(remotes, name)) {
			issues.push(
				issue(
					["remotes", name],
					"remote_pin",
					`${pinName} pins "${name}", which the spec no longer names: run ${command} generate.`,
				),
			);
		}
	}
	return { documents, issues };
}

/**
 * Why a contracts document read for the remote `name` cannot be used:
 * `remote_code` for a key that holds or names code (`import`, `run`, `fn`,
 * `use`, `handler`, `steps`, `implementation`) or other files (`extends`)
 * at any depth (field names aside), then every issue of `validateSpec`,
 * without catalogs. The document is data: nothing of it is loaded.
 */
export function remoteDocumentIssues(
	document: unknown,
	name: string,
): SpecIssue[] {
	const base = ["remotes", name, "document"];
	if (!isObject(document)) {
		return [
			issue(
				base,
				"invalid_spec",
				`The document of "${name}" is not a JSON object.`,
			),
		];
	}
	const issues = remoteCodeIssues(document, base);
	if (issues.length > 0) return issues;
	return validateSpec(document).map((found) => ({
		...found,
		path: [...base, ...found.path],
	}));
}

/**
 * `remote_code` for each key of `document` (at `base`) that holds or names
 * code where the spec gives it that meaning: what `remoteDocumentIssues`
 * checks before validation, and `client --from <url>` before anything.
 */
export function remoteCodeIssues(
	document: unknown,
	base: readonly (string | number)[] = [],
): SpecIssue[] {
	const issues: SpecIssue[] = [];
	codeKeys(document, base, false, issues, 0);
	return issues;
}

/** The most nesting a document is walked to; deeper is refused. */
const MAX_DEPTH = 64;

/** Pushes `remote_code` for each key of `value` that holds or names code. */
function codeKeys(
	value: unknown,
	path: Path,
	names: boolean,
	issues: SpecIssue[],
	depth: number,
): void {
	if (depth > MAX_DEPTH) {
		issues.push(
			issue(
				path,
				"remote_code",
				"The document is nested too deep to be read as a spec.",
			),
		);
		return;
	}
	if (Array.isArray(value)) {
		value.forEach((item, index) => {
			codeKeys(item, [...path, index], false, issues, depth + 1);
		});
		return;
	}
	if (!isObject(value)) return;
	for (const [key, child] of Object.entries(value)) {
		// The keys of a map of names (`fields`, `of`...) are names, not keys of
		// the spec: only the values under them are constructs again.
		if (names) {
			codeKeys(child, [...path, key], false, issues, depth + 1);
			continue;
		}
		// The options of a standard use case are data, but for its hooks: code.
		if (
			key === "options" &&
			path[path.length - 2] === "useCases" &&
			isObject(child)
		) {
			for (const hook of USE_CASE_OPTION_CODE) {
				if (Object.hasOwn(child, hook)) {
					issues.push(
						issue(
							[...path, key, hook],
							"remote_code",
							`"${hook}" of the options of a standard use case names code ({ "import": ... }): a remote document is contracts, read as data, and never brings code into the project.`,
						),
					);
				}
			}
			continue;
		}
		// Data at every depth: an option, a default, a route.
		if (DATA_KEYS.has(key)) continue;
		if (CODE_KEYS.has(key)) {
			issues.push(
				issue(
					[...path, key],
					"remote_code",
					`"${key}" ${key === "extends" ? "names other specs to read" : "holds or names code"}: a remote document is contracts, read as data, and never brings code into the project.`,
				),
			);
			continue;
		}
		codeKeys(child, [...path, key], NAME_MAPS.has(key), issues, depth + 1);
	}
}

/** Why `reference` is not where a remote's document may be read: a URL as `urlProblem` says, or a JSON file of the project. */
function specReferenceProblem(reference: string): string | undefined {
	if (isUrlReference(reference)) return urlProblem(reference);
	if (isRooted(reference) || reference.split("/").includes("..")) {
		return `"${reference}" leaves the project: a document read from a file is a relative path inside it (no "..").`;
	}
	const problem = specifierProblem(reference);
	if (problem !== undefined) return `"${reference}" ${problem}.`;
	if (!reference.endsWith(".json")) {
		return `"${reference}" is not a .json file: a remote document is JSON.`;
	}
	return undefined;
}

/** `{ "env": "NAME" }` at `path`, or an issue. */
function checkEnvRef(
	value: unknown,
	path: Path,
	keys: readonly string[],
	issues: SpecIssue[],
): boolean {
	if (!isObject(value) || typeof value.env !== "string") return false;
	if (!ENV_NAME.test(value.env)) {
		issues.push(
			issue(
				[...path, "env"],
				"invalid_remote",
				`"${value.env}" is not an environment variable name.`,
			),
		);
	}
	for (const key of Object.keys(value)) {
		if (!keys.includes(key)) {
			issues.push(
				issue(
					[...path, key],
					"unknown_key",
					`"${key}" is not a key here: { ${keys.map((k) => `"${k}"`).join(", ")} }.`,
				),
			);
		}
	}
	return true;
}

/**
 * Checks the top-level `remotes` of a spec, without reading anything: a name
 * of its own (not a declaration, a service or `Logger`), a `spec` that is
 * an `https:` URL (or `http:` to the machine itself) or a JSON file inside
 * the project, a `baseUrl` held to the same rules or read from the
 * environment, and `headers` whose values are read from the environment,
 * never written in the spec.
 */
export function checkRemotes(
	value: unknown,
	declared: (name: string) => boolean,
	services: unknown,
	issues: SpecIssue[],
): void {
	if (value === undefined) return;
	if (!isObject(value)) {
		issues.push(
			issue(
				["remotes"],
				"invalid_remote",
				'"remotes" is an object of deployed afora applications by name: { "payments": { "spec": "https://payments.example.com/.afora/contracts", "baseUrl": "https://payments.example.com" } }.',
			),
		);
		return;
	}
	for (const [name, remote] of Object.entries(value)) {
		const path = ["remotes", name];
		if (!REMOTE_NAME.test(name)) {
			issues.push(
				issue(
					path,
					"invalid_name",
					`"${name}" is not a valid remote name: use lower camel case (payments).`,
				),
			);
		} else if (RESERVED_WORDS.has(name)) {
			issues.push(
				issue(
					path,
					"invalid_name",
					`"${name}" is a reserved word of JavaScript: a remote is a constant of its name, so give it another one.`,
				),
			);
		} else if (RESERVED_REMOTE_NAMES.has(name)) {
			issues.push(
				issue(
					path,
					"invalid_name",
					`"${name}" is a name the generated module of a remote uses: give the remote another name.`,
				),
			);
		} else if (declared(name)) {
			issues.push(
				issue(
					path,
					"duplicate_name",
					`"${name}" is also the name of a declaration; a remote needs a name of its own.`,
				),
			);
		} else if (isObject(services) && Object.hasOwn(services, name)) {
			issues.push(
				issue(
					path,
					"duplicate_name",
					`"${name}" is also a key of "services": a remote is a service of the application, under a name of its own.`,
				),
			);
		}
		if (!isObject(remote)) {
			issues.push(
				issue(
					path,
					"invalid_remote",
					'A remote is { "spec": "<https URL or ./file.json>", "baseUrl": "<https URL>" | { "env": "NAME" }, "headers"?: { "<name>": { "env": "NAME", "prefix"?: "Bearer " } } }.',
				),
			);
			continue;
		}
		for (const key of Object.keys(remote)) {
			if (!REMOTE_KEYS.has(key)) {
				issues.push(
					issue(
						[...path, key],
						key === "import" ? "remote_code" : "unknown_key",
						key === "import"
							? 'A remote is read as contracts, never imported as code: give "spec" and "baseUrl".'
							: `"${key}" is not a key of a remote: spec, baseUrl, headers, description.`,
					),
				);
			}
		}
		if (typeof remote.spec !== "string" || remote.spec === "") {
			issues.push(
				issue(
					[...path, "spec"],
					"invalid_remote",
					'"spec" is where the contracts are read: an https: URL, or a JSON file of the project ("./payments.contracts.json").',
				),
			);
		} else {
			const problem = specReferenceProblem(remote.spec);
			if (problem !== undefined)
				issues.push(issue([...path, "spec"], "invalid_remote_url", problem));
		}
		const { baseUrl } = remote;
		if (typeof baseUrl === "string") {
			const problem = isUrlReference(baseUrl)
				? urlProblem(baseUrl)
				: `"${baseUrl}" is not a URL.`;
			if (problem !== undefined)
				issues.push(issue([...path, "baseUrl"], "invalid_remote_url", problem));
		} else if (!checkEnvRef(baseUrl, [...path, "baseUrl"], ["env"], issues)) {
			issues.push(
				issue(
					[...path, "baseUrl"],
					"invalid_remote",
					'"baseUrl" is where the remote is called: an https: URL, or { "env": "NAME" } read when it is called.',
				),
			);
		}
		if (
			remote.description !== undefined &&
			typeof remote.description !== "string"
		) {
			issues.push(
				issue(
					[...path, "description"],
					"invalid_remote",
					'"description" is text.',
				),
			);
		}
		const { headers } = remote;
		if (headers === undefined) continue;
		if (!isObject(headers)) {
			issues.push(
				issue(
					[...path, "headers"],
					"invalid_remote",
					'"headers" is an object: { "authorization": { "env": "PAYMENTS_TOKEN", "prefix": "Bearer " } }.',
				),
			);
			continue;
		}
		for (const [header, given] of Object.entries(headers)) {
			const at = [...path, "headers", header];
			if (!HEADER_NAME.test(header) || FORBIDDEN_HEADERS.has(header)) {
				issues.push(
					issue(
						at,
						"invalid_remote",
						`"${header}" is not a header a remote call may set: a header name in lower case, other than ${[...FORBIDDEN_HEADERS].join(", ")}.`,
					),
				);
			}
			if (typeof given === "string") {
				issues.push(
					issue(
						at,
						"remote_credential",
						`The value of "${header}" is written in the spec: name the environment variable that holds it, { "env": "NAME" }, so it stays in the environment of the caller.`,
					),
				);
				continue;
			}
			if (!checkEnvRef(given, at, ["env", "prefix"], issues)) {
				issues.push(
					issue(
						at,
						"invalid_remote",
						'A header is { "env": "NAME", "prefix"?: "Bearer " }: its value is read from the environment at each call.',
					),
				);
				continue;
			}
			const { prefix } = given as { prefix?: unknown };
			if (
				prefix !== undefined &&
				(typeof prefix !== "string" || CONTROL.test(prefix))
			) {
				issues.push(
					issue(
						[...at, "prefix"],
						"invalid_remote",
						'"prefix" is text without control characters or line breaks.',
					),
				);
			}
		}
	}
}

/** The remotes a spec declares, by name (none when it has no `remotes`). */
export const remotesOf = (
	spec: unknown,
): Readonly<Record<string, RemoteSpec>> => {
	const remotes = isObject(spec) ? spec.remotes : undefined;
	return isObject(remotes) ? (remotes as Record<string, RemoteSpec>) : {};
};

/** The module of a remote, from the output directory: `./remotes/payments`. */
export const remoteModule = (name: string): string => `./remotes/${name}`;

/**
 * The use cases of the remotes that their services leave out, by document:
 * a standard use case, one without a route, a list response of values that
 * are not objects (as \`afora client\` reports them).
 */
export function remoteSkippedIssues(
	remotes: Readonly<Record<string, RemoteSpec>>,
	documents: Readonly<Record<string, Json>>,
): SpecIssue[] {
	return Object.entries(remotes).flatMap(([name, remote]) => {
		const document = documents[name];
		return document === undefined
			? []
			: [...remoteFiles(name, remote, document, "").issues];
	});
}

/** A string as a TypeScript literal. */
const lit = (text: string): string => JSON.stringify(text);

/**
 * The files of the remote `name` under the output directory `dir`, from its
 * pinned document: `remotes/<name>.contracts.ts`, the `contractOf` of each
 * use case it serves (as `afora-codegen client` writes them), and
 * `remotes/<name>.ts`, the `remoteServiceOf` service, with the address and
 * the headers of the spec read from the environment at each call. The
 * document is validated first (`remoteDocumentIssues`); a use case a client
 * cannot call is left out, in `issues`.
 */
export function remoteFiles(
	name: string,
	remote: RemoteSpec,
	document: Json,
	dir: string,
): {
	readonly files: { path: string; contents: string }[];
	readonly issues: readonly SpecIssue[];
} {
	const prefix = dir === "" || dir === "." ? "remotes" : `${dir}/remotes`;
	const client = generateClient(
		document as unknown as Spec,
		{},
		{ dir: prefix },
	);
	const contracts = client.files.find((file) =>
		file.path.endsWith("/contracts.ts"),
	);
	const banner = (contracts?.contents ?? "").split("\n", 1)[0] as string;
	const service = serviceModule(name, remote, banner);
	return {
		files: [
			{
				path: `${prefix}/${name}.contracts.ts`,
				contents: endingInOneNewline(contracts?.contents ?? ""),
			},
			{ path: `${prefix}/${name}.ts`, contents: service },
		],
		issues: client.issues.map((found) => ({
			...found,
			path: ["remotes", name, "document", ...found.path],
		})),
	};
}

/** `text` with exactly one line break at its end, trimmed in a loop (no backtracking pattern). */
function endingInOneNewline(text: string): string {
	let end = text.length;
	while (end > 0 && text.charCodeAt(end - 1) === 10) end--;
	return `${text.slice(0, end)}\n`;
}

/** `text` inside a template literal: a backslash, a backtick and `${` escaped. */
const inTemplate = (text: string): string =>
	text.replace(/[\\`$]/g, (char) => `\\${char}`);

/** A key of an object literal: as it is when an identifier, else quoted. */
const keyOf = (key: string): string =>
	/^[A-Za-z_$][A-Za-z0-9_$]*$/.test(key) ? key : lit(key);

/** Text for a block comment: `*\/` cannot close it. */
const commented = (text: string): string => text.split("*/").join("* /");

/** The module of the service of a remote: `remoteServiceOf` of its contracts, with the transport the spec describes. */
function serviceModule(
	name: string,
	remote: RemoteSpec,
	banner: string,
): string {
	const env = (variable: string) => `env(${lit(variable)})`;
	const lazy = typeof remote.baseUrl !== "string";
	const baseUrl =
		typeof remote.baseUrl === "string"
			? lit(remote.baseUrl)
			: env(remote.baseUrl.env);
	const headers = Object.entries(remote.headers ?? {});
	// The transport, from its first line, unindented.
	const transport = [
		"fetchTransport({",
		`\tbaseUrl: ${baseUrl},`,
		...(headers.length > 0
			? [
					"\theaders: () => ({",
					...headers.map(
						([header, value]) =>
							`\t\t${keyOf(header)}: ${value.prefix ? `\`${inTemplate(value.prefix)}\${${env(value.env)}}\`` : env(value.env)},`,
					),
					"\t}),",
				]
			: []),
		"})",
	];
	const indented = (depth: number) =>
		transport
			.map((line, index) => (index === 0 ? line : "\t".repeat(depth) + line))
			.join("\n");
	return [
		banner,
		'import { fetchTransport, remoteServiceOf } from "@afora/core";',
		`import { contracts } from "./${name}.contracts";`,
		"",
		...(lazy || headers.length > 0
			? [
					"/** A variable of the environment of the caller, read at each call: the spec names it and holds no value. */",
					"const env = (name: string): string => {",
					"\tconst value = (",
					"\t\tglobalThis as { process?: { env?: Record<string, string | undefined> } }",
					"\t).process?.env?.[name];",
					'\tif (value === undefined || value === "") {',
					"\t\tthrow new Error(",
					`\t\t\t\`The environment variable \${name} is not set: the remote ${name} needs it.\`,`,
					"\t\t);",
					"\t}",
					"\treturn value;",
					"};",
					"",
				]
			: []),
		"/**",
		` * The afora application ${name}${remote.description ? `: ${commented(remote.description)}` : ""}, as a service.`,
		` * Its contracts were read from ${commented(remote.spec)} and are pinned beside the spec.`,
		" */",
		`export const ${name} = remoteServiceOf(${lit(name)}, contracts, {`,
		lazy
			? `\ttransport: () =>\n\t\t${indented(2)},`
			: `\ttransport: ${indented(1)},`,
		"});",
		"",
	].join("\n");
}

/**
 * The lines that differ between `before` (on disk) and `after`, as one hunk: the common start and end left out. Linear, for a
 * readable message, not a patch.
 */
export function lineDiff(
	path: string,
	before: string | undefined,
	after: string,
	/** Where `after` comes from. */
	source = "from the pin",
): string {
	if (before === undefined)
		return `--- ${path} (missing)\n+++ ${path} (${source})\n`;
	const a = before.split("\n");
	const b = after.split("\n");
	let start = 0;
	while (start < a.length && start < b.length && a[start] === b[start]) start++;
	let endA = a.length;
	let endB = b.length;
	while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
		endA--;
		endB--;
	}
	const MAX = 40;
	const removed = a.slice(start, endA);
	const added = b.slice(start, endB);
	const shown = (lines: string[], sign: string) => [
		...lines.slice(0, MAX).map((line) => `${sign}${line}`),
		...(lines.length > MAX
			? [`${sign}... ${lines.length - MAX} more lines`]
			: []),
	];
	return [
		`--- ${path} (on disk)`,
		`+++ ${path} (${source})`,
		`@@ line ${start + 1} @@`,
		...shown(removed, "-"),
		...shown(added, "+"),
		"",
	].join("\n");
}
