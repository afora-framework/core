import { identityKeysOf } from "./catalog";
import { fieldsOfDecl, flagOf } from "./graph";
import type { Field } from "./model";
import { holdsTextOrNumber, isOptional } from "./repository-scope";
import { type Decl, issue, type Scope } from "./scope";
import { isObject } from "./spec/field";
import type { SequenceOptionsSpec, SpecIssue } from "./spec/types";

type Path = readonly (string | number)[];

/** A field of the kind of a sequence. */
type SequenceField = Extract<Field, { kind: "sequence" }>;

const stringsIn = (value: unknown): string[] =>
	Array.isArray(value)
		? value.filter((item): item is string => typeof item === "string")
		: [];

/**
 * The settings of a sequence (`{ "per": "projectId" }`), checked as
 * `sequenceOf` checks them; `undefined` when invalid.
 */
export function checkSequence(
	value: unknown,
	path: Path,
	issues: SpecIssue[],
): SequenceOptionsSpec | undefined {
	const extra = isObject(value)
		? Object.keys(value).filter((key) => key !== "per")
		: [];
	const per = isObject(value) ? value.per : undefined;
	if (
		!isObject(value) ||
		extra.length > 0 ||
		(per !== undefined && (typeof per !== "string" || per === ""))
	) {
		issues.push(
			issue(
				path,
				"invalid_sequence",
				'"sequence" is an object: { "per": "projectId" } counts inside each value of that key of the entity, {} in the whole repository (or in each tenant of one with a "scope").',
			),
		);
		return undefined;
	}
	return per === undefined ? {} : { per: per as string };
}

/** The settings of a sequence in the canonical form: `per` when it is given. */
export const canonicalSequence = ({
	per,
}: SequenceOptionsSpec): SequenceOptionsSpec =>
	per === undefined ? {} : { per };

/** The sequences among `fields`, by key. */
function sequenceFieldsOf(
	fields: Readonly<Record<string, Field>> | undefined,
): [string, SequenceField][] {
	return Object.entries(fields ?? {}).filter(
		(entry): entry is [string, SequenceField] => entry[1].kind === "sequence",
	);
}

/** The keys of a declaration that `create` assigns, and no input takes: its sequences. */
export const sequenceKeysOf = (decl: Decl): string[] =>
	decl.kind === "entity"
		? sequenceFieldsOf(fieldsOfDecl(decl)).map(([key]) => key)
		: [];

/** The issue of a sequence that is not a key of an entity. */
export function misplacedSequence(path: Path): SpecIssue {
	return issue(
		path,
		"invalid_sequence",
		'A "sequence" is a key of an entity, whose number the create of its repository assigns: it cannot be a field of anything else, nor inside another field. To read the number elsewhere, declare an "integer".',
	);
}

/** Checks the sequences of the entity `decl`, as `entityOf` does. */
export function checkEntitySequences(
	decl: Decl,
	fields: Readonly<Record<string, Field>>,
	path: Path,
	scope: Scope,
	issues: SpecIssue[],
): void {
	const change = stringsIn(decl.spec.change);
	const sensitive = stringsIn(decl.spec.sensitive);
	for (const [key, { per }] of sequenceFieldsOf(fields)) {
		const at = [...path, "fields", key, "sequence"];
		if (change.includes(key)) {
			issues.push(
				issue(
					[...path, "change", change.indexOf(key)],
					"invalid_sequence",
					`"${key}" is a sequence, whose number never changes: take it out of "change".`,
				),
			);
		}
		if (per === undefined) continue;
		const invalid = (message: string, names?: readonly string[]): void => {
			issues.push(
				issue(
					[...at, "per"],
					"invalid_sequence",
					message,
					...(names === undefined ? [] : [{ name: per, among: names }]),
				),
			);
		};
		const counted = Object.hasOwn(fields, per) ? fields[per] : undefined;
		if (counted === undefined) {
			invalid(
				`"${key}" is counted per "${per}", which is not a field of "${decl.name}"${identityKeysOf(decl.spec).includes(per) ? " but part of its identity" : ""}.`,
				Object.keys(fields).filter((name) => name !== key),
			);
			continue;
		}
		const entity =
			counted.kind === "type" &&
			counted.list === undefined &&
			scope.decls.get(counted.type)?.kind === "entity";
		if (
			counted.kind === "sequence" ||
			isOptional(counted, scope) ||
			!(entity || holdsTextOrNumber(counted, scope))
		) {
			invalid(
				`"${key}" is counted per "${per}", which must be a required field holding a text, a number or an entity.`,
			);
		} else if (change.includes(per)) {
			invalid(
				`"${key}" is counted per "${per}", which then never changes: take "${per}" out of "change".`,
			);
		} else if (sensitive.includes(per) || flagOf(counted, "sensitive", scope)) {
			invalid(
				`"${key}" is counted per "${per}", which is sensitive: the store would keep its value with the counter.`,
			);
		}
	}
}

/**
 * Checks that no sequence of `entity` is unique over a repository where its
 * numbers repeat: they are counted `per` a key that is not its scope.
 */
export function checkRepositorySequences(
	decl: Decl,
	entity: Decl | undefined,
	issues: SpecIssue[],
): void {
	if (entity === undefined) return;
	const unique = stringsIn(entity.spec.unique);
	const scopeKey = isObject(decl.spec.scope) ? decl.spec.scope.key : undefined;
	for (const [key, { per }] of sequenceFieldsOf(fieldsOfDecl(entity))) {
		if (!unique.includes(key) || per === undefined || per === scopeKey) {
			continue;
		}
		issues.push(
			issue(
				["entities", entity.name, "unique", unique.indexOf(key)],
				"invalid_sequence",
				`"${key}" is counted per "${per}", so two "${entity.name}" of "${decl.name}" may hold the same number: take it out of "unique".`,
			),
		);
	}
}

/**
 * Why the options of a standard use case of `entity` are refused, by option:
 * they give a sequence a value, which only the repository does.
 */
export function sequencesGivenBy(
	entity: Decl | undefined,
	options: Readonly<Record<string, unknown>>,
): [string, string][] {
	const keys = entity === undefined ? [] : sequenceKeysOf(entity);
	if (keys.length === 0) return [];
	const { computed, values, set, owner } = options;
	const given: Record<string, readonly string[]> = {
		computed: stringsIn(computed),
		values: isObject(values) ? Object.keys(values) : [],
		set: isObject(set) ? Object.keys(set) : [],
		owner: stringsIn([isObject(owner) ? owner.key : undefined]),
	};
	return Object.entries(given).flatMap(([option, names]) =>
		names
			.filter((name) => keys.includes(name))
			.map((name): [string, string] => [
				option,
				`"${name}" is a sequence, whose number the repository assigns: "${option}" cannot give it.`,
			]),
	);
}
