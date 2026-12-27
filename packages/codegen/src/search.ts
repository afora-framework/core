import { SEARCH_LANGUAGES } from "@afora/core/adapters";
import type { Decl, Scope } from "./scope";
import { isObject } from "./spec/field";
import {
	listOfType,
	objectOfTypes,
	type StepType,
	typeOfName,
} from "./step-types";
import { notSearchable } from "./text";

type Json = Readonly<Record<string, unknown>>;
type Path = readonly (string | number)[];
/** Something wrong, and where in what is checked. */
type Problem = readonly [path: Path, message: string, code?: string];

/*
 * Full-text search: an index with `search` of a repository, and the step that
 * reads by its words, checked as the core does when they are declared or run.
 */

/** The most keys an index searches, and the most characters of a text to search for. */
const MAX_KEYS = 8;
const MAX_TEXT = 200;

/** Where the query of the read `action` is in its `args`: `search` takes the text before it. */
export const queryAt = (action?: string): 0 | 1 =>
	action === "search" ? 1 : 0;

/** Whether `index`, of a repository, is one of full-text search. */
export const isSearchIndex = (index: unknown): index is Json =>
	isObject(index) &&
	(index.search !== undefined || index.language !== undefined);

/** What is wrong with an index with `search` of a repository of `entity`, whose keys are `keys`. */
export function searchIndexProblems(
	index: Json,
	entity: Decl | undefined,
	keys: readonly string[],
	scope: Scope,
): Problem[] {
	const { search, language, where } = index;
	if (
		!Array.isArray(search) ||
		search.length === 0 ||
		search.length > MAX_KEYS ||
		!search.every((key) => typeof key === "string") ||
		!Array.isArray(where) ||
		where.length > 0 ||
		Object.keys(index).some(
			(key) => !["where", "search", "language"].includes(key),
		)
	) {
		return [
			[
				[],
				`Expected { "where": [], "search": [1 to ${MAX_KEYS} keys], "language"?: "english" }: a search takes any where, and its order is its own.`,
			],
		];
	}
	const problems: Problem[] = [];
	for (const [at, key] of (search as readonly string[]).entries()) {
		const here = ["search", at];
		if (search.indexOf(key) !== at) {
			problems.push([here, `"search" names "${key}" twice.`]);
		} else if (entity !== undefined && !keys.includes(key)) {
			problems.push([
				here,
				`"${key}" is not a key of "${entity.name}". Keys: ${keys.join(", ")}.`,
				"unknown_index_key",
			]);
		} else if (entity !== undefined) {
			const why = notSearchable(entity, key, scope);
			if (why !== undefined) problems.push([here, why]);
		}
	}
	if (
		language !== undefined &&
		!(SEARCH_LANGUAGES as readonly unknown[]).includes(language)
	) {
		problems.push([
			["language"],
			`"language" is one of ${SEARCH_LANGUAGES.join(", ")}.`,
		]);
	}
	return problems;
}

/** Why the action `search` of a repository with these `indexes` finds nothing to read. */
export const searchActionProblem = (indexes: unknown): string | undefined =>
	isObject(indexes) && Object.values(indexes).some(isSearchIndex)
		? undefined
		: '"search" needs an index with "search": "indexes": { "words": { "where": [], "search": ["title"] } }, which the formula "searchable" gives.';

/** What is wrong with the `args` of a step that searches. */
export function searchArgsProblem(args: unknown): string | undefined {
	const [text, , ...more] = Array.isArray(args) ? args : [];
	if (text === undefined || more.length > 0)
		return '"search" takes the text to search for, and a query: ["$input.q", { "limit": 20 }].';
	if (typeof text !== "string" && !isObject(text))
		return '"search" takes a text to search for.';
	return typeof text === "string" &&
		!text.startsWith("$") &&
		text.length > MAX_TEXT
		? `"search" takes a text of at most ${MAX_TEXT} characters.`
		: undefined;
}

/** What `search` gives of entities of the type `entity`, whose ids are of the type `id`. */
export function typeOfSearch(entity: StepType, id: StepType): StepType {
	const [text, integer] = [typeOfName("string"), typeOfName("integer")];
	return objectOfTypes({
		items: listOfType(entity),
		total: integer,
		limit: integer,
		offset: integer,
		excerpts: listOfType(
			objectOfTypes({
				id,
				key: text,
				text,
				marks: listOfType(objectOfTypes({ start: integer, end: integer })),
			}),
		),
	});
}
