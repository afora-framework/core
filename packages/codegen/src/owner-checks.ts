import { changedKeysOf, type Declared, type WrittenKey } from "./changed-keys";
import { ensuredErrorOf, everyStepOf, outcomeOfTry } from "./nested-steps";
import type { Decl, Scope } from "./scope";
import { isObject } from "./spec/field";
import { isGeneric, isImported } from "./use-case";

type Json = Record<string, unknown>;

/**
 * The fields of a step that hold no value it reads: its nested lists, whose
 * steps are read on their own, and what it throws.
 */
const NOT_READ: ReadonlySet<string> = new Set([
	"steps",
	"try",
	"of",
	"present",
	"absent",
	"default",
	"details",
	"error",
	"catch",
	"retry",
]);

/** `$input.id` and `$context.userId` by their key, any other reference by the name it starts with. */
function rootOf(reference: string): string {
	const [name = "", key] = reference.split(".");
	return (name === "$input" || name === "$context") && key !== undefined
		? `${name}.${key}`
		: name;
}

/** The references in `value`, at any depth, as they are written. */
export function referencesOf(value: unknown): string[] {
	if (typeof value === "string") return value.startsWith("$") ? [value] : [];
	if (Array.isArray(value)) return value.flatMap(referencesOf);
	if (!isObject(value) || Object.hasOwn(value, "literal")) return [];
	return Object.values(value).flatMap(referencesOf);
}

type Path = readonly (string | number)[];
type PlacedStep = ReturnType<typeof everyStepOf>[number];

/** Whether `path` is in the list of the `try` at `tried`. */
const isTriedAt = (tried: Path, path: Path): boolean =>
	path[tried.length] === "try" && tried.every((key, at) => path[at] === key);

/**
 * Whether what `placed` checks also holds the steps that reach the row: not
 * when it is in a `try` whose `catch` goes on after its error, unless the row
 * is reached in the list of that `try` too, which ends with the check.
 */
function isGuard(
	{ step, path }: PlacedStep,
	steps: readonly PlacedStep[],
	reachedAt: Path | undefined,
): boolean {
	const error = ensuredErrorOf(step);
	// The innermost first: an entry that ends the use case leaves nothing to the others.
	const around = steps
		.filter(
			(held) => Object.hasOwn(held.step, "try") && isTriedAt(held.path, path),
		)
		.sort((a, b) => b.path.length - a.path.length);
	for (const tried of around) {
		const outcome = outcomeOfTry(tried.step, error);
		if (outcome === "returns") return true;
		if (outcome === "goes on") {
			return reachedAt !== undefined && isTriedAt(tried.path, reachedAt);
		}
	}
	return true;
}

/** The row a use case reaches, and what says who calls. */
export interface Checked {
	/** The references that hold the row, or what it was found by. */
	readonly row: ReadonlySet<string>;
	/** The key of the row that holds its owner. */
	readonly key: string;
	/** Whether the context key says who the caller is, and not only their tenant. */
	readonly callerKey: (key: string) => boolean;
	/** The use case an output serves, whose context `callerKey` is of; none for that one. */
	readonly caller?: string;
	/** Where the step that reaches the row is; none for a row given to the use case. */
	readonly at?: Path;
	/** The input keys that hold the caller, as `access.owner` checks. */
	readonly callerInputs: ReadonlySet<string>;
}

/** Each comparison of a condition on its own, and whether the condition needs it to hold. */
function comparisonsOf(
	condition: unknown,
	needed: boolean,
): { readonly value: unknown; readonly equal: boolean }[] {
	if (!isObject(condition)) return [{ value: condition, equal: false }];
	return Object.entries(condition).flatMap(([operator, value]) => {
		if (operator === "and" && Array.isArray(value)) {
			return value.flatMap((item) => comparisonsOf(item, needed));
		}
		if (operator === "or" && Array.isArray(value)) {
			return value.flatMap((item) => comparisonsOf(item, false));
		}
		if (operator === "not") return comparisonsOf(value, false);
		return [{ value, equal: needed && operator === "eq" }];
	});
}

/** What a step compares or tests, one entry per comparison. */
function checksOf(step: Json): { value: unknown; equal: boolean }[] {
	const { ensure, value, other, when, cases } = step;
	return [
		...(when === undefined ? [] : comparisonsOf(when, false)),
		...(cases === undefined ? [] : [{ value: cases, equal: false }]),
		...(typeof ensure === "string"
			? [{ value: [value, other], equal: ensure === "equals" }]
			: ensure === undefined
				? []
				: comparisonsOf(ensure, true)),
	];
}

/**
 * How many use cases are read for the notes of one spec. A use case is read
 * again for each way it is called; past this, a check is taken as missing.
 */
const MAX_READ = 5_000;

/** What was read of a spec: its declarations, and whether each use case checks its caller, by how it was called. */
interface ReadScope {
	readonly declared: Declared;
	readonly checks: Map<string, boolean>;
}
const READ = new WeakMap<Scope, ReadScope>();

function readOf(scope: Scope): ReadScope {
	const known = READ.get(scope);
	if (known !== undefined) return known;
	const read: ReadScope = {
		declared: (name) => scope.decls.get(name)?.spec,
		checks: new Map(),
	};
	READ.set(scope, read);
	return read;
}

/**
 * Whether the steps of `useCase` compare the row with the caller: a condition
 * (`ensure`, `when` or `cases`) with something of both in one comparison, or
 * code that is given both. A value a step gives carries what the step was
 * given, so a membership found by the row and the caller counts once it is
 * checked; one that nothing checks does not, nor does a caller or a tenant on
 * its own. What an `equals` holds equal to the row is as the row. A key an
 * earlier step set is no longer what the row held, so nothing it is in counts.
 */
export const comparesCaller = (
	useCase: Decl,
	scope: Scope,
	checked: Checked,
): boolean => comparesIn(useCase, scope, checked, []);

/**
 * `comparesCaller` for a use case that is called after `written` was. One
 * that calls itself, which no valid spec has, checks nothing.
 */
function comparesCalled(
	useCase: Decl,
	scope: Scope,
	checked: Checked,
	written: readonly WrittenKey[],
): boolean {
	const { checks } = readOf(scope);
	const places = new Set(written.map(({ to, at }) => JSON.stringify([to, at])));
	const id = JSON.stringify([
		useCase.name,
		checked.key,
		[...checked.row].sort(),
		[...checked.callerInputs].sort(),
		[...places].sort(),
		checked.caller,
	]);
	const known = checks.get(id);
	if (known !== undefined) return known;
	if (checks.size >= MAX_READ) return false;
	checks.set(id, false);
	const compares = comparesIn(useCase, scope, checked, written);
	checks.set(id, compares);
	return compares;
}

function comparesIn(
	useCase: Decl,
	scope: Scope,
	{ row, key, at, caller, callerKey, callerInputs }: Checked,
	written: readonly WrittenKey[],
): boolean {
	const { spec } = useCase;
	const dependencies = isObject(spec.dependencies) ? spec.dependencies : {};
	const placed = everyStepOf(spec.implementation);
	const steps = placed.map(({ step }) => step);
	const guards = placed
		.filter((held) => isGuard(held, placed, at))
		.map(({ step }) => step);
	const ofRow = new Set(row);
	const ofCaller = new Set([...callerInputs].map((name) => `$input.${name}`));
	const changed = changedKeysOf(spec, readOf(scope).declared, written);
	/** The references of `step` in `value` that still hold what was found. */
	const readBy = (step: Json, value: unknown) =>
		referencesOf(value).flatMap((reference) => {
			const set = changed(step, reference);
			const others = set.filter(({ built }) => !built);
			if (!reference.includes(".")) {
				return others.some(({ at }) => at.at(-1) === key) ? [] : [reference];
			}
			if (others.length > 0) return [];
			// A key of a built value holds what the build was given.
			return set.length === 0
				? [reference]
				: set.flatMap((change) => referencesOf(change.value));
		});
	const isRow = (reference: string) =>
		ofRow.has(rootOf(reference)) ||
		(reference === "$input" &&
			[...ofRow].some((name) => name.startsWith("$input.")));
	const isCaller = (reference: string) => {
		const [name, held] = reference.split(".");
		if (name === "$context") return held === undefined || callerKey(held);
		return (
			ofCaller.has(rootOf(reference)) ||
			(reference === "$input" && callerInputs.size > 0)
		);
	};
	const both = (step: Json, value: unknown) => {
		const references = readBy(step, value);
		return references.some(isRow) && references.some(isCaller);
	};

	// What each name holds, until nothing changes: a step may tie an earlier one.
	const checks = guards.flatMap((step) =>
		checksOf(step).map((check) => ({ ...check, step })),
	);
	for (let size = -1; size !== ofRow.size + ofCaller.size; ) {
		size = ofRow.size + ofCaller.size;
		for (const step of steps) {
			const read = readBy(
				step,
				Object.entries(step)
					.filter(([field]) => !NOT_READ.has(field) && field !== "when")
					.map(([, value]) => value),
			);
			for (const name of [step.as, step.item]) {
				if (typeof name !== "string") continue;
				if (read.some(isRow)) ofRow.add(`$${name}`);
				if (read.some(isCaller)) ofCaller.add(`$${name}`);
			}
		}
		for (const { step, value, equal } of checks) {
			const references = equal ? readBy(step, value) : [];
			if (!references.some(isRow)) continue;
			for (const reference of references) ofRow.add(rootOf(reference));
		}
	}

	// A find with `include` gives the row as `entity`, beside its children.
	const owner = new Set(
		[...row].flatMap((name) => [`${name}.${key}`, `${name}.entity.${key}`]),
	);
	return (
		checks.some(
			({ step, value }) =>
				both(step, value) ||
				// The owner itself, whatever the context key is called.
				(readBy(step, value).some((reference) => owner.has(reference)) &&
					referencesOf(value).some((reference) =>
						reference.startsWith("$context."),
					)),
		) ||
		guards.some((step) => {
			// `holds` asks for a scope of the caller.
			if (step.ensure === "holds") return true;
			// Code, which may compare what it is given.
			if (step.run !== undefined || step.service !== undefined) {
				return both(step, step.args);
			}
			if (typeof step.call !== "string") return false;
			const called = scope.decls.get(String(dependencies[step.call]));
			// A service is code.
			if (called?.kind !== "useCase") return both(step, step.input);
			const given = isObject(step.input) ? Object.entries(step.input) : [];
			const inputs = (holds: (reference: string) => boolean) =>
				given
					.filter(([, value]) => readBy(step, value).some(holds))
					.map(([name]) => name);
			const rows = inputs(isRow);
			if (rows.length === 0) return false;
			// Code has the context of the call.
			if (isImported(called.spec)) return true;
			if (isGeneric(called.spec)) {
				const { options } = called.spec;
				return (
					isObject(options) &&
					(options.owner !== undefined || options.before !== undefined)
				);
			}
			return comparesCalled(
				called,
				scope,
				{
					row: new Set(rows.map((name) => `$input.${name}`)),
					key,
					caller: caller ?? useCase.name,
					callerKey,
					callerInputs: new Set(inputs(isCaller)),
				},
				changed.written(step),
			);
		})
	);
}
