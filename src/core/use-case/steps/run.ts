import { isRecordClass } from "../../blueprint/record-field";
import type { AnyBlueprint } from "../../blueprint/types/blueprint.interface";
import type { Issue } from "../../parse/types/parse.interface";
import { sameValue } from "../../repository/query";
import { InvalidUseCaseStep } from "../exceptions";
import { invalidValue } from "../use-case";
import { orderPathOf, sensitiveOrder } from "./order";
import { followPath, type ParsedReference, resolveValue } from "./references";

type Step = Readonly<Record<string, unknown>>;
type Method = (...args: unknown[]) => unknown;

/** What the interpreter reads of the use case it runs for. */
interface Host {
	readonly input: unknown;
	readonly context: unknown;
	readonly constructor: {
		readonly useCaseName: string;
		readonly dependencies?: Readonly<Record<string, unknown>>;
		readonly steps?: readonly Step[];
	};
}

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

/**
 * The `execute` of a use case declared with `steps`: runs them in order, each
 * awaited, over the dependencies `execute` resolved, so that scope, events and
 * trace frames work as in a hand-written `execute`. The wrapper of the
 * constructor validates the response `return` gives.
 */
export async function executeSteps(
	this: Host,
	dependencies: Readonly<Record<string, unknown>> = {},
): Promise<unknown> {
	const { useCaseName, steps = [] } = this.constructor;
	const named = new Map<string, unknown>();
	const lookup = ({ root, path }: ParsedReference): unknown => {
		if (root === "input") return followPath(this.input, path);
		if (root === "context") return followPath(this.context, path);
		if (root === "env")
			return followPath(dependencies[path[0] as string], path.slice(1));
		return followPath(named.get(root), path);
	};
	const value = (raw: unknown): unknown => resolveValue(raw, lookup);

	for (const [index, step] of steps.entries()) {
		const invalid = (
			reason: string,
			code = "invalid_target",
			issues?: readonly Issue[],
		): never => {
			throw new InvalidUseCaseStep({
				source: useCaseName,
				details: { index, reason, code, ...(issues ? { issues } : {}) },
			});
		};
		const list = (raw: unknown): unknown[] => {
			if (raw === undefined) return [];
			const resolved = value(raw);
			if (!Array.isArray(resolved)) invalid("args must resolve to a list.");
			return resolved as unknown[];
		};
		const bind = (result: unknown): void => {
			if (typeof step.as === "string") named.set(step.as, result);
		};
		const target = (field: string): Record<string, unknown> => {
			const resolved = value(step[field]);
			if (!isRecordInstance(resolved)) {
				invalid(`${field} must reference a record or entity.`);
			}
			return resolved as Record<string, unknown>;
		};

		if (Object.hasOwn(step, "return")) return value(step.return);

		if (Object.hasOwn(step, "find")) {
			const [repository, action] = (step.find as string).split(".") as [
				string,
				string,
			];
			const methods = dependencies[repository] as Record<string, Method>;
			const args = list(step.args);
			const ordered = sensitiveOrder(
				this.constructor.dependencies?.[repository],
				args[0],
				action,
			);
			if (ordered !== undefined) {
				invalidValue(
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
			bind(await (methods[action] as Method).call(methods, ...args));
		} else if (Object.hasOwn(step, "ensure")) {
			const subject = value(step.value);
			let passed: boolean;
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
					...(step.details === undefined
						? {}
						: { details: value(step.details) }),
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
		} else if (Object.hasOwn(step, "build")) {
			const Built = step.build as new (values: unknown) => object;
			bind(new Built(value(step.values)));
		} else if (Object.hasOwn(step, "change")) {
			const record = target("change");
			const namespace = record.change as Record<string, Method> | undefined;
			const key = step.key as string;
			if (
				typeof namespace !== "object" ||
				namespace === null ||
				typeof namespace[key] !== "function"
			) {
				invalid(`"${key}" is not a change key of the record.`);
			}
			const changed = value(step.value);
			if (step.ifPresent !== true || changed !== undefined) {
				await (namespace as Record<string, Method>)[key]?.(changed);
			}
			bind(record);
		} else if (Object.hasOwn(step, "invoke")) {
			const record = target("invoke");
			const method = step.method as string;
			if (
				FORBIDDEN_METHODS.has(method) ||
				typeof record[method] !== "function"
			) {
				invalid(`"${method}" is not a public method of the record.`);
			}
			bind(await (record[method] as Method).apply(record, list(step.args)));
		} else if (Object.hasOwn(step, "call")) {
			const child = dependencies[step.call as string] as Method;
			bind(await child(value(step.input)));
		} else if (Object.hasOwn(step, "run")) {
			const fn = step.fn as Method;
			const args = list(step.args);
			bind(
				await fn(
					...(step.params === undefined
						? args
						: parsedArgs(step.params as AnyBlueprint, args, invalid)),
					{ context: this.context, dependencies },
				),
			);
		} else {
			// create, update, delete or restore
			const action = ["create", "update", "delete", "restore"].find((kind) =>
				Object.hasOwn(step, kind),
			) as string;
			const methods = dependencies[step[action] as string] as Record<
				string,
				Method
			>;
			bind(await (methods[action] as Method).call(methods, value(step.value)));
		}
	}
	return undefined;
}

/** The steps a use case class interprets; `undefined` when its `execute` is hand-written. */
export function interpretedStepsOf(
	UseCase: unknown,
): readonly Readonly<Record<string, unknown>>[] | undefined {
	const Declared = UseCase as {
		readonly prototype: { readonly execute: unknown };
		readonly steps?: readonly Step[];
	};
	return Declared.prototype.execute === executeSteps
		? Declared.steps
		: undefined;
}
