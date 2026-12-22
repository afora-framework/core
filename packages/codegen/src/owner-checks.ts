import { everyStepOf } from "./nested-steps";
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

/** The row a use case reaches, and what says who calls. */
export interface Checked {
	/** The references that hold the row, or what it was found by. */
	readonly row: ReadonlySet<string>;
	/** The key of the row that holds its owner. */
	readonly key: string;
	/** Whether the context key says who the caller is, and not only their tenant. */
	readonly callerKey: (key: string) => boolean;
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
 * Whether the steps of `useCase` compare the row with the caller: a condition
 * (`ensure`, `when` or `cases`) with something of both in one comparison, or
 * code that is given both. A value a step gives carries what the step was
 * given, so a membership found by the row and the caller counts once it is
 * checked; one that nothing checks does not, nor does a caller or a tenant on
 * its own. What an `equals` holds equal to the row is as the row.
 */
export function comparesCaller(
	useCase: Decl,
	scope: Scope,
	{ row, key, callerKey, callerInputs }: Checked,
	seen: ReadonlySet<string> = new Set(),
): boolean {
	if (seen.has(useCase.name)) return false;
	const { spec } = useCase;
	const within = new Set([...seen, useCase.name]);
	const dependencies = isObject(spec.dependencies) ? spec.dependencies : {};
	const steps = everyStepOf(spec.implementation).map(({ step }) => step);
	const ofRow = new Set(row);
	const ofCaller = new Set([...callerInputs].map((name) => `$input.${name}`));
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
	const both = (value: unknown) => {
		const references = referencesOf(value);
		return references.some(isRow) && references.some(isCaller);
	};

	// What each name holds, until nothing changes: a step may tie an earlier one.
	const checks = steps.flatMap(checksOf);
	for (let size = -1; size !== ofRow.size + ofCaller.size; ) {
		size = ofRow.size + ofCaller.size;
		for (const step of steps) {
			const read = referencesOf(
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
		for (const { value, equal } of checks) {
			const references = equal ? referencesOf(value) : [];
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
			({ value }) =>
				both(value) ||
				// The owner itself, whatever the context key is called.
				(referencesOf(value).some((reference) => owner.has(reference)) &&
					referencesOf(value).some((reference) =>
						reference.startsWith("$context."),
					)),
		) ||
		steps.some((step) => {
			// `holds` asks for a scope of the caller.
			if (step.ensure === "holds") return true;
			if (step.run !== undefined) return both(step.args);
			if (typeof step.call !== "string") return false;
			const called = scope.decls.get(String(dependencies[step.call]));
			// A service is code.
			if (called?.kind !== "useCase") return both(step.input);
			const given = isObject(step.input) ? Object.entries(step.input) : [];
			const inputs = (holds: (reference: string) => boolean) =>
				given
					.filter(([, value]) => referencesOf(value).some(holds))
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
			return comparesCaller(
				called,
				scope,
				{
					row: new Set(rows.map((name) => `$input.${name}`)),
					key,
					callerKey,
					callerInputs: new Set(inputs(isCaller)),
				},
				within,
			);
		})
	);
}
