import { fieldOf } from "../../blueprint/callable";
import { isRecordClass, recordFieldOf } from "../../blueprint/record-field";
import type {
	AnyBlueprint,
	BlueprintField,
} from "../../blueprint/types/blueprint.interface";
import type { JobEnqueueOptions } from "../../delivery/job";
import type { Issue, ParseResult } from "../../parse/types/parse.interface";
import { sameValue } from "../../repository/query";
import { isCallerReader } from "../caller";
import { InvalidUseCaseStep } from "../exceptions";
import type { Principal } from "../types/access.interface";
import { invalidUseCaseValue } from "../use-case";
import { runChange } from "./change";
import { evaluateExpression, pointerOf } from "./expression";
import type { StepHost } from "./host";
import { includeOptionsOf, lacksIncludes } from "./includes";
import { isStepOf } from "./kind";
import type { StepOutput, StepPosition } from "./list";
import { manyKindOf, runManyStep } from "./many";
import { orderPathOf, sensitiveOrder } from "./order";
import { runPatchStep } from "./patch";
import type { StepExpression } from "./types/expression.interface";
import { resolvedArgs, type WhereResolver } from "./where";

/** A step as `useCaseOf` checked it. */
export type Step = Readonly<Record<string, unknown>>;
type Method = (...args: unknown[]) => unknown;

/** The members no `invoke` may call: the ones a record keeps protected, and those of every object. */
const FORBIDDEN_METHODS = new Set([
	"set",
	"emit",
	"constructor",
	"__proto__",
	"hasOwnProperty",
	"isPrototypeOf",
	"propertyIsEnumerable",
	"toLocaleString",
	"valueOf",
	"__defineGetter__",
	"__defineSetter__",
	"__lookupGetter__",
	"__lookupSetter__",
]);

type Ordering = "lessThan" | "atMost" | "atLeast" | "greaterThan";

/** Whether an ordering `ensure` passes, from the sign of `value - other`. */
const ORDERINGS: { readonly [Kind in Ordering]: (sign: number) => boolean } = {
	lessThan: (sign) => sign < 0,
	atMost: (sign) => sign <= 0,
	atLeast: (sign) => sign >= 0,
	greaterThan: (sign) => sign > 0,
};

/** The point in order of an operand: a finite number, or the time of a valid `Date`. */
function orderOf(operand: unknown): number | undefined {
	if (typeof operand === "number") {
		return Number.isFinite(operand) ? operand : undefined;
	}
	if (operand instanceof Date) {
		const time = operand.getTime();
		return Number.isNaN(time) ? undefined : time;
	}
	return undefined;
}

/** The sign of `value - other`, or `undefined` when they are not two numbers or two `Date`s. */
function compared(value: unknown, other: unknown): number | undefined {
	if (value instanceof Date !== other instanceof Date) return undefined;
	const left = orderOf(value);
	const right = orderOf(other);
	if (left === undefined || right === undefined) return undefined;
	return Math.sign(left - right);
}

function isRecordInstance(value: unknown): value is Record<string, unknown> {
	return (
		typeof value === "object" &&
		value !== null &&
		isRecordClass((value as { constructor?: unknown }).constructor)
	);
}

/**
 * The `args` of a `run` checked by its `params`: each against the key of the
 * blueprint at its position, given to the function as the keys handled them.
 */
function parsedArgs(
	params: AnyBlueprint,
	args: readonly unknown[],
	invalid: (reason: string, code: string, issues?: readonly Issue[]) => never,
): unknown[] {
	const keys = Object.keys(params.properties);
	if (args.length !== keys.length) {
		invalid(
			`run.params declares ${keys.length} parameter(s), args gave ${args.length}.`,
			"invalid_args",
		);
	}
	const result = params.safeParse(
		Object.fromEntries(keys.map((key, at) => [key, args[at]])),
	);
	if (result.issues) {
		const [first] = result.issues;
		const more =
			result.issues.length > 1 ? ` (and ${result.issues.length - 1} more)` : "";
		return invalid(
			`the argument "${first?.path.join(".")}" ${first?.message}${more}.`,
			"invalid_args",
			result.issues,
		);
	}
	const value = result.value as Record<string, unknown>;
	return keys.map((key) => value[key]);
}

interface ParsedField {
	safeParse(value: unknown): ParseResult<unknown>;
}

/** What the function of a `run` gave, checked by its `returns` and handled by it. */
function parsedResult(
	returns: unknown,
	given: unknown,
	invalid: (reason: string, code: string, issues?: readonly Issue[]) => never,
): unknown {
	const field = fieldOf(returns as BlueprintField);
	const held = recordFieldOf(field);
	if (held?.optional && given === undefined) return undefined;
	// By the method of the field, so that the steps do not load the parser.
	const parsed = (held?.record ?? (field as ParsedField)).safeParse(given);
	if (parsed.issues === undefined) return parsed.value;
	const { issues } = parsed;
	const [first] = issues;
	const at = first?.path.length ? ` "${first.path.join(".")}"` : "";
	const more = issues.length > 1 ? ` (and ${issues.length - 1} more)` : "";
	return invalid(
		`the result${at} ${first?.message}${more}.`,
		"invalid_result",
		issues,
	);
}

/** Runs `run` so that what it did can be undone, with the names in scope as they were. */
type StepRunner = <Result>(run: () => Promise<Result>) => Promise<Result>;

/** What a step reads while it runs: the same for whatever runs the list. */
export interface StepFrame {
	readonly useCaseName: string;
	readonly context: unknown;
	/** The dependencies as `execute` resolved them. */
	readonly dependencies: Readonly<Record<string, unknown>>;
	/** The dependencies as the use case declares them. */
	readonly declared?: Readonly<Record<string, unknown>> | undefined;
	/** The value of a reference, a literal or a mapping, in the scope of the step. */
	readonly value: (raw: unknown) => unknown;
	/** What an `enqueue` step stores a job with (see `stepHostOf`). */
	readonly enqueue: StepHost["enqueue"] | undefined;
	/** Runs a step that may run again (see `stepHostOf`). */
	readonly attempt?: StepRunner | undefined;
	/** Why no step may run again now, if so (see `stepHostOf`). */
	readonly retryRefusal?: StepHost["retryRefusal"] | undefined;
	/** Runs the list of a `try` (see `stepHostOf`). */
	readonly guarded?: StepRunner | undefined;
	/** Why no list of a `try` can be undone now, if so (see `stepHostOf`). */
	readonly tryRefusal?: StepHost["tryRefusal"] | undefined;
	/** Runs a step in a span, when the call is traced (see `stepHostOf`). */
	readonly trace?: StepHost["trace"];
	/** Whether the caller holds a scope, in the tenant of `access.tenant` when the use case declares it. */
	readonly holds: (scope: unknown) => boolean;
	/** Who calls, for the `run` of a standard use case that reads it (see `readsCaller`). */
	readonly caller?: () => Principal | undefined;
}

/** What throws that the step at `position` of `useCaseName` cannot run, while it runs. */
export function invalidStepOf(
	useCaseName: string,
	[index, ...path]: StepPosition,
): (reason: string, code?: string, issues?: readonly Issue[]) => never {
	return (
		reason: string,
		code = "invalid_target",
		issues?: readonly Issue[],
	): never => {
		throw new InvalidUseCaseStep({
			source: useCaseName,
			details: {
				index,
				reason: path.length > 0 ? `${reason} At ${pointerOf(path)}.` : reason,
				code,
				...(issues ? { issues } : {}),
				...(path.length > 0 ? { pointer: pointerOf(path) } : {}),
			},
		});
	};
}

/**
 * Runs `step`, at `position`, and gives what its `as` binds, in an
 * object: a promise that resolves with a record would call a `then` of it.
 * Every step but `return`, `cases`, `each` and `try`, which say what runs next
 * and belong to `enterStep`.
 */
export async function runStep(
	step: Step,
	position: StepPosition,
	{
		useCaseName,
		context,
		dependencies,
		declared,
		value,
		enqueue,
		holds,
		caller,
	}: StepFrame,
): Promise<StepOutput> {
	const invalid = invalidStepOf(useCaseName, position);
	const list = (raw: unknown): unknown[] => {
		if (raw === undefined) return [];
		const resolved = value(raw);
		if (!Array.isArray(resolved)) invalid("args must resolve to a list.");
		return resolved as unknown[];
	};
	const resolver: WhereResolver = {
		value,
		refuse: (issues) => invalidUseCaseValue(issues, useCaseName, "input"),
	};
	const target = (field: string): Record<string, unknown> => {
		const resolved = value(step[field]);
		if (!isRecordInstance(resolved)) {
			invalid(`${field} must reference a record or entity.`);
		}
		return resolved as Record<string, unknown>;
	};

	if (Object.hasOwn(step, "patch")) {
		return { result: await runPatchStep(step, dependencies, resolver) };
	}
	const many = manyKindOf(step);
	if (many !== undefined) {
		return { result: await runManyStep(many, step, dependencies, resolver) };
	}
	if (Object.hasOwn(step, "find")) {
		const [repository, action] = (step.find as string).split(".") as [
			string,
			string,
		];
		const methods = dependencies[repository] as Record<string, Method>;
		const args = Array.isArray(step.args)
			? resolvedArgs(methods, action, step.args, resolver)
			: list(step.args);
		const ordered = sensitiveOrder(declared?.[repository], args[0], action);
		if (ordered !== undefined) {
			invalidUseCaseValue(
				[
					{
						code: "invalid_type",
						path: orderPathOf(step.args, ordered.index),
						message: "cannot order by a sensitive key",
						source: "orderBy",
					},
				],
				useCaseName,
				"input",
			);
		}
		if (step.include !== undefined) {
			const [query] = args;
			const result = await (methods[action] as Method).call(methods, query, {
				...includeOptionsOf(step.include, dependencies, resolver),
				...(step.lock === true ? { lock: true } : {}),
			});
			if (lacksIncludes(result)) {
				invalid(
					`"${step.find}" gave an entity without its include: what replaces the read gives { entity, ... } too.`,
				);
			}
			return { result };
		}
		return {
			result: await (methods[action] as Method).call(
				methods,
				...args,
				...(step.lock === true ? [{ lock: true }] : []),
			),
		};
	}
	if (Object.hasOwn(step, "ensure")) {
		const subject = value(step.value);
		let passed: boolean;
		// Not a kind but an expression: it holds when it is exactly `true`.
		if (typeof step.ensure === "object")
			passed =
				evaluateExpression(step.ensure as StepExpression, value) === true;
		else
			switch (step.ensure) {
				case "exists":
					passed = subject !== undefined && subject !== null;
					break;
				case "absent":
					passed = subject === undefined || subject === null;
					break;
				case "true":
					passed = subject === true;
					break;
				case "false":
					passed = subject === false;
					break;
				case "holds":
					passed = holds(subject);
					break;
				case "equals":
					passed = sameValue(subject, value(step.other));
					break;
				case "notEquals":
					passed = !sameValue(subject, value(step.other));
					break;
				case "lessThan":
				case "atMost":
				case "atLeast":
				case "greaterThan": {
					const order = compared(subject, value(step.other));
					if (order === undefined) {
						invalid(
							`ensure "${String(step.ensure)}" compares two finite numbers or two Dates.`,
							"invalid_comparison",
						);
					}
					passed = ORDERINGS[step.ensure as Ordering](order as number);
					break;
				}
				default:
					passed = false;
			}
		if (!passed) {
			const Thrown = step.error as new (init: {
				source: string;
				details?: unknown;
				message?: string;
			}) => Error;
			const init = {
				source: useCaseName,
				...(step.details === undefined ? {} : { details: value(step.details) }),
			};
			let raised: Error;
			try {
				raised = new Thrown(init);
			} catch {
				// An exception whose message reads keys from `details` (e.g.
				// `RepositoryEntityNotFound`) still raises itself when `ensure`
				// gave none, rather than turning into an UnexpectedError 500.
				raised = new Thrown({ ...init, message: Thrown.name });
			}
			throw raised;
		}
		return { result: undefined };
	}
	if (Object.hasOwn(step, "build")) {
		const Built = step.build as new (values: unknown) => object;
		return { result: new Built(value(step.values)) };
	}
	if (Object.hasOwn(step, "change")) {
		const record = target("change");
		const changed = await runChange(step, record, value, invalid, (issues) =>
			invalidUseCaseValue(issues, useCaseName, "input"),
		);
		return changed ? { result: record } : { result: record, skipped: true };
	}
	if (Object.hasOwn(step, "invoke")) {
		const record = target("invoke");
		const method = step.method as string;
		if (FORBIDDEN_METHODS.has(method) || typeof record[method] !== "function") {
			invalid(`"${method}" is not a public method of the record.`);
		}
		return {
			result: await (record[method] as Method).apply(record, list(step.args)),
		};
	}
	if (Object.hasOwn(step, "service")) {
		const [key, method] = (step.service as string).split(".") as [
			string,
			string,
		];
		const service = dependencies[key] as Record<string, Method> | undefined;
		const called = service?.[method];
		if (
			typeof called !== "function" ||
			called ===
				(Function.prototype as unknown as Record<string, Method>)[method]
		) {
			invalid(`The service "${key}" has no "${method}" method.`);
		}
		return {
			result: await (called as Method).call(service, ...list(step.args)),
		};
	}
	if (Object.hasOwn(step, "call")) {
		const child = dependencies[step.call as string] as Method;
		return { result: await child(value(step.input)) };
	}
	if (Object.hasOwn(step, "enqueue")) {
		const given = (field: "delay" | "at" | "key"): unknown => {
			if (step[field] === undefined) return undefined;
			const resolved = value(step[field]);
			// A key that is not there would store the job twice.
			if (resolved === undefined || resolved === null || resolved === "") {
				invalid(`enqueue.${field} resolved to nothing.`);
			}
			return resolved;
		};
		const key = given("key");
		const options = {
			delay: given("delay"),
			at: given("at"),
			key: typeof key === "number" ? String(key) : key,
		} as JobEnqueueOptions;
		return {
			result: await (enqueue as StepHost["enqueue"])(
				step.enqueue as string,
				value(step.input),
				options,
			),
		};
	}
	if (Object.hasOwn(step, "run")) {
		const fn = step.fn as Method;
		const args = list(step.args);
		const given = await fn(
			...(step.params === undefined
				? args
				: parsedArgs(step.params as AnyBlueprint, args, invalid)),
			isCallerReader(fn)
				? { context, dependencies, principal: caller?.() }
				: { context, dependencies },
		);
		return {
			result:
				step.returns === undefined
					? given
					: parsedResult(step.returns, given, invalid),
		};
	}
	if (Object.hasOwn(step, "increment")) {
		const methods = dependencies[step.increment as string] as Record<
			string,
			Method
		>;
		return {
			result: await (methods.increment as Method).call(
				methods,
				value(step.id),
				value(step.by),
				step.create === undefined ? undefined : { create: value(step.create) },
			),
		};
	}
	// create, update, delete or restore
	const action = ["create", "update", "delete", "restore"].find((kind) =>
		isStepOf(step, kind),
	) as string;
	const methods = dependencies[step[action] as string] as Record<
		string,
		Method
	>;
	return {
		result: await (methods[action] as Method).call(methods, value(step.value)),
	};
}
