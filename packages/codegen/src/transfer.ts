/**
 * The standard use cases of a file: `export`, `import`, the `exportRun` and
 * `importRun` a job runs, and `transferStatus`. The rules are those the core
 * holds at declaration, told before anything is generated.
 */
import { encryptedKeysOf } from "./encrypted";
import { useCaseOfJob } from "./jobs";
import type { Decl, Scope } from "./scope";
import { isObject } from "./spec/field";
import { sensitiveKeysOf } from "./use-case";

type Json = Record<string, unknown>;

const NAMES = ["export", "exportRun", "import", "importRun", "transferStatus"];

/** Whether `generic` is a use case of a file. */
export const isTransfer = (generic: unknown): boolean =>
	NAMES.includes(String(generic));

/** The option `key` of `generic` that names a service: its `storage`. */
export const isStorageOption = (generic: unknown, key: unknown): boolean =>
	key === "storage" && isTransfer(generic);

/** Whether a use case declaration may enqueue the job of its option `job`. */
export const enqueuesTransfer = (spec: Json): boolean =>
	(spec.generic === "export" || spec.generic === "import") &&
	isObject(spec.options) &&
	spec.options.job !== undefined;

/** The options that are a whole number above 0, with the largest each takes. */
const COUNTS: Readonly<Record<string, number>> = {
	inlineRows: Number.MAX_SAFE_INTEGER,
	maxRows: Number.MAX_SAFE_INTEGER,
	maxBytes: Number.MAX_SAFE_INTEGER,
	maxCellLength: Number.MAX_SAFE_INTEGER,
	maxIssues: Number.MAX_SAFE_INTEGER,
	expiresIn: 604_800,
};

/** Whether a column of the import `spec` holds a sensitive or encrypted key. */
export function transfersSecret(spec: Json, scope: Scope): boolean {
	const repository = scope.decls.get(String(spec.repository));
	const entity = scope.decls.get(String(repository?.spec.entity));
	const columns = isObject(spec.options) ? spec.options.columns : undefined;
	if (entity?.kind !== "entity" || !Array.isArray(columns)) return false;
	const secret = new Set([
		...sensitiveKeysOf(entity, scope),
		...encryptedKeysOf(entity.spec),
	]);
	return columns.some(
		(column) =>
			typeof column === "string" &&
			(secret.has(column) || secret.has(column.replace(/Id$/, ""))),
	);
}

/** Checks a standard use case of a file. */
export function checkTransfer(
	spec: Json,
	entity: Decl | undefined,
	scope: Scope,
	invalid: (key: string | undefined, message: string) => void,
): void {
	const { generic } = spec;
	if (!isTransfer(generic)) return;
	const options = isObject(spec.options) ? spec.options : {};
	const run = generic === "exportRun" || generic === "importRun";
	if (run && spec.route !== undefined) {
		invalid(
			undefined,
			`"${String(generic)}" is the run of a job, which nobody calls over HTTP: it has no route.`,
		);
	}

	const { storage, job } = options;
	const needsStorage = run || generic === "transferStatus" || job !== undefined;
	if (needsStorage || storage !== undefined) {
		if (typeof storage !== "string" || !scope.serviceNames.has(storage)) {
			invalid(
				"storage",
				`"storage" must name a service of "services" with put, get, delete and url, as "localStorage"${typeof storage === "string" ? ` ("${storage}" is not one)` : ""}.`,
			);
		}
	}
	const owned = isObject(options.owner) || isObject(options.requester);
	if ((generic === "transferStatus" || (job !== undefined && !run)) && !owned) {
		invalid(
			undefined,
			'A file belongs to who asked for it: give "owner", or "requester": { "context": "userId" }.',
		);
	}
	const { requester } = options;
	if (
		requester !== undefined &&
		!(
			isObject(requester) &&
			Object.keys(requester).join() === "context" &&
			typeof requester.context === "string"
		)
	) {
		invalid("requester", '"requester" must be { "context": "userId" }.');
	}

	for (const [key, most] of Object.entries(COUNTS)) {
		const value = options[key];
		if (value === undefined) continue;
		if (
			!Number.isInteger(value) ||
			(value as number) < 1 ||
			(value as number) > most
		) {
			invalid(key, `"${key}" must be a whole number from 1 to ${most}.`);
		}
	}
	const { format, delimiter, mode } = options;
	if (format !== undefined && format !== "csv" && format !== "jsonl") {
		invalid("format", '"format" must be "csv" or "jsonl".');
	}
	if (
		delimiter !== undefined &&
		(format === "jsonl" || ![",", ";", "\t", "|"].includes(String(delimiter)))
	) {
		invalid(
			"delimiter",
			'"delimiter" must be ",", ";", a tab or "|", of the format "csv".',
		);
	}
	if (mode !== undefined && mode !== "all" && mode !== "valid") {
		invalid("mode", '"mode" must be "all" or "valid".');
	}

	if (
		(generic === "import" || generic === "importRun") &&
		options.owner === undefined &&
		isOwnable(entity)
	) {
		invalid(
			"owner",
			`"${entity?.name}" has the formula "ownable": give "owner": { "context": "userId" }.`,
		);
	}
	if (generic === "export" || generic === "import" || generic === "importRun") {
		checkColumns(String(generic), options, entity, scope, invalid);
	}
	if (job !== undefined && (generic === "export" || generic === "import")) {
		checkRunJob(spec, `${generic}Run`, job, scope, invalid);
	}
}

/** Whether the entity lists the formula `ownable`. */
const isOwnable = (entity: Decl | undefined): boolean =>
	Array.isArray(entity?.spec.formulas) &&
	entity.spec.formulas.some(
		(entry) =>
			entry === "ownable" || (isObject(entry) && entry.use === "ownable"),
	);

/** Checks `columns`: keys of the entity or `<key>Id`, none sensitive or encrypted in an export or a job. */
function checkColumns(
	generic: string,
	options: Json,
	entity: Decl | undefined,
	scope: Scope,
	invalid: (key: string | undefined, message: string) => void,
): void {
	const { columns } = options;
	if (
		!Array.isArray(columns) ||
		columns.length === 0 ||
		!columns.every((column) => typeof column === "string") ||
		new Set(columns).size !== columns.length
	) {
		invalid("columns", '"columns" must be a list of keys, each once.');
		return;
	}
	if (entity?.kind !== "entity") return;
	const kept = generic !== "import" || options.job !== undefined;
	const sensitive = new Set([
		...sensitiveKeysOf(entity, scope),
		...encryptedKeysOf(entity.spec),
	]);
	for (const column of columns as string[]) {
		const key = column.endsWith("Id") ? column.slice(0, -2) : column;
		const held = [column, key].find((name) => sensitive.has(name));
		if (kept && held !== undefined) {
			invalid(
				"columns",
				`"${column}" is sensitive or encrypted, and no file holds it.`,
			);
		}
	}
}

/** Checks that `job` runs the `sender` of the same repository. */
function checkRunJob(
	spec: Json,
	sender: string,
	job: unknown,
	scope: Scope,
	invalid: (key: string | undefined, message: string) => void,
): void {
	const named = typeof job === "string" ? useCaseOfJob(job, scope) : undefined;
	const runs = named === undefined ? undefined : scope.decls.get(named)?.spec;
	if (runs === undefined || runs.generic !== sender) {
		invalid(
			"job",
			`"job" must name a job of "jobs" whose "run" is a use case { "generic": "${sender}" }.`,
		);
	} else if (runs.repository !== spec.repository) {
		invalid(
			"job",
			`The job "${String(job)}" is of "${String(runs.repository)}", and this use case of "${String(spec.repository)}".`,
		);
	}
}
