import { identityKeysOf } from "./catalog";
import { maskedKeysOf } from "./encrypted";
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
	const sensitive = maskedKeysOf(decl.spec);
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
 * What `repository` writes through: a key of `providers`, or the provider of
 * the application; `undefined` for one made in place, which is its own.
 */
function storeOf(
	repository: Decl,
	given: unknown,
	scope: Scope,
): string | undefined {
	const provider = repository.spec.provider ?? given;
	if (typeof provider === "string" && scope.providerKeys.has(provider)) {
		return `key ${provider}`;
	}
	return repository.spec.provider === undefined ? "application" : undefined;
}

/**
 * Checks that the repositories that create one entity over one provider,
 * inherited ones included, count its sequences by the same keys, as
 * `applicationOf` does: with a `scope` in one alone, or two of them, each has
 * counters of its own and a number may repeat.
 */
export function checkSharedCounters(
	input: Readonly<Record<string, unknown>>,
	scope: Scope,
	issues: SpecIssue[],
): void {
	const before: { decl: Decl; key: string | undefined; store: string }[] = [];
	for (const decl of scope.decls.values()) {
		if (decl.kind !== "repository") continue;
		const { actions, entity: name } = decl.spec;
		const entity = typeof name === "string" ? scope.decls.get(name) : undefined;
		const store = storeOf(decl, input.provider, scope);
		if (
			entity?.kind !== "entity" ||
			store === undefined ||
			(actions !== undefined && !stringsIn(actions).includes("create"))
		) {
			continue;
		}
		const sequences = sequenceFieldsOf(fieldsOfDecl(entity) ?? {});
		if (sequences.length === 0) continue;
		const given = isObject(decl.spec.scope) ? decl.spec.scope.key : undefined;
		const key = typeof given === "string" ? given : undefined;
		for (const other of before) {
			if (
				other.decl.spec.entity !== name ||
				other.store !== store ||
				other.key === key
			) {
				continue;
			}
			const alone = key === undefined || other.key === undefined;
			const single = key ?? other.key;
			const apart = sequences.find(([, { per }]) => !alone || per !== single);
			if (apart === undefined) continue;
			// Reported in this spec: at the repository it declares, or at the
			// spec it takes the later one from.
			const own = [decl, other.decl].find(({ via }) => via === undefined);
			const refs = Array.isArray(input.extends) ? input.extends : [];
			issues.push(
				issue(
					own === undefined
						? ["extends", Math.max(0, refs.indexOf(decl.via))]
						: ["repositories", own.name],
					"invalid_sequence",
					`"${other.decl.name}" and "${decl.name}" create "${entity.name}" with other scopes (${other.key ?? "none"}, ${key ?? "none"}), so each counts "${apart[0]}" apart and a number may repeat: ${alone ? `count it per the key of the scope, { "sequence": { "per": "${single}" } }, or ` : ""}give both the same scope, or leave "create" to one of them.`,
				),
			);
			break;
		}
		before.push({ decl, key, store });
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
