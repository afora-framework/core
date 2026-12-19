import { mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, posix, resolve } from "node:path";
import Compile from "typebox/compile";

export const ROOT = resolve(import.meta.dir, "../..");
export const DIR = import.meta.dir;

/** An afora.json, as far as the runner reads it. */
export interface Spec {
	readonly version: number;
	readonly output?: { readonly dir?: string };
	readonly [key: string]: unknown;
}

/**
 * What the runner uses of `@afora/codegen`, imported by path at run time: the
 * package has its own tsconfig, and the root one does not check its source.
 */
export interface Codegen {
	generate(spec: Spec): readonly { path: string; contents: string }[];
	catalog(): {
		properties: readonly { name: string; usable: boolean }[];
	};
}

export const codegen = (await import(
	join(ROOT, "packages/codegen/src/index.ts")
)) as Codegen;
const { generate } = codegen;

/** One expected issue: what a conformance case compares, never the message. */
export interface ExpectedIssue {
	readonly code: string;
	readonly path: readonly (string | number)[];
}

export type Expect =
	| { readonly value: unknown }
	| { readonly issues: readonly ExpectedIssue[] };

/** One case, as written in a case file (see `case.schema.json`). */
export interface Case {
	readonly id: string;
	readonly description?: string;
	readonly spec?: Spec;
	readonly specFile?: string;
	readonly operation: "parse";
	readonly target: string;
	readonly input?: unknown;
	readonly expect: Expect;
}

export interface CaseFile {
	readonly file: string;
	readonly format: 1;
	readonly group: string;
	readonly cases: readonly Case[];
}

/** The JSON Schema of a case file, compiled once. */
const schema = await Bun.file(join(DIR, "case.schema.json")).json();
const validator = Compile(schema);

/** The problems of `document` against `case.schema.json`, as `path message`. */
export function schemaErrors(document: unknown): string[] {
	if (validator.Check(document)) return [];
	return [...validator.Errors(document)].map(
		(error) => `${error.instancePath || "/"} ${error.message}`,
	);
}

/** Reads and validates every case file of `cases/`; a file that does not validate throws. */
export async function loadCaseFiles(
	directory = join(DIR, "cases"),
): Promise<CaseFile[]> {
	const names = (await readdir(directory))
		.filter((name) => name.endsWith(".json"))
		.sort();
	const files: CaseFile[] = [];
	for (const name of names) {
		const document = await Bun.file(join(directory, name)).json();
		const errors = schemaErrors(document);
		if (errors.length > 0) {
			throw new Error(`${name} is not a case file:\n${errors.join("\n")}`);
		}
		files.push({ ...document, file: name });
	}
	return files;
}

/** The spec of a case: inline, or read from the file it names (relative to `tests/conformance/`). */
export async function specOf(item: Case): Promise<Spec> {
	if (item.spec) return item.spec;
	if (!item.specFile) throw new Error(`${item.id} has no spec`);
	return Bun.file(join(DIR, item.specFile)).json();
}

// biome-ignore lint/suspicious/noExplicitAny: generated applications are loaded dynamically
type Any = any;

/** The applications generated from the specs of a run, in one scratch directory outside the repository. */
export class Applications {
	readonly #dir: Promise<string>;
	readonly #loaded = new Map<string, Promise<Any>>();
	#count = 0;

	constructor() {
		this.#dir = mkdtemp(join(tmpdir(), "afora-conformance-")).then(
			async (dir) => {
				await writeFile(
					join(dir, "tsconfig.json"),
					JSON.stringify({
						compilerOptions: {
							target: "ESNext",
							module: "Preserve",
							moduleResolution: "bundler",
							paths: {
								"@afora/core": [join(ROOT, "src/index.ts")],
								"@afora/core/adapters": [join(ROOT, "src/adapters.ts")],
								"@afora/core/client": [join(ROOT, "src/client.ts")],
							},
						},
					}),
				);
				return dir;
			},
		);
	}

	/** The module exports of the application generated from `spec`, generated once per distinct spec. */
	load(spec: Spec): Promise<Any> {
		const key = JSON.stringify(spec);
		let loaded = this.#loaded.get(key);
		if (!loaded) {
			const root = `app-${this.#count++}`;
			loaded = this.#generate(spec, root);
			this.#loaded.set(key, loaded);
		}
		return loaded;
	}

	async #generate(spec: Spec, root: string): Promise<Any> {
		const dir = await this.#dir;
		for (const file of generate(spec)) {
			const path = join(dir, root, file.path);
			await mkdir(dirname(path), { recursive: true });
			await writeFile(path, file.contents);
		}
		const out = spec.output?.dir ?? "src/domain";
		return import(join(dir, root, posix.join(out, "index.ts")));
	}

	async dispose(): Promise<void> {
		await rm(await this.#dir, { recursive: true, force: true });
	}
}

/** What a case gave, in the form of `expect`. */
export type Outcome = Expect;

/** The JSON of `value`: what would be sent over the wire (`undefined` keys are absent, a record is masked). */
const wire = (value: unknown): unknown =>
	value === undefined ? undefined : JSON.parse(JSON.stringify(value));

/** Runs the operation of `item` on the application `app`. */
export function execute(app: Any, item: Case): Outcome {
	const target = app[item.target];
	if (!target || typeof target.safeParse !== "function") {
		throw new Error(
			`${item.id}: "${item.target}" is not a blueprint or a record of the spec`,
		);
	}
	const result = target.safeParse(item.input);
	if (result.issues) {
		return {
			issues: result.issues.map((issue: Any) => ({
				code: issue.code,
				path: [...issue.path],
			})),
		};
	}
	return { value: wire(result.value) };
}

const MATCHERS: Record<string, (value: unknown) => boolean> = {
	any: (value) => value !== undefined,
	string: (value) => typeof value === "string" && value.length > 0,
	uuid: (value) =>
		typeof value === "string" &&
		/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
			value,
		),
	isoDateTime: (value) =>
		typeof value === "string" &&
		/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/.test(
			value,
		) &&
		!Number.isNaN(Date.parse(value)),
};

const isMatcher = (expected: unknown): expected is { $match: string } =>
	typeof expected === "object" &&
	expected !== null &&
	!Array.isArray(expected) &&
	Object.keys(expected).length === 1 &&
	"$match" in expected;

/** Where `actual` differs from `expected` (a value of a case, with `$match` matchers), or `undefined`. */
export function valueDifference(
	expected: unknown,
	actual: unknown,
	path = "$",
): string | undefined {
	if (isMatcher(expected)) {
		const matcher = MATCHERS[expected.$match];
		if (!matcher) return `${path}: unknown matcher "${expected.$match}"`;
		return matcher(actual)
			? undefined
			: `${path}: ${JSON.stringify(actual)} does not match "${expected.$match}"`;
	}
	if (Array.isArray(expected)) {
		if (!Array.isArray(actual))
			return `${path}: expected an array, got ${JSON.stringify(actual)}`;
		if (expected.length !== actual.length) {
			return `${path}: expected ${expected.length} items, got ${actual.length}`;
		}
		for (const [index, item] of expected.entries()) {
			const difference = valueDifference(
				item,
				actual[index],
				`${path}[${index}]`,
			);
			if (difference) return difference;
		}
		return undefined;
	}
	if (typeof expected === "object" && expected !== null) {
		if (
			typeof actual !== "object" ||
			actual === null ||
			Array.isArray(actual)
		) {
			return `${path}: expected an object, got ${JSON.stringify(actual)}`;
		}
		const keys = new Set([...Object.keys(expected), ...Object.keys(actual)]);
		for (const key of [...keys].sort()) {
			const here = `${path}.${key}`;
			if (!(key in actual))
				return `${here}: expected ${JSON.stringify((expected as Any)[key])}, but the key is absent`;
			if (!(key in expected))
				return `${here}: unexpected key with ${JSON.stringify((actual as Any)[key])}`;
			const difference = valueDifference(
				(expected as Any)[key],
				(actual as Any)[key],
				here,
			);
			if (difference) return difference;
		}
		return undefined;
	}
	return Object.is(expected, actual) || expected === actual
		? undefined
		: `${path}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`;
}

/** One issue as a comparable string: `code` and `path`. */
const issueKey = (issue: ExpectedIssue) =>
	JSON.stringify([issue.code, issue.path]);

/** Where `actual` differs from `expected`, or `undefined`. Issues are compared as a set of (`code`, `path`). */
export function outcomeDifference(
	expected: Expect,
	actual: Outcome,
): string | undefined {
	if ("value" in expected) {
		if (!("value" in actual)) {
			return `expected a value, got issues ${[...new Set(actual.issues.map(issueKey))].join(" ")}`;
		}
		return valueDifference(expected.value, actual.value);
	}
	if (!("issues" in actual)) {
		return `expected issues, got the value ${JSON.stringify(actual.value)}`;
	}
	const want = new Set(expected.issues.map(issueKey));
	const got = new Set(actual.issues.map(issueKey));
	const missing = [...want].filter((key) => !got.has(key));
	const extra = [...got].filter((key) => !want.has(key));
	if (missing.length === 0 && extra.length === 0) return undefined;
	return `issues differ; missing: ${missing.join(" ") || "none"}; unexpected: ${extra.join(" ") || "none"}`;
}

/** The codes an `Issue` can have, read from the `IssueCode` type of `@afora/core` (its source of truth). */
export async function issueCodesOfCore(): Promise<string[]> {
	const source = await Bun.file(
		join(ROOT, "src/core/parse/types/parse.interface.ts"),
	).text();
	const declaration = /export type IssueCode =([^;]*);/.exec(source)?.[1];
	if (!declaration)
		throw new Error("IssueCode not found in parse.interface.ts");
	const withoutComments = declaration
		.replace(/\/\*[\s\S]*?\*\//g, "")
		.replace(/\/\/.*$/gm, "");
	return [...withoutComments.matchAll(/"([a-z_]+)"/g)].map(
		(match) => match[1] as string,
	);
}

/** The codes of `codes` that no case of the groups other than `records` expects. */
export function uncoveredCodes(
	codes: readonly string[],
	files: readonly CaseFile[],
): string[] {
	const covered = new Set<string>();
	for (const file of files) {
		if (file.group === "records") continue;
		for (const item of file.cases) {
			if ("issues" in item.expect) {
				for (const issue of item.expect.issues) covered.add(issue.code);
			}
		}
	}
	return codes.filter((code) => !covered.has(code));
}
