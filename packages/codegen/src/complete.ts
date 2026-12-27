/**
 * The one place where a spec is completed before it is read: what every entry
 * point (`validateSpec`, `specWarnings`, `normalizeSpec`, `generate`, the
 * loader, the CLI and the MCP tools) sees is the spec of `completeSpec`, so
 * they agree. What it finds is told on the spec the author wrote: a derived
 * value is not in their file.
 */
import { deriveSpec } from "./derive";
import { formulaWarningsOf } from "./formulas";
import { isObject } from "./spec/field";
import type {
	CodegenOptions,
	DerivedValue,
	ResolvedSpec,
	Spec,
	SpecFix,
	SpecIssue,
} from "./spec/types";
import { warningsOf } from "./spec-warnings";

type Path = readonly (string | number)[];
type Extended = Readonly<Record<string, ResolvedSpec>>;

/** A spec as it was given, and the one every reader works on. */
export interface CompleteSpec {
	/** The spec as it was given. */
	readonly raw: unknown;
	/** With what it leaves out filled in: `raw` itself when that is nothing. */
	readonly spec: unknown;
	/** The specs it extends, each completed. */
	readonly extended: Extended;
	readonly derived: readonly DerivedValue[];
	readonly notes: readonly SpecIssue[];
}

/**
 * The specs `extended` holds, each completed after those it extends. One
 * with nothing to fill in is the same object, and one reached twice is
 * completed once, since declarations are told apart by identity.
 */
function completeExtended(
	extended: Extended,
	options: CodegenOptions,
	done: Map<ResolvedSpec, ResolvedSpec>,
): Extended {
	if (!isObject(extended)) return {};
	const complete = Object.entries(extended).map(
		([ref, resolved]): [string, ResolvedSpec] => [
			ref,
			completeResolved(resolved, options, done),
		],
	);
	return complete.some(([ref, resolved]) => resolved !== extended[ref])
		? Object.fromEntries(complete)
		: extended;
}

function completeResolved(
	resolved: ResolvedSpec,
	options: CodegenOptions,
	done: Map<ResolvedSpec, ResolvedSpec>,
): ResolvedSpec {
	if (!isObject(resolved)) return resolved;
	const known = done.get(resolved);
	if (known !== undefined) return known;
	// One that reaches itself is left as it is; the loader refuses it.
	done.set(resolved, resolved);
	const inherited = completeExtended(resolved.extends ?? {}, options, done);
	const { spec } = deriveSpec(resolved.spec, inherited, options);
	const same =
		spec === resolved.spec &&
		(resolved.extends === undefined || inherited === resolved.extends);
	const complete = same
		? resolved
		: {
				spec,
				...(resolved.extends === undefined ? {} : { extends: inherited }),
			};
	done.set(resolved, complete);
	return complete;
}

/** `raw` and what it extends, completed. Never throws; a complete spec comes back as it is. */
export function completeSpec(
	raw: unknown,
	extended: Extended = {},
	options: CodegenOptions = {},
): CompleteSpec {
	let inherited = extended;
	try {
		inherited = completeExtended(extended, options, new Map());
	} catch {
		// What cannot be read stays as it was, for the validator to report.
	}
	const { spec, derived, notes } = deriveSpec(raw as Spec, inherited, options);
	return { raw, spec, extended: inherited, derived, notes };
}

// ------------------------------------------------- what is told to the author

const startsWith = (path: Path, prefix: Path): boolean =>
	path.length >= prefix.length &&
	prefix.every((segment, index) => segment === path[index]);

const valueAt = (value: unknown, path: Path): unknown =>
	path.reduce<unknown>(
		(node, key) =>
			typeof node === "object" && node !== null && Object.hasOwn(node, key)
				? (node as Record<string | number, unknown>)[key]
				: undefined,
		value,
	);

/** Whether `value` holds `name` as a key, a text or the end of a path (`posts.findBySlug`). */
function mentions(value: unknown, name: string): boolean {
	if (typeof value === "string") {
		return value === name || value.endsWith(`.${name}`);
	}
	if (typeof value !== "object" || value === null) return false;
	return Object.entries(value).some(
		([key, item]) => key === name || mentions(item, name),
	);
}

/** The derived value `path` is in, or the first one under it when the author wrote nothing there. */
function derivedAt(
	{ raw, derived }: CompleteSpec,
	path: Path,
): DerivedValue | undefined {
	let found: DerivedValue | undefined;
	for (const value of derived) {
		if (
			startsWith(path, value.path) &&
			(found === undefined || value.path.length > found.path.length)
		) {
			found = value;
		}
	}
	if (found !== undefined || path.length === 0) return found;
	return valueAt(raw, path) === undefined
		? derived.find((value) => startsWith(value.path, path))
		: undefined;
}

/** The declaration that made the part of `value` at `path`: the one that names it, else the first. */
function sourceOf(
	{ raw, spec }: CompleteSpec,
	value: DerivedValue,
	path: Path,
) {
	const part = valueAt(spec, path);
	const named =
		typeof part === "string"
			? (value.from.find((from) => from.at(-1) === part) ??
				value.from.find((from) => mentions(valueAt(raw, from), part)))
			: undefined;
	return named ?? value.from[0] ?? [];
}

/** How the author takes over a derived value. */
function takeOver({ path, origin }: DerivedValue): string {
	const [collection, name] = path;
	if (origin !== undefined) {
		return `The formula "${origin.formula}" gives "${path.join(".")}".`;
	}
	if (collection === "useCases" || path[2] === "useCases") {
		return `A resource gives "${path.join(".")}": leave it out of its "actions" to declare it yourself.`;
	}
	return collection === "commands"
		? `The command "${name}" is derived from this: to set it yourself, declare it in "commands" and list it in the "commands" of the output.`
		: `"${path.join(".")}" is left out and derived from this: write it to set it yourself.`;
}

/** The segments of a JSON Pointer. */
const segmentsOf = (pointer: string): string[] =>
	pointer
		.split("/")
		.slice(1)
		.map((segment) => segment.replaceAll("~1", "/").replaceAll("~0", "~"));

/**
 * `fix` on the spec as it was given. A name it replaces in a derived value is
 * left out, as deriving again gives the new one; a fix that would do anything
 * else there has nothing to edit.
 */
function fixOnRaw(
	fix: SpecFix,
	derived: readonly DerivedValue[],
): SpecFix | undefined {
	const isDerived = (pointer: string): boolean => {
		const path = segmentsOf(pointer);
		return derived.some((value) =>
			startsWith(
				path,
				value.path.map((segment) => String(segment)),
			),
		);
	};
	const ops = fix.ops.filter(
		(op) => op.op !== "replace" || !isDerived(op.path),
	);
	if (
		ops.length === 0 ||
		ops.some((op) => isDerived(op.path) || ("from" in op && isDerived(op.from)))
	) {
		return undefined;
	}
	return ops.length === fix.ops.length ? fix : { ...fix, ops };
}

/**
 * `issues`, found in the complete spec, on the one the author wrote: each
 * path under a derived value becomes that of the declaration it came from,
 * and a fix edits only what is written.
 */
export function issuesOnRaw(
	issues: readonly SpecIssue[],
	complete: CompleteSpec,
): SpecIssue[] {
	if (complete.derived.length === 0) return [...issues];
	const told = new Map<string, SpecIssue>();
	for (const { fix, ...issue } of issues) {
		const value = derivedAt(complete, issue.path);
		const kept = fix && fixOnRaw(fix, complete.derived);
		const found: SpecIssue = {
			...issue,
			...(value === undefined
				? {}
				: {
						path: sourceOf(complete, value, issue.path),
						message: `${issue.message} ${takeOver(value)}`,
					}),
			...(kept ? { fix: kept } : {}),
		};
		const key = JSON.stringify([found.path, found.code, found.message]);
		if (!told.has(key)) told.set(key, found);
	}
	return [...told.values()];
}

/** The warnings of a complete spec, on the one the author wrote. */
export const warningsOfComplete = (complete: CompleteSpec): SpecIssue[] => [
	...issuesOnRaw(warningsOf(complete.spec, complete.extended), complete),
	...formulaWarnings(complete),
];

/** `formula_not_served`; none for a spec that cannot be read. */
function formulaWarnings({ spec, extended }: CompleteSpec): SpecIssue[] {
	try {
		return formulaWarningsOf(spec, extended);
	} catch {
		return [];
	}
}

/**
 * The warnings of `input`, never throwing. The rules: `tenant_from_header`,
 * an operation whose tenant the client chooses by a header;
 * `formula_not_served`, an entity whose formulas have use cases that no
 * command serves; `login_without_refresh_token`, a `login` whose `token` has no `refresh`
 * beside a `refresh` of the same entity; `previous_name_in_use`, an entity
 * with a name another one of its provider lists in `previousNames`;
 * `auth_check_without_find_by_id`, an
 * `auth.check` whose repository has no `findById` or is not declared;
 * `team_without_keys`, an output that takes the API keys and the members of a
 * team that does not end the keys of who leaves; `team_without_authentication`,
 * an `auth.team` with no `auth.jwt`; `team_invite_without_limits`, a
 * `teamInvite` with no `limits`; `team_scope_without_role`, a scope asked for
 * in a team that no role has; `team_roles_not_read`, a sink that gives no
 * member the scopes of their role; `verified_without_accounts`, a sink that
 * serves an `access.verified` and does not say who has a verified email;
 * `holds_without_caller`, one whose steps ask for a scope of the caller
 * while its access is absent or public; `unknown_handled_exception`, a name
 * in the `on` of the `catch` of a `try` that no known exception has;
 * `json_in_where`, a `json` that is a whole condition of a query, or that may
 * not fit the key it is compared with; and
 * `read_then_write_without_transaction`: a use case of steps that checks a
 * value a `find` read (with an `ensure` other than `exists` or `absent`,
 * and not an `equals` or `notEquals` against `$context`, an owner check)
 * and then writes, held by a command without `transaction: true`, where two
 * concurrent calls can both pass the check. It follows a `call` to a use
 * case of steps or a standard one, not into code nor a `run` function. Its path is the operation of
 * the command, `commands.<Name>.useCases.<operation>`, or the use case when
 * the command is derived (see `deriveSpec`, whose `notes` are apart).
 */
export function specWarnings(
	input: unknown,
	extended: Extended = {},
	options: CodegenOptions = {},
): SpecIssue[] {
	return warningsOfComplete(completeSpec(input, extended, options));
}
