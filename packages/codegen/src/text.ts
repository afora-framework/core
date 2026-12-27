import { foldText } from "@afora/core/adapters";
import { scopeOfRepository } from "./repository-scope";
import type { Decl, Scope } from "./scope";
import { isObject } from "./spec/field";
import type { SpecIssue } from "./spec/types";
import { fieldOf, type StepType, typeOfName } from "./step-types";
import { sensitiveKeysOf } from "./use-case";
import { filterKeysOf, orderedOf } from "./where-operators";

type Json = Readonly<Record<string, unknown>>;
type Path = readonly (string | number)[];

/*
 * Text without case and accents: the `text` of a repository, the operators
 * `startsWith` and `contains` of a `where`, and the option `search` of `list`,
 * checked as the core does when they are declared or run.
 */

const OPERATORS = ["startsWith", "contains"] as const;
const isOperatorName = (name: string): boolean =>
	(OPERATORS as readonly string[]).includes(name);
/** The most characters a text to search for may have. */
const MAX_TEXT = 200;

/** Whether an object given for a key of a `where` is one of these operators. */
export const isTextOperator = (names: readonly string[]): boolean =>
	names.some((name) => isOperatorName(name) || name === "exact");

const stringsOf = (value: unknown): readonly string[] =>
	Array.isArray(value)
		? value.filter((key): key is string => typeof key === "string")
		: [];

/** Why `key` of `entity` cannot be searched, when the spec tells. */
export function notSearchable(
	entity: Decl,
	key: string,
	scope: Scope,
): string | undefined {
	if (sensitiveKeysOf(entity, scope).has(key))
		return `"${key}" is sensitive, and a search would tell its value a letter at a time.`;
	const ordered = orderedOf(fieldOf(entity, key), scope);
	if (ordered === undefined) return undefined;
	return ordered.text ? undefined : `"${key}" does not hold a text to search.`;
}

/** Checks the `text` of a repository of `entity`, whose keys are `keys`. */
export function checkRepositoryText(
	text: unknown,
	path: Path,
	entity: Decl | undefined,
	keys: readonly string[],
	scope: Scope,
	issues: SpecIssue[],
): void {
	if (text === undefined) return;
	const wrong = (message: string, at: Path = [], code = "invalid_option") =>
		issues.push({ path: [...path, ...at], code, message });
	if (!Array.isArray(text) || text.some((key) => typeof key !== "string")) {
		wrong('"text" must be a list of keys of the entity.');
		return;
	}
	for (const [index, key] of (text as readonly string[]).entries()) {
		if (text.indexOf(key) !== index) {
			wrong(`"text" names "${key}" twice.`, [index]);
		} else if (entity !== undefined && !keys.includes(key)) {
			wrong(
				`"${key}" is not a key of "${entity.name}". Keys: ${keys.join(", ")}.`,
				[index],
				"unknown_key",
			);
		} else if (entity !== undefined) {
			const why = notSearchable(entity, key, scope);
			if (why !== undefined) wrong(why, [index]);
		}
	}
}

/** What is wrong with the `startsWith` of an index, a key of the entity, in a repository with `text`. */
export function startsWithProblem(
	index: Json,
	text: unknown,
): string | undefined {
	const { startsWith, orderBy } = index;
	if (startsWith === undefined) return undefined;
	if (orderBy !== undefined)
		return 'An index takes "orderBy" or "startsWith", not both.';
	return stringsOf(text).includes(startsWith as string)
		? undefined
		: `"${startsWith}" is not in the "text" of the repository, so no index finds its start: add it there.`;
}

/** What `checkTextOperator` needs of the check of the step. */
interface TextCheck {
	readonly entity: Decl;
	readonly key: string;
	readonly scope: Scope;
	readonly equalityOnly: boolean;
	/** The repository that is read, when the spec tells it. */
	readonly repository: Decl | undefined;
	readonly wrong: (message: string, at?: Path) => void;
	readonly checkBound: (bound: unknown, type: StepType, at: Path) => void;
	readonly at: Path;
}

/** Why no value can be told by `text`, written out in a spec. */
function writtenProblem(text: string, exact: boolean): string | undefined {
	if (text === "") return "a text that is not empty";
	if (text.length > MAX_TEXT) return `a text of at most ${MAX_TEXT} characters`;
	return !exact && foldText(text) === ""
		? "a text with more than accents"
		: undefined;
}

/** Checks `{ startsWith }` or `{ contains }`, given for a key that holds scalars. */
export function checkTextOperator(value: Json, check: TextCheck): void {
	const { entity, key, scope, equalityOnly, repository, wrong } = check;
	const names = Object.keys(value);
	const [name, ...others] = names.filter(isOperatorName);
	const unknown = names.find((one) => !isOperatorName(one) && one !== "exact");
	if (name === undefined) {
		wrong(`"exact" of "${key}" goes with "startsWith" or "contains".`, [
			"exact",
		]);
	} else if (others.length > 0 || unknown !== undefined) {
		wrong(`"${name}" of "${key}" goes with no other operator but "exact".`, [
			(others[0] ?? unknown) as string,
		]);
	} else if (equalityOnly) {
		wrong(
			`The where of a patch takes a value or { "in" }, not "${name}" of "${key}".`,
		);
	} else if (value.exact !== undefined && typeof value.exact !== "boolean") {
		wrong(`"exact" of "${key}" is true or false, written out.`, ["exact"]);
	} else {
		const why = notSearchable(entity, key, scope);
		if (why !== undefined) {
			wrong(why);
			return;
		}
		const exact = value.exact === true;
		const text = value[name];
		check.checkBound(text, typeOfName("string"), [...check.at, name]);
		if (typeof text === "string" && !text.startsWith("$")) {
			const expected = writtenProblem(text, exact);
			if (expected !== undefined)
				wrong(`"${name}" of "${key}" takes ${expected}.`, [name]);
		}
		if (
			!exact &&
			repository !== undefined &&
			!stringsOf(repository.spec.text).includes(key)
		) {
			wrong(
				`"${name}" of "${key}" needs the key in the "text" of "${repository.name}": "text": ["${key}"], or "exact": true to compare the values as they are stored.`,
			);
		}
	}
}

/** What `checkListSearch` needs of the check of the use case. */
interface SearchCheck {
	readonly repository: Decl | undefined;
	readonly entity: Decl | undefined;
	readonly keys: readonly string[];
	readonly options: Json;
	readonly isKey: (key: unknown) => boolean;
	readonly scope: Scope;
	readonly invalid: (message: string) => void;
}

/** Checks the option `search` of `list`, as the standard use case does when it is declared. */
export function checkListSearch(search: unknown, check: SearchCheck): void {
	const { repository, entity, keys, options, isKey, scope, invalid } = check;
	if (!Array.isArray(search) || search.length === 0 || !search.every(isKey)) {
		invalid('"search" must be a list of keys of the entity.');
		return;
	}
	const owner = isObject(options.owner) ? options.owner : undefined;
	const where = stringsOf(options.where);
	const filters = filterKeysOf(options.filter);
	const text = stringsOf(repository?.spec.text);
	for (const [index, key] of (search as readonly string[]).entries()) {
		const why =
			entity?.kind === "entity" ? notSearchable(entity, key, scope) : undefined;
		if (search.indexOf(key) !== index) {
			invalid(`"search" names "${key}" twice.`);
		} else if (owner && key === (owner.key ?? "ownerId")) {
			invalid(
				`"${key}" is the key of "owner", which already matches it with the caller: leave it out of "search".`,
			);
		} else if (key === scopeOfRepository(repository)?.key) {
			invalid(
				`"${key}" is the scope key of "${repository?.name}", which every read already matches: leave it out of "search".`,
			);
		} else if (where.includes(key)) {
			invalid(`"${key}" is in "where", which already matches it.`);
		} else if (why !== undefined) {
			invalid(why);
		} else if (repository !== undefined && !text.includes(key)) {
			invalid(
				`"${key}" is not in the "text" of "${repository.name}", which says the keys a text is searched in: add it there.`,
			);
		}
	}
	if (
		where.includes("q") ||
		filters.some(({ key, range }) => key === "q" && !range)
	) {
		invalid(
			'A key "q" of "where" or "filter" would take the input of "search".',
		);
	}
	if (
		keys.includes("or") &&
		(search.length > 1 || filters.some(({ key }) => search.includes(key)))
	) {
		invalid(
			`"${entity?.name}" has a key named "or", so its repository has no operator to search more than one key, or one that "filter" names.`,
		);
	}
}

/**
 * `search_reads_all`: a `list` with `search` over a repository without a
 * scope, and with no `where` nor `owner`. No index serves a search, so each
 * call with a text reads every row.
 */
export function wideSearchesOf(scope: Scope): SpecIssue[] {
	const warnings: SpecIssue[] = [];
	for (const { kind, spec, name } of scope.decls.values()) {
		if (kind !== "useCase" || spec.generic !== "list") continue;
		const { options } = spec;
		if (!isObject(options) || !Array.isArray(options.search)) continue;
		if (options.owner !== undefined || stringsOf(options.where).length > 0)
			continue;
		const repository = scope.decls.get(String(spec.repository));
		if (scopeOfRepository(repository) !== undefined) continue;
		warnings.push({
			path: ["useCases", name, "options", "search"],
			code: "search_reads_all",
			message: `No index serves a search, so each call of "${name}" with a "q" reads every row of "${spec.repository}". Narrow it with "where", "owner" or the "scope" of the repository, unless the table stays small.`,
		});
	}
	return warnings;
}
