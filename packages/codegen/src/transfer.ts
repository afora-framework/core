/**
 * The standard use cases of a file: `export`, `import`, the `exportRun` and
 * `importRun` a job runs, and `transferStatus`. The rules are those the core
 * holds at declaration, told before anything is generated.
 */
import { identityKeysOf } from "./catalog";
import { encryptedKeysOf } from "./encrypted";
import { fieldsOfDecl } from "./graph";
import { useCaseOfJob } from "./jobs";
import type { Field } from "./model";
import type { Decl, Scope } from "./scope";
import { isObject } from "./spec/field";
import { entityKeysOf, sensitiveKeysOf } from "./use-case";

type Json = Record<string, unknown>;

const IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_]*$/;

/** The key of the input of a row with the id a job stores it under. */
const ROW_ID = "importedId";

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
	// The formulas of the entity may give the owner: theirs is checked apart.
	if (
		(generic === "transferStatus" ||
			(job !== undefined && !run && entity?.spec.formulas === undefined)) &&
		!owned
	) {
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
			typeof requester.context === "string" &&
			IDENTIFIER.test(requester.context)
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

	if (generic === "export" || generic === "import" || generic === "importRun") {
		checkColumns(spec, options, entity, scope, invalid);
	}
	if (generic === "importRun" || (generic === "import" && job !== undefined)) {
		const actions = scope.decls.get(String(spec.repository))?.spec.actions;
		if (Array.isArray(actions) && !actions.includes("findById")) {
			invalid(
				generic === "import" ? "job" : undefined,
				'A job needs "findById" in the actions of the repository, to tell which rows are stored when it is tried again.',
			);
		}
	}
	if (job !== undefined && (generic === "export" || generic === "import")) {
		checkRunJob(spec, `${generic}Run`, job, scope, invalid);
	}
}

/** The names an input of `create` takes columns by: what `spec` does not fill itself. */
function createInputOf(
	spec: Json,
	entity: Decl,
	scope: Scope,
): ReadonlySet<string> {
	const options = isObject(spec.options) ? spec.options : {};
	const { omit, computed, values, owner } = options;
	const held = scope.decls.get(String(spec.repository))?.spec.scope;
	const out = new Set<unknown>([
		...identityKeysOf(entity.spec),
		...(Array.isArray(omit) ? omit : []),
		...(Array.isArray(computed) ? computed : []),
		...(isObject(values) ? Object.keys(values) : []),
		...(isObject(owner) ? [owner.key ?? "ownerId"] : []),
		...(isObject(held) ? [held.key] : []),
	]);
	// A natural key comes with the input.
	if (entity.spec.id === "key") out.delete("id");
	const fields = fieldsOfDecl(entity) ?? {};
	const taken = new Set<string>();
	for (const key of entityKeysOf(entity)) {
		if (out.has(key)) continue;
		const field = fields[key];
		if (field?.kind === "sequence") continue;
		if (!holdsEntity(field, scope)) taken.add(key);
		else if (field?.kind === "type" && !field.list && !field.optional) {
			taken.add(`${key}Id`);
		}
	}
	return taken;
}

const holdsEntity = (field: Field | undefined, scope: Scope): boolean =>
	field?.kind === "type" && scope.decls.get(field.type)?.kind === "entity";

/** The keys an export names its columns by: those of the entity, or `<key>Id`. */
function exportKeyOf(
	column: string,
	entity: Decl,
	scope: Scope,
): string | undefined {
	const keys = new Set(entityKeysOf(entity));
	const fields = fieldsOfDecl(entity) ?? {};
	const held = column.endsWith("Id") ? column.slice(0, -2) : undefined;
	const key =
		held !== undefined && holdsEntity(fields[held], scope) ? held : column;
	const field = fields[key];
	// A list of entities is no cell.
	return keys.has(key) && !(holdsEntity(field, scope) && listOf(field))
		? key
		: undefined;
}

const listOf = (field: Field | undefined): boolean =>
	field?.kind === "type" && field.list !== undefined;

/** Whether `field` holds any JSON value, which a cell of CSV cannot say. */
const isAnyJson = (field: Field | undefined): boolean =>
	field?.kind === "type" && field.type === "json" && field.list === undefined;

/**
 * Checks `columns`: keys the use case can give or take, none sensitive or
 * encrypted in a file that is kept, none of any JSON in a CSV.
 */
function checkColumns(
	spec: Json,
	options: Json,
	entity: Decl | undefined,
	scope: Scope,
	invalid: (key: string | undefined, message: string) => void,
): void {
	const { generic } = spec;
	const { columns, format = "csv" } = options;
	if (
		!Array.isArray(columns) ||
		columns.length === 0 ||
		!columns.every((column) => typeof column === "string") ||
		new Set(columns).size !== columns.length
	) {
		invalid("columns", '"columns" must be a list of keys, each once.');
		return;
	}
	if (entity?.kind !== "entity" || fieldsOfDecl(entity) === undefined) return;
	const exporting = generic === "export";
	const kept = generic !== "import" || options.job !== undefined;
	const sensitive = new Set([
		...sensitiveKeysOf(entity, scope),
		...encryptedKeysOf(entity.spec),
	]);
	const taken = exporting ? undefined : createInputOf(spec, entity, scope);
	const fields = fieldsOfDecl(entity) ?? {};
	// The id the entity makes itself comes to each row under this key.
	if (
		taken?.has(ROW_ID) &&
		!["key", "serial"].includes(String(entity.spec.id))
	) {
		invalid(
			undefined,
			`Two keys of "${entity.name}" take the input "${ROW_ID}", which an import keeps for the id of each row: name the key otherwise.`,
		);
	}
	for (const column of columns as string[]) {
		const bare = column.endsWith("Id") ? column.slice(0, -2) : column;
		if (kept && [column, bare].some((name) => sensitive.has(name))) {
			invalid(
				"columns",
				`"${column}" is sensitive or encrypted, and no file holds it.`,
			);
			continue;
		}
		const key = taken
			? taken.has(column)
				? column
				: undefined
			: exportKeyOf(column, entity, scope);
		if (key === undefined) {
			invalid(
				"columns",
				taken
					? `"${column}" is not a key of the input of create of "${entity.name}". It takes: ${[...taken].join(", ")}.`
					: `"${column}" is not a key of "${entity.name}" a file can hold.`,
			);
		} else if (format === "csv" && isAnyJson(fields[key])) {
			invalid(
				"columns",
				`"${column}" holds any JSON value, which a cell of CSV cannot say: "format": "jsonl" takes it.`,
			);
		}
	}
}

/** The options both halves of a job have, with what each is when left out. */
const PAIRED: Readonly<Record<string, Json>> = {
	export: {
		format: "csv",
		delimiter: ",",
		orderBy: [{ key: "createdAt", direction: "desc" }],
		storage: undefined,
	},
	import: {
		columns: undefined,
		mode: "all",
		format: "csv",
		delimiter: ",",
		maxRows: 10_000,
		maxBytes: 1_000_000,
		maxCellLength: 10_000,
		maxIssues: 100,
		storage: undefined,
		owner: undefined,
		omit: undefined,
		values: undefined,
		relations: undefined,
		computed: undefined,
		before: undefined,
		dependencies: undefined,
	},
};

/** `value` as one text, whatever the order of the keys of its objects. */
const textOf = (value: unknown): string | undefined =>
	JSON.stringify(value, (_, held) =>
		isObject(held)
			? Object.fromEntries(
					Object.entries(held).sort(([a], [b]) => a.localeCompare(b)),
				)
			: held,
	);

/** The first option the run of a job differs in from the use case that asks. */
function differingOption(spec: Json, run: Json): string | undefined {
	const paired = PAIRED[String(spec.generic)] ?? {};
	const effective = (of: Json, name: string): unknown => {
		const options = isObject(of.options) ? of.options : {};
		const value = options[name] ?? paired[name];
		if (name === "orderBy" && Array.isArray(value)) {
			return value.map((order) =>
				isObject(order)
					? { ...order, direction: order.direction ?? "asc" }
					: order,
			);
		}
		if (name === "owner" && isObject(value)) {
			return { ...value, key: value.key ?? "ownerId" };
		}
		return value;
	};
	return Object.keys(paired).find(
		(name) => textOf(effective(spec, name)) !== textOf(effective(run, name)),
	);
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
	} else {
		const option = differingOption(spec, runs);
		if (option !== undefined) {
			invalid(
				"job",
				`This use case and the run of its job "${String(job)}" differ in the option "${option}": declare both alike.`,
			);
		}
	}
}
