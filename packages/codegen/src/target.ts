/**
 * `check --target` (#692): what a spec declares that a provider or a runtime
 * does not offer, as `docs/support.md` says, and as the packages of the
 * project report in the `support.json` their `"afora"` field names. It reads
 * data only: nothing of the project or of a report is run.
 */
import { realpath } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { isInside } from "./boundary";
import { deriveSpec } from "./derive";
import { directDependencies, readJson } from "./discover";
import { everyStepOf } from "./nested-steps";
import { issue, type Scope, scopeOf } from "./scope";
import type {
	CodegenOptions,
	ResolvedSpec,
	Spec,
	SpecIssue,
} from "./spec/types";
import {
	SUPPORT,
	SUPPORT_CASES,
	SUPPORT_ROWS,
	type SupportCell,
} from "./support-data";
import { uniqueKeysOf } from "./unique-keys";

/** The targets of afora itself. */
export const TARGETS: readonly string[] = [
	"memory",
	"sqlite",
	"postgres",
	"mysql",
	"dynamodb",
	"bun",
	"node",
	"workers",
	"lambda",
];
const PROVIDERS = new Set(TARGETS.slice(0, 5));
const PAGE = "https://github.com/afora-framework/core/blob/main/";

type Json = Readonly<Record<string, unknown>>;
type Path = readonly (string | number)[];

const isObject = (value: unknown): value is Json =>
	typeof value === "object" && value !== null && !Array.isArray(value);
const entries = (spec: Json, section: string): [Json, Path][] => {
	const held = spec[section];
	if (!isObject(held)) return [];
	return Object.entries(held).flatMap(([name, value]) =>
		isObject(value) ? [[value, [section, name]] as [Json, Path]] : [],
	);
};

/** A column of a package: its name, the package, and a cell for each row. */
export interface SupportColumn {
	readonly name: string;
	readonly package: string;
	readonly cells: Readonly<Record<string, SupportCell>>;
}

const STATES = new Set(["passed", "failed", "not-run"]);

/** The column of a report, or why it is not trusted. */
export function columnOf(
	report: unknown,
	pkg: string,
): SupportColumn | { readonly problem: string } {
	if (
		!isObject(report) ||
		typeof report.name !== "string" ||
		report.name === "" ||
		typeof report.source !== "string" ||
		!Array.isArray(report.cases)
	) {
		return { problem: "a report is { name, source, cases }" };
	}
	const { name, cases } = report;
	if (TARGETS.includes(name)) {
		return { problem: `"${name}" is the name of an adapter of afora` };
	}
	const byRow = new Map<
		string,
		{ path: string; state: string; assertions: number }[]
	>();
	for (const one of cases as unknown[]) {
		if (
			!isObject(one) ||
			typeof one.path !== "string" ||
			typeof one.state !== "string" ||
			typeof one.assertions !== "number"
		) {
			return { problem: "a case is { path, state, assertions }" };
		}
		if (!Object.hasOwn(SUPPORT_CASES, one.path)) {
			return { problem: `no row has the case "${one.path}"` };
		}
		if (!STATES.has(one.state)) {
			return { problem: `"${one.state}" is not a state` };
		}
		const row = SUPPORT_CASES[one.path] as string;
		byRow.set(row, [
			...(byRow.get(row) ?? []),
			{ path: one.path, state: one.state, assertions: one.assertions },
		]);
	}
	const rows = Object.values(SUPPORT_CASES);
	const cells: Record<string, SupportCell> = {};
	for (const [row, held] of byRow) {
		// A report of part of a row, as one of `bun test -t`, says nothing of it.
		const whole = rows.filter((one) => one === row).length;
		const ran = held.filter(({ state }) => state !== "not-run");
		const asserted = ran.filter(({ assertions }) => assertions > 0).length;
		const state = ran.some((one) => one.state === "failed")
			? "fails"
			: new Set(held.map(({ path }) => path)).size < whole ||
					ran.length < held.length
				? "not run"
				: asserted === 0
					? "not offered"
					: "holds";
		cells[row] = {
			state,
			...(state === "holds" && asserted < ran.length ? { partial: true } : {}),
			page: "",
		};
	}
	return { name, package: pkg, cells };
}

/**
 * The reports of the packages of the project: `"afora": { "support":
 * "./support.json" }` in the `package.json` of each direct dependency and of
 * the project. A report outside its package, one that is not valid, and a name
 * two give are issues, and are not read.
 */
export async function discoverSupport(
	root: string,
): Promise<{ columns: SupportColumn[]; issues: SpecIssue[] }> {
	const columns: SupportColumn[] = [];
	const issues: SpecIssue[] = [];
	const bad = (pkg: string, problem: string) =>
		issues.push(
			issue([], "invalid_support_report", `${pkg}: afora.support: ${problem}.`),
		);
	const base = await realpath(root).catch(() => undefined);
	if (base === undefined) return { columns, issues };
	const project = await readJson(join(base, "package.json"));
	if (!project || "invalid" in project || !isObject(project.value)) {
		return { columns, issues };
	}
	const manifests: [string, string, Json][] = [
		["package.json", join(base, "package.json"), project.value],
	];
	for (const name of directDependencies(project.value)) {
		const file = await realpath(
			join(base, "node_modules", name, "package.json"),
		).catch(() => undefined);
		if (file === undefined || !isInside(base, file)) continue;
		const read = await readJson(file);
		if (!read || "invalid" in read || !isObject(read.value)) continue;
		manifests.push([name, file, read.value]);
	}
	for (const [pkg, file, manifest] of manifests) {
		const field = isObject(manifest.afora) ? manifest.afora.support : undefined;
		if (field === undefined) continue;
		const folder = dirname(file);
		const target =
			typeof field === "string" && field.startsWith("./")
				? await realpath(resolve(folder, field)).catch(() => undefined)
				: undefined;
		if (target === undefined || !isInside(folder, target)) {
			bad(pkg, "a path to a JSON file inside the package, as ./support.json");
			continue;
		}
		const read = await readJson(target);
		if (!read || "invalid" in read) {
			bad(pkg, "the file is not JSON");
			continue;
		}
		const column = columnOf(read.value, pkg);
		if ("problem" in column) bad(pkg, column.problem);
		else if (columns.some(({ name }) => name === column.name)) {
			bad(pkg, `"${column.name}" is reported by two packages`);
		} else columns.push(column);
	}
	return { columns, issues };
}

/**
 * The operators of a `where`: `or` and `not` hold more of them, and every
 * other key names a field, whose value may be an object of operators.
 */
function operatorsOfWhere(where: unknown, found: Set<string>): void {
	if (Array.isArray(where)) {
		for (const one of where) operatorsOfWhere(one, found);
	}
	if (!isObject(where)) return;
	for (const [key, held] of Object.entries(where)) {
		if (key === "or" || key === "not") {
			found.add(key);
			operatorsOfWhere(held, found);
		} else if (isObject(held)) {
			for (const operator of Object.keys(held)) found.add(operator);
		}
	}
}

/** The operators of every `where` of a value, at any depth. */
function operatorsOf(value: unknown, found: Set<string>): void {
	if (typeof value !== "object" || value === null) return;
	for (const [key, held] of Object.entries(value)) {
		if (key === "where") operatorsOfWhere(held, found);
		else operatorsOf(held, found);
	}
}

/** The unique keys of the entity of a repository, as generation reads them. */
function uniqueKeys(scope: Scope, spec: Json, repository: string): Set<string> {
	const all = spec.repositories;
	const one = isObject(all) ? all[repository] : undefined;
	const name = isObject(one) ? one.entity : undefined;
	const entity = typeof name === "string" ? scope.decls.get(name) : undefined;
	return entity ? uniqueKeysOf(entity, scope) : new Set();
}

/** Where a spec declares what each row is about: the first place of each. */
function declaredOf(
	input: unknown,
	extended: Readonly<Record<string, ResolvedSpec>>,
): Map<string, Path> {
	const found = new Map<string, Path>();
	const add = (row: string, path: Path) => {
		if (!found.has(row)) found.set(row, path);
	};
	if (!isObject(input)) return found;
	const scope = scopeOf(input, extended, []);
	for (const [key, rows] of [
		["delivery", ["delivery"]],
		["jobs", ["delivery"]],
		["schedules", ["delivery"]],
		["queues", ["queue"]],
		["idempotency", ["idempotency"]],
		["languages", ["localized"]],
		["outputs", ["application"]],
	] as const) {
		if (input[key] !== undefined) for (const row of rows) add(row, [key]);
	}
	for (const [entity, path] of entries(input, "entities")) {
		add("records", path);
		if (entity.versioned !== undefined) {
			add("versioning", [...path, "versioned"]);
		}
		if (entity.expires !== undefined) add("expiry", [...path, "expires"]);
		if (entity.id === "serial") add("serial", [...path, "id"]);
		if (entity.encrypted !== undefined) {
			add("encrypted", [...path, "encrypted"]);
			add("encryption", [...path, "encrypted"]);
		}
		const fields = isObject(entity.fields) ? entity.fields : {};
		for (const [name, field] of Object.entries(fields)) {
			const at = [...path, "fields", name];
			const type = isObject(field) ? field.type : field;
			if (typeof type === "string" && type.startsWith("password")) {
				add("passwords", at);
			}
			if (type === "file" || (isObject(field) && field.file !== undefined)) {
				add("uploads", at);
			}
			if (isObject(field) && field.sequence !== undefined) {
				add("sequences", at);
			}
		}
	}
	const actions: Readonly<Record<string, string>> = {
		increment: "increment",
		patch: "patch",
		patchMany: "many",
		incrementMany: "many",
		deleteMany: "many",
		aggregate: "aggregate",
		findCursor: "cursor",
		search: "search",
	};
	for (const [repository, path] of entries(input, "repositories")) {
		add("writes", path);
		if (repository.scope !== undefined) add("scopes", [...path, "scope"]);
		const listed = Array.isArray(repository.actions) ? repository.actions : [];
		for (const [index, action] of listed.entries()) {
			const row = actions[String(action)];
			if (row) add(row, [...path, "actions", index]);
		}
		const indexes = isObject(repository.indexes) ? repository.indexes : {};
		for (const [name, index] of Object.entries(indexes)) {
			const at = [...path, "indexes", name];
			add("indexes", at);
			if (!isObject(index)) continue;
			if (index.search !== undefined) add("search", [...at, "search"]);
			if (index.startsWith !== undefined) {
				add("starts-with", [...at, "startsWith"]);
			}
		}
	}
	const operators: Readonly<Record<string, string>> = {
		contains: "contains",
		startsWith: "starts-with",
		gt: "ranges",
		gte: "ranges",
		lt: "ranges",
		lte: "ranges",
		or: "or-not",
		not: "or-not",
	};
	let transaction: Path | undefined;
	for (const section of ["useCases", "commands"]) {
		for (const [value, path] of entries(input, section)) {
			if (value.transaction === true) {
				transaction ??= [...path, "transaction"];
			}
		}
	}
	for (const [useCase, path] of entries(input, "useCases")) {
		if (everyStepOf(useCase.implementation).length > 0) {
			add("steps", [...path, "implementation"]);
		}
		for (const { step, path: within } of everyStepOf(useCase.implementation)) {
			const at = [...path, "implementation", ...within];
			if (step.include !== undefined) add("groups", [...at, "include"]);
			if (step.lock === true) add("locks", [...at, "lock"]);
			for (const key of ["patchMany", "incrementMany", "deleteMany"]) {
				if (step[key] !== undefined) add("many", [...at, key]);
			}
			for (const key of ["increment", "patch"]) {
				if (step[key] !== undefined) add(key, [...at, key]);
			}
			const stored = step.patch ?? step.patchMany;
			if (typeof stored === "string" && isObject(step.set)) {
				const unique = uniqueKeys(scope, input, stored);
				if (Object.keys(step.set).some((key) => unique.has(key))) {
					add("patch-unique", [...at, "set"]);
				}
			}
			// A method of a repository, also one derivation does not list.
			const called = typeof step.find === "string" ? step.find : "";
			const method = actions[called.slice(called.indexOf(".") + 1)];
			if (method) add(method, [...at, "find"]);
			const used = new Set<string>();
			operatorsOf(step, used);
			for (const key of used) {
				const row = operators[key];
				if (row) add(row, at);
			}
		}
	}
	if (transaction) {
		add("transactions", transaction);
		if (found.has("delivery")) add("delivery-transaction", transaction);
		if (found.has("idempotency")) add("idempotency-transaction", transaction);
	}
	return found;
}

/** What `check --target` adds: issues of what is not offered, warnings of what did not run. */
export function targetsOf(
	spec: unknown,
	targets: readonly string[],
	columns: readonly SupportColumn[] = [],
	from: {
		extended?: Readonly<Record<string, ResolvedSpec>>;
		options?: CodegenOptions;
	} = {},
): { issues: SpecIssue[]; warnings: SpecIssue[] } {
	const issues: SpecIssue[] = [];
	const warnings: SpecIssue[] = [];
	// The actions a repository does not list are those generation derives.
	const declared = declaredOf(
		deriveSpec(spec as Spec, from.extended, from.options).spec,
		from.extended ?? {},
	);
	const runtimeOnly = new Set(
		[
			"records",
			"passwords",
			"steps",
			"client",
			"application",
			"environment",
		].concat(["queue", "jwt", "uploads", "webhooks", "encryption", "cli"]),
	);
	for (const target of new Set(targets)) {
		const column = columns.find(({ name }) => name === target);
		const cells = column?.cells ?? SUPPORT[target] ?? {};
		const providers = column !== undefined || PROVIDERS.has(target);
		const unrun: string[] = [];
		const old: string[] = [];
		for (const [row, path] of declared) {
			if (runtimeOnly.has(row) === providers) continue;
			const cell = cells[row];
			const title = SUPPORT_ROWS[row] ?? row;
			if (cell?.stale) old.push(title);
			const said = column ? ` (as ${column.package} reports)` : "";
			if (cell?.state === "not offered" || cell?.state === "fails") {
				const what = cell.state === "fails" ? "fails on" : "is not offered by";
				const why = cell.reason ? `: ${cell.reason}` : "";
				const page = cell.page ? `. ${PAGE}${cell.page}` : ".";
				issues.push(
					issue(
						path,
						"unsupported_on_target",
						`${title} ${what} ${target}${said}${why}${page}`,
					),
				);
			} else if (cell?.state !== "holds") unrun.push(title);
		}
		if (old.length > 0) {
			warnings.push(
				issue(
					[],
					"not_run_on_target",
					`${target}: the run is older than the code, for: ${old.join("; ")}. ${PAGE}docs/support.md`,
				),
			);
		}
		if (unrun.length > 0) {
			warnings.push(
				issue(
					[],
					"not_run_on_target",
					`${target}: not run, so not known to hold: ${unrun.join("; ")}. ${PAGE}docs/support.md`,
				),
			);
		}
	}
	return { issues, warnings };
}
