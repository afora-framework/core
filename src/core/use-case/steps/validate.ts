import { isBlueprint } from "../../blueprint/is-blueprint";
import { isBlueprintList } from "../../blueprint/list";
import { isRecordClass, recordFieldOf } from "../../blueprint/record-field";
import type {
	AnyBlueprint,
	AnyRecordClass,
	BlueprintVariants,
} from "../../blueprint/types/blueprint.interface";
import {
	blueprintOfVariant,
	isBlueprintVariant,
} from "../../blueprint/variant";
import { isEnvironment } from "../../environment/environment";
import { isDeclaredException } from "../../exception/exception";
import { missedMultipleOf } from "../../repository/many";
import {
	deltaIssueOf,
	incrementSchemaOf,
	isRepository,
	manySumOf,
} from "../../repository/repository";
import type { AnyRepository } from "../../repository/types/repository.interface";
import { Kind } from "../../symbols/kind";
import { isField } from "../../view/definition";
import { InvalidUseCaseStep } from "../exceptions";
import { isService } from "../service";
import type { AccessDeclaration } from "../types/access.interface";
import type { AnyExceptionClass } from "../use-case";
import { MAX_RETRIES, MAX_RETRY_DELAY } from "./attempts";
import { changeShapeOf, changesFrom, checkChangeKeys } from "./change";
import { checkExpression, type ExpressionPath, pointerOf } from "./expression";
import { includeProblem, includeValues } from "./includes";
import { isStepOf } from "./kind";
import type { StepPosition } from "./list";
import { lockRefusal, locksInArgs } from "./locks";
import { checkManyStep, MANY_SHAPES } from "./many";
import { listsOf } from "./nested";
import { sensitiveOrder } from "./order";
import { checkPatchStep, PATCH_SHAPE } from "./patch";
import {
	isComputedValue,
	isLiteralEscape,
	isPlain,
	isStepName,
	parseReference,
	RESERVED_NAMES,
	walkValue,
} from "./references";
import { withoutViews } from "./views";

/** What `validateSteps` needs to know of the use case being declared. */
export interface StepsDeclaration {
	readonly name: string;
	readonly blueprint: AnyBlueprint;
	readonly context: AnyBlueprint | undefined;
	readonly dependencies: Readonly<Record<string, unknown>>;
	readonly errors: readonly unknown[];
	readonly access?: AccessDeclaration | undefined;
	/** The flags of the use case, which `$flags` reads. */
	readonly flags?: readonly { readonly name: string }[] | undefined;
}

/** The kinds of the steps that call something, which may add `catch` and `retry`. */
const CALLING = new Set<string>([
	"find",
	"create",
	"update",
	"delete",
	"restore",
	"increment",
	"patch",
	"patchMany",
	"incrementMany",
	"deleteMany",
	"call",
	"service",
	"run",
]);

/** The kind of each step, with the fields it requires and those it may add. Any step may add `when`, and those of `CALLING` `catch` and `retry`. */
const SHAPES = {
	patch: PATCH_SHAPE,
	...MANY_SHAPES,
	find: { required: ["find"], optional: ["args", "include", "lock", "as"] },
	ensure: {
		required: ["ensure", "value", "error"],
		optional: ["other", "details"],
	},
	build: { required: ["build", "values", "as"], optional: [] },
	change: {
		required: ["change", "key", "value"],
		optional: ["ifPresent", "clear", "trim", "as"],
	},
	invoke: { required: ["invoke", "method"], optional: ["args", "as"] },
	create: { required: ["create", "value"], optional: ["as"] },
	update: { required: ["update", "value"], optional: ["as"] },
	delete: { required: ["delete", "value"], optional: ["as"] },
	restore: { required: ["restore", "value"], optional: ["as"] },
	increment: {
		required: ["increment", "id", "by"],
		optional: ["create", "as"],
	},
	call: { required: ["call", "input"], optional: ["as"] },
	service: { required: ["service"], optional: ["args", "as"] },
	enqueue: {
		required: ["enqueue", "input"],
		optional: ["delay", "at", "key", "as"],
	},
	run: {
		required: ["run", "fn"],
		optional: ["args", "params", "returns", "as"],
	},
	cases: {
		required: ["cases"],
		optional: ["of", "default", "present", "absent"],
	},
	each: {
		required: ["each", "item", "steps"],
		optional: ["collect", "limit", "as"],
	},
	try: { required: ["try", "catch"], optional: [] },
	return: { required: ["return"], optional: [] },
} as const;

/** The fields of an `ensure` whose condition is an expression. */
const ENSURE_EXPRESSION = {
	required: ["ensure", "error"],
	optional: ["details"],
} as const;

/** How long the position of a step with lists may be: they nest at most about eight deep. */
const MAX_NESTING = 24;

type StepKind = keyof typeof SHAPES;
const KINDS = Object.keys(SHAPES) as StepKind[];

const ENSURE_KINDS = new Set([
	"exists",
	"absent",
	"equals",
	"notEquals",
	"lessThan",
	"atMost",
	"atLeast",
	"greaterThan",
	"true",
	"false",
	"holds",
]);
/** The `ensure` kinds that compare `value` with an `other`. */
const COMPARE_KINDS = new Set([
	"equals",
	"notEquals",
	"lessThan",
	"atMost",
	"atLeast",
	"greaterThan",
]);
/** Why a name a step binds is not taken. */
const nameReason = (name: unknown): string =>
	name === "now"
		? '"now" is reserved: $now is the time of the call. Bind another name.'
		: `"${String(name)}" must be an identifier, not reserved, bound once.`;

/** What `$delivery` holds. */
const DELIVERY_KEYS = new Set(["id", "attempt"]);
const DURATION_UNITS = new Set(["days", "hours", "minutes", "seconds"]);
const READ_ACTION =
	/^(?:findBy.+|findManyBy.+|findMany|exists|findPage|findCursor|count|aggregate|search)$/;
const WRITE_ACTIONS = new Set([
	"create",
	"update",
	"delete",
	"restore",
	"increment",
	"patch",
	"patchMany",
	"incrementMany",
	"deleteMany",
]);

/** The keys of an entry of the `catch` of a `try`. */
const HANDLER_KEYS = new Set(["on", "when", "as", "steps"]);

const INDEX = /^(?:0|[1-9][0-9]*)$/;
/** What `missingSegment` reaches through the `length` of a list, which `followPath` reads. */
const LENGTH = Symbol("length");
const PRIMITIVE_SCHEMA_TYPES = new Set([
	"string",
	"number",
	"integer",
	"boolean",
	"null",
]);

/** Whether `field` is a property whose values are primitives, which have no keys to follow. @internal */
export function isPrimitiveProperty(field: unknown): boolean {
	const schema = (field as { type?: { schema?: { toString(): string } } })?.type
		?.schema;
	if (typeof field !== "function" || schema === undefined) return false;
	try {
		const type = (JSON.parse(schema.toString()) as { type?: unknown }).type;
		return typeof type === "string" && PRIMITIVE_SCHEMA_TYPES.has(type);
	} catch {
		return false;
	}
}

/**
 * The first segment of `path` that a value of `field` (a blueprint, a list, a
 * record or a property) cannot hold, or `undefined` when the path may name a
 * value. A key of a record that its blueprint lacks may still be a member of
 * its class (a getter), after which the path is not followed.
 */
function missingSegment(
	field: unknown,
	path: readonly string[],
): string | undefined {
	let current = field;
	for (const segment of path) {
		// The length of a list is a number, which has no keys to follow.
		if (current === LENGTH) return segment;
		if (isBlueprint(current)) {
			if (!Object.hasOwn(current.properties, segment)) return segment;
			current = current.properties[segment];
			continue;
		}
		if (isBlueprintList(current)) {
			if (segment === "length") {
				current = LENGTH;
				continue;
			}
			if (!INDEX.test(segment)) return segment;
			current = current.item;
			continue;
		}
		if (isBlueprintVariant(current)) {
			// Its key, or a key of any of its variants: which one a value is, is
			// only known when it runs.
			if (segment === current.key) return undefined;
			const variants: BlueprintVariants = current.variants;
			const holder = Object.values(variants)
				.map(blueprintOfVariant)
				.find((variant) => Object.hasOwn(variant.properties, segment));
			if (!holder) return segment;
			current = holder.properties[segment];
			continue;
		}
		const record = recordFieldOf(current)?.record;
		if (record) {
			const { properties } = record.blueprint;
			if (Object.hasOwn(properties, segment)) {
				current = properties[segment];
				continue;
			}
			return segment in record.prototype ? undefined : segment;
		}
		return isPrimitiveProperty(current) ? segment : undefined;
	}
	return undefined;
}

const isWithin = (value: unknown, least: number, most: number): boolean =>
	Number.isInteger(value) &&
	(value as number) >= least &&
	(value as number) <= most;

/** What is known of a name bound by a step: the class `build` made, if known. */
interface Bound {
	readonly record: object | undefined;
}

type Names = Map<string, Bound>;

/** The names after a step with lists: those `around` it, and those bound at each of its `ends`. */
function namesAfter(around: Names, ends: readonly Names[]): Names {
	const after = new Map(around);
	const [first, ...others] = ends;
	for (const [as, { record: known }] of first ?? []) {
		if (around.has(as) || !others.every((end) => end.has(as))) continue;
		const same = others.every((end) => end.get(as)?.record === known);
		after.set(as, { record: same ? known : undefined });
	}
	return after;
}

/**
 * Checks `steps` against the declaration of a use case and throws
 * `InvalidUseCaseStep` (`details: { index, reason, code, pointer? }`) on the first
 * thing wrong: an unknown kind, a missing or extra field, a bad name, a
 * reference to what is not declared or bound yet, an action the repository
 * lacks, an error not in `errors`, or a missing, repeated or misplaced `return`.
 */
export function validateSteps(
	declaration: StepsDeclaration,
	steps: unknown,
): void {
	const { name } = declaration;
	const fail = (
		[index, ...nested]: StepPosition,
		code: string,
		reason: string,
		/** Where in the step it is, when the step does not say it. */
		path: ExpressionPath = [],
	): never => {
		const pointer = pointerOf([...nested, ...path]);
		throw new InvalidUseCaseStep({
			source: name,
			details:
				pointer === ""
					? { index, reason, code }
					: { index, reason: `${reason} At ${pointer}.`, code, pointer },
		});
	};
	if (!Array.isArray(steps) || steps.length === 0) {
		fail(
			[0],
			"missing_return",
			"Expected steps to be a list ending in return.",
		);
	}
	/** The names in scope: those of the lists around, and those bound so far in this one. */
	let bound: Names = new Map();
	const runs = new Set<string>();

	const useCaseDependency = (key: unknown): unknown =>
		typeof key === "string" && Object.hasOwn(declaration.dependencies, key)
			? declaration.dependencies[key]
			: undefined;

	/** Checks an expression at `field` of a step, each issue with its pointer from the step. */
	const checkCondition = (
		at: StepPosition,
		expression: unknown,
		field: ExpressionPath,
	): void => {
		checkExpression(expression, {
			reference: (text, path) => checkReference(at, text, [...field, ...path]),
			issue: (code, reason, path) =>
				fail(at, code, reason, [...field, ...path]),
		});
	};

	const checkReference = (
		at: StepPosition,
		text: string,
		inStep?: ExpressionPath,
	): void => {
		const reference = parseReference(text);
		if (!reference) {
			fail(
				at,
				"invalid_reference",
				`"${text}" is not a valid reference.`,
				inStep,
			);
			return;
		}
		const { root, path } = reference;
		const firstKey = path[0];
		if (root === "input" || root === "context") {
			const blueprint =
				root === "input" ? declaration.blueprint : declaration.context;
			if (blueprint === undefined) {
				fail(
					at,
					"invalid_reference",
					`"${text}" uses $context, but the use case declares no context.`,
					inStep,
				);
				return;
			}
			const missing = missingSegment(blueprint, path);
			if (missing !== undefined) {
				fail(
					at,
					"unknown_key",
					`"${text}" names "${missing}", which the ${root} does not declare.`,
					inStep,
				);
			}
			return;
		}
		if (root === "env") {
			if (
				firstKey === undefined ||
				!isEnvironment(useCaseDependency(firstKey))
			) {
				fail(
					at,
					"unknown_dependency",
					`"${text}" must name an environment dependency.`,
					inStep,
				);
			}
			return;
		}
		if (root === "now") {
			if (path.length > 0) {
				fail(
					at,
					"unknown_key",
					`"${text}" must be $now, a text with no keys.`,
					inStep,
				);
			}
			return;
		}
		if (RESERVED_NAMES.includes(root)) {
			fail(at, "invalid_reference", `"${root}" is reserved.`, inStep);
			return;
		}
		// The flags of the use case, unless an earlier step binds the name.
		if (root === "flags" && !bound.has(root)) {
			if (!declaration.flags?.some((flag) => flag.name === firstKey)) {
				fail(
					at,
					"unknown_key",
					`"${text}" must name a flag the use case declares in flags.`,
					inStep,
				);
			}
			return;
		}
		// The delivery the call runs for, unless an earlier step binds the name.
		if (root === "delivery" && !bound.has(root)) {
			if (path.length !== 1 || !DELIVERY_KEYS.has(firstKey as string)) {
				fail(
					at,
					"unknown_key",
					`"${text}" must be $delivery.id or $delivery.attempt.`,
					inStep,
				);
			}
			return;
		}
		if (!bound.has(root)) {
			fail(
				at,
				"unbound_reference",
				`"${text}" uses "${root}", which no earlier step binds.`,
				inStep,
			);
		}
	};

	const checkValue = (
		at: StepPosition,
		value: unknown,
		field: string,
	): void => {
		walkValue(
			value,
			(_reference, text) => checkReference(at, text),
			(issue, text) =>
				fail(
					at,
					issue,
					issue === "invalid_reference"
						? `"${text}" is not a valid reference.`
						: `${field} must hold only JSON values and references.`,
				),
			(expression, path) => checkCondition(at, expression, [field, ...path]),
		);
	};

	const checkArgs = (at: StepPosition, args: unknown): void => {
		if (args === undefined) return;
		if (typeof args === "string" && args.startsWith("$")) {
			checkReference(at, args);
			return;
		}
		if (!Array.isArray(args)) {
			fail(
				at,
				"invalid_step",
				"args must be a list of values or a reference to one.",
			);
		}
		checkValue(at, args, "args");
	};

	const checkTarget = (
		at: StepPosition,
		target: unknown,
		kind: string,
	): void => {
		if (typeof target !== "string" || !target.startsWith("$")) {
			fail(at, "invalid_reference", `${kind} must be a reference.`);
			return;
		}
		checkReference(at, target);
	};

	/** A scope, written or referenced, checked where the use case can read its tenant. */
	const checkHeld = (at: StepPosition, value: unknown): void => {
		const scope =
			isPlain(value) && Object.hasOwn(value, "literal") ? value.literal : value;
		// What a literal holds is data, even in the shape of a computed value.
		if (
			!isComputedValue(value) &&
			(typeof scope !== "string" || scope === "")
		) {
			fail(
				at,
				"invalid_step",
				'ensure "holds" takes a scope: a text, or a reference to one.',
			);
		}
		const { access, context } = declaration;
		const key =
			access === undefined || access.public === true
				? undefined
				: access.tenant?.context;
		if (
			key !== undefined &&
			!(context && Object.hasOwn(context.properties, key))
		) {
			fail(
				at,
				"unknown_key",
				`ensure "holds" reads the tenant from the context key "${key}" (access.tenant), which the use case does not declare in its context.`,
			);
		}
	};

	const repositoryOf = (
		at: StepPosition,
		key: unknown,
		action: string,
	): AnyRepository => {
		const dependency = useCaseDependency(key);
		if (!isRepository(dependency)) {
			return fail(
				at,
				"unknown_dependency",
				`"${String(key)}" is not a repository dependency.`,
			);
		}
		const { actions } = dependency as unknown as {
			readonly actions: readonly string[];
		};
		if (!actions.includes(action)) {
			fail(
				at,
				"unknown_action",
				`The repository "${String(key)}" has no "${action}" action.`,
			);
		}
		return dependency as AnyRepository;
	};

	/** Checks what an `increment` adds: a number, or what gives one, for number keys of the entity. */
	const checkBy = (
		at: StepPosition,
		by: unknown,
		{ entity }: AnyRepository,
		kind: "increment" | "incrementMany",
	): void => {
		if (!isPlain(by) || isComputedValue(by) || Object.keys(by).length === 0) {
			fail(at, "invalid_step", `${kind}.by must map keys to numbers.`, ["by"]);
		}
		for (const [key, delta] of Object.entries(by as object)) {
			const schema = incrementSchemaOf(entity, key);
			if (schema === undefined) {
				fail(
					at,
					"invalid_change_key",
					`"${key}" is not a number in the change list of ${(entity as { readonly name: string }).name}.`,
					["by", key],
				);
				return;
			}
			if (
				!Number.isFinite(delta) &&
				!isComputedValue(delta) &&
				!(typeof delta === "string" && delta.startsWith("$"))
			) {
				fail(
					at,
					"invalid_step",
					`${kind}.by takes a number, or a reference to one, for each key.`,
					["by", key],
				);
			}
			const rule =
				kind === "incrementMany" ? manySumOf(entity, key) : undefined;
			if (typeof rule === "string") {
				fail(at, "invalid_change_key", `"${key}" ${rule}: write each entity.`, [
					"by",
					key,
				]);
				return;
			}
			const reason =
				typeof delta === "number"
					? (deltaIssueOf(schema, delta) ??
						(rule && missedMultipleOf(rule, delta)))
					: undefined;
			if (reason !== undefined) {
				fail(
					at,
					"invalid_step",
					`${kind}.by cannot add ${delta} to "${key}": ${reason}`,
					["by", key],
				);
			}
		}
		checkValue(at, by, "by");
	};

	/** Checks a `catch`: exception names, each to a class of `errors` that can be made with no details. */
	const checkCatch = (at: StepPosition, targets: unknown): void => {
		const entries = isPlain(targets) ? Object.entries(targets) : [];
		if (entries.length === 0) {
			fail(
				at,
				"invalid_step",
				"catch must map the names of exceptions to exceptions.",
				["catch"],
			);
		}
		for (const [known, Target] of entries) {
			if (known === "__proto__" || known === "") {
				fail(
					at,
					"invalid_step",
					`"${known}" is not the name of an exception.`,
					["catch"],
				);
			}
			if (
				!isDeclaredException(Target) ||
				!declaration.errors.includes(Target)
			) {
				fail(
					at,
					"undeclared_error",
					"catch must map to a class made by exceptionOf, listed in errors.",
					["catch", known],
				);
			}
			try {
				new (Target as AnyExceptionClass)({ source: name });
			} catch {
				fail(
					at,
					"invalid_step",
					`The message of ${(Target as AnyExceptionClass).name} reads its details, which a catch does not give.`,
					["catch", known],
				);
			}
		}
	};

	/** Checks a `retry`: how many times more, how far apart and for which exceptions. */
	const checkRetry = (at: StepPosition, retry: unknown): void => {
		if (!isPlain(retry)) {
			fail(at, "invalid_step", "retry must be { times, delay?, when }.", [
				"retry",
			]);
		}
		const { times, delay, when, ...others } = retry as Record<string, unknown>;
		const [unknown] = Object.keys(others);
		if (unknown !== undefined) {
			fail(at, "invalid_step", `retry has no "${unknown}".`, [
				"retry",
				unknown,
			]);
		}
		if (!isWithin(times, 1, MAX_RETRIES)) {
			fail(
				at,
				"invalid_step",
				`retry.times must be an integer from 1 to ${MAX_RETRIES}.`,
				["retry", "times"],
			);
		}
		if (delay !== undefined && !isWithin(delay, 0, MAX_RETRY_DELAY)) {
			fail(
				at,
				"invalid_step",
				`retry.delay must be a whole number of milliseconds from 0 to ${MAX_RETRY_DELAY}.`,
				["retry", "delay"],
			);
		}
		if (
			!Array.isArray(when) ||
			when.length === 0 ||
			when.some((known) => typeof known !== "string" || known === "")
		) {
			fail(
				at,
				"invalid_step",
				"retry.when must list the names of the exceptions to retry.",
				["retry", "when"],
			);
		}
	};

	/** Checks the lists of a `cases` step, each in a scope of its own, and gives whether every way through it returns. */
	const checkCases = (
		at: StepPosition,
		record: Readonly<Record<string, unknown>>,
	): boolean => {
		checkTarget(at, record.cases, "cases");
		const byValue = record.of !== undefined;
		if (
			byValue &&
			(!isPlain(record.of) || Object.keys(record.of).length === 0)
		) {
			fail(at, "invalid_step", "cases.of must hold a list of steps by value.");
		}
		if (
			byValue
				? record.present !== undefined || record.absent !== undefined
				: record.default !== undefined ||
					(record.present === undefined && record.absent === undefined)
		) {
			fail(
				at,
				"invalid_step",
				"cases takes of, with an optional default, or present and absent, or one of these two.",
			);
		}
		if (byValue && Object.hasOwn(record.of as object, "__proto__")) {
			fail(at, "invalid_step", '"__proto__" cannot be a case.', ["of"]);
		}
		if (at.length > MAX_NESTING) {
			fail(at, "invalid_step", "The lists of steps are nested too deep.");
		}
		for (const field of ["default", "present", "absent"]) {
			if (record[field] !== undefined && !Array.isArray(record[field])) {
				fail(at, "invalid_step", "A case must be a list of steps.", [field]);
			}
		}
		const around = bound;
		const ends: Names[] = [];
		for (const [path, nested] of listsOf(record)) {
			bound = new Map(around);
			const position: StepPosition = [...at, ...path];
			if (!Array.isArray(nested)) {
				fail(position, "invalid_step", "A case must be a list of steps.");
			}
			// What a list that returns binds is never read after it.
			if (!checkList(nested, position)) ends.push(bound);
		}
		// With no list for some value, nothing is bound for it.
		const total = byValue
			? record.default !== undefined
			: record.present !== undefined && record.absent !== undefined;
		if (!total || record.when !== undefined) ends.push(around);
		bound = namesAfter(around, ends);
		return ends.length === 0;
	};

	/** Checks the lists of a `try` step, each in a scope of its own, and gives whether every way through it returns. */
	const checkTry = (
		at: StepPosition,
		record: Readonly<Record<string, unknown>>,
	): boolean => {
		const { try: tried, catch: handlers } = record;
		if (!Array.isArray(tried) || tried.length === 0) {
			fail(at, "invalid_step", "try must be a list of steps.", ["try"]);
		}
		if (!Array.isArray(handlers) || handlers.length === 0) {
			fail(
				at,
				"invalid_step",
				"The catch of a try must be a list of { on?, when?, as?, steps }.",
				["catch"],
			);
		}
		if (at.length > MAX_NESTING) {
			fail(at, "invalid_step", "The lists of steps are nested too deep.");
		}
		const around = bound;
		const ends: Names[] = record.when === undefined ? [] : [around];
		bound = new Map(around);
		if (!checkList(tried as readonly unknown[], [...at, "try"])) {
			ends.push(bound);
		}
		for (const [index, handler] of (handlers as unknown[]).entries()) {
			const here = ["catch", index];
			bound = new Map(around);
			if (!isPlain(handler)) {
				fail(
					at,
					"invalid_step",
					"An entry of catch must be { on?, when?, as?, steps }.",
					here,
				);
			}
			const { on, when, as, steps } = handler as Record<string, unknown>;
			for (const key of Object.keys(handler as object)) {
				if (HANDLER_KEYS.has(key)) continue;
				fail(at, "invalid_step", `An entry of catch has no "${key}".`, [
					...here,
					key,
				]);
			}
			if (on !== undefined) checkCaught(at, on, [...here, "on"]);
			if (when !== undefined) checkCondition(at, when, [...here, "when"]);
			if (
				on === undefined &&
				when === undefined &&
				index < (handlers as unknown[]).length - 1
			) {
				fail(
					at,
					"invalid_step",
					"An entry of catch with no on and no when is for every error, so it must be the last.",
					here,
				);
			}
			if (as !== undefined) {
				if (
					!isStepName(as) ||
					RESERVED_NAMES.includes(as) ||
					as === "delivery" ||
					bound.has(as)
				) {
					fail(at, "invalid_step_name", nameReason(as), [...here, "as"]);
				}
				bound.set(as as string, { record: undefined });
			}
			if (!Array.isArray(steps)) {
				fail(at, "invalid_step", "An entry of catch needs a list of steps.", [
					...here,
					"steps",
				]);
			}
			if (!checkList(steps as readonly unknown[], [...at, ...here, "steps"])) {
				bound.delete(as as string);
				ends.push(bound);
			}
		}
		bound = namesAfter(around, ends);
		return ends.length === 0;
	};

	/** Checks the names an entry of `catch` is for. */
	const checkCaught = (
		at: StepPosition,
		on: unknown,
		path: ExpressionPath,
	): void => {
		if (
			!Array.isArray(on) ||
			on.length === 0 ||
			on.some((known) => typeof known !== "string" || known === "")
		) {
			fail(
				at,
				"invalid_step",
				"on must list the names of the exceptions it is for.",
				path,
			);
		}
		if ((on as string[]).includes(InvalidUseCaseStep.name)) {
			fail(
				at,
				"invalid_step",
				"InvalidUseCaseStep says that a step is declared wrong, and no catch is for it.",
				path,
			);
		}
	};

	/** Checks the steps of an `each`, in a scope of their own with the item. */
	const checkEach = (
		at: StepPosition,
		record: Readonly<Record<string, unknown>>,
	): void => {
		checkTarget(at, record.each, "each");
		const { item, collect, limit } = record;
		if (
			!isStepName(item) ||
			RESERVED_NAMES.includes(item) ||
			item === "delivery" ||
			bound.has(item) ||
			item === record.as
		) {
			fail(at, "invalid_step_name", nameReason(item), ["item"]);
		}
		if (!Array.isArray(record.steps) || record.steps.length === 0) {
			fail(at, "invalid_step", "each.steps must be a list of steps.", [
				"steps",
			]);
		}
		if (
			limit !== undefined &&
			!(Number.isSafeInteger(limit) && (limit as number) > 0)
		) {
			fail(at, "invalid_step", "each.limit must be a positive integer.", [
				"limit",
			]);
		}
		if ((collect === undefined) !== (record.as === undefined)) {
			fail(
				at,
				"invalid_step",
				"each takes collect and as together: what each run gives, and the name of the list of them.",
			);
		}
		if (at.length > MAX_NESTING) {
			fail(at, "invalid_step", "The lists of steps are nested too deep.");
		}
		const around = bound;
		bound = new Map(around).set(item as string, { record: undefined });
		checkList(record.steps as readonly unknown[], [...at, "steps"]);
		if (collect !== undefined) checkTarget(at, collect, "collect");
		bound = around;
	};

	/** Checks a list of steps, and gives whether it always returns. */
	const checkList = (
		list: readonly unknown[],
		within: StepPosition | readonly [],
	): boolean => {
		let returned = false;
		for (const [index, step] of list.entries()) {
			const at = [...within, index] as unknown as StepPosition;
			if (!isPlain(step) || Array.isArray(step)) {
				fail(at, "unknown_step", "A step must be an object.");
			}
			const record = step as Record<string, unknown>;
			const kinds = KINDS.filter((kind) => isStepOf(record, kind));
			if (kinds.length !== 1) {
				fail(
					at,
					"unknown_step",
					kinds.length === 0
						? `Unknown step; expected one of ${KINDS.join(", ")}.`
						: `A step has one kind, found ${kinds.join(" and ")}.`,
				);
			}
			const kind = kinds[0] as StepKind;
			const byExpression = kind === "ensure" && isPlain(record.ensure);
			const shape = (
				byExpression
					? ENSURE_EXPRESSION
					: (changeShapeOf(record) ?? SHAPES[kind])
			) as {
				readonly required: readonly string[];
				readonly optional: readonly string[];
			};
			for (const key of shape.required) {
				if (!Object.hasOwn(record, key) || record[key] === undefined) {
					fail(at, "invalid_step", `A ${kind} step needs "${key}".`);
				}
			}
			for (const key of Object.keys(record)) {
				if (
					key !== "when" &&
					!((key === "catch" || key === "retry") && CALLING.has(kind)) &&
					!shape.required.includes(key) &&
					!shape.optional.includes(key)
				) {
					fail(at, "invalid_step", `A ${kind} step has no "${key}".`);
				}
			}
			const as = record.as;
			if (as !== undefined) {
				if (!isStepName(as) || RESERVED_NAMES.includes(as) || bound.has(as)) {
					fail(at, "invalid_step_name", nameReason(as));
				}
			}
			if (as === "delivery" && within.length > 0) {
				// After the list, the name is the delivery again.
				fail(
					at,
					"invalid_step_name",
					'"delivery" cannot be bound in a nested list.',
				);
			}
			if (record.when !== undefined) checkCondition(at, record.when, ["when"]);
			if (record.catch !== undefined && kind !== "try") {
				checkCatch(at, record.catch);
			}
			if (record.retry !== undefined) checkRetry(at, record.retry);
			let knownRecord: object | undefined;
			switch (kind) {
				case "find": {
					const target = record.find;
					const parts = typeof target === "string" ? target.split(".") : [];
					const [repository, action] = parts;
					if (parts.length !== 2 || !repository || !action) {
						fail(at, "invalid_step", 'find must be "<repository>.<action>".');
					}
					if (WRITE_ACTIONS.has(action as string)) {
						fail(at, "write_in_find", `find cannot call "${action}".`);
					}
					if (action === "forEachPage") {
						fail(
							at,
							"unknown_action",
							'"forEachPage" runs a function on each page and cannot be a step; call it from a use case written in TypeScript.',
						);
					}
					if (!READ_ACTION.test(action as string)) {
						fail(at, "unknown_action", `"${action}" is not a read action.`);
					}
					repositoryOf(at, repository, action as string);
					checkArgs(at, record.args);
					const ordered =
						Array.isArray(record.args) &&
						sensitiveOrder(
							declaration.dependencies[repository as string],
							record.args[0],
							action as string,
						);
					if (ordered) {
						fail(
							at,
							"invalid_step",
							`"${ordered.key}" is sensitive, and the order would tell its value: order by another key.`,
						);
					}
					if (record.include !== undefined) {
						const wrong = includeProblem(record, declaration.dependencies);
						if (wrong) fail(at, wrong.code, wrong.reason, wrong.path);
						checkValue(at, includeValues(record.include), "include");
					}
					if (record.lock !== undefined) {
						const refused = lockRefusal(
							record,
							declaration.dependencies[repository as string],
						);
						if (refused) fail(at, "invalid_lock", refused);
					} else if (locksInArgs(record)) {
						fail(
							at,
							"invalid_lock",
							'Write "lock": true beside args, not in it.',
						);
					}
					break;
				}
				case "ensure": {
					if (byExpression) checkCondition(at, record.ensure, ["ensure"]);
					else if (!ENSURE_KINDS.has(record.ensure as string)) {
						fail(
							at,
							"invalid_step",
							`ensure must be one of ${[...ENSURE_KINDS].join(", ")}, or an expression.`,
						);
					}
					const compares = COMPARE_KINDS.has(record.ensure as string);
					if (compares && record.other === undefined) {
						fail(at, "invalid_step", `ensure "${record.ensure}" needs other.`);
					}
					if (!compares && record.other !== undefined) {
						fail(
							at,
							"invalid_step",
							`ensure "${String(record.ensure)}" has no other.`,
						);
					}
					if (
						!isDeclaredException(record.error) ||
						!declaration.errors.includes(record.error)
					) {
						fail(
							at,
							"undeclared_error",
							"ensure.error must be a class made by exceptionOf, listed in errors.",
						);
					}
					if (!byExpression) checkValue(at, record.value, "value");
					if (record.ensure === "holds") checkHeld(at, record.value);
					if (record.other !== undefined) checkValue(at, record.other, "other");
					if (record.details !== undefined) {
						checkValue(at, record.details, "details");
					}
					break;
				}
				case "build": {
					if (!isRecordClass(record.build)) {
						fail(
							at,
							"invalid_class",
							"build must be a record or entity class.",
						);
					}
					const values = record.values;
					if (
						!(typeof values === "string" && values.startsWith("$")) &&
						!isPlain(values)
					) {
						fail(
							at,
							"invalid_step",
							"build.values must be a mapping or a reference.",
						);
					}
					checkValue(at, values, "values");
					knownRecord = record.build as object;
					break;
				}
				case "change": {
					checkTarget(at, record.change, "change");
					const reference = parseReference(record.change as string);
					const known =
						reference && reference.path.length === 0
							? bound.get(reference.root)?.record
							: undefined;
					checkChangeKeys(
						record,
						known as AnyRecordClass | undefined,
						(code, reason) => fail(at, code, reason),
					);
					const source = changesFrom(record) ? "from" : "value";
					checkValue(at, record[source], source);
					knownRecord = known;
					break;
				}
				case "invoke": {
					checkTarget(at, record.invoke, "invoke");
					if (typeof record.method !== "string" || record.method === "") {
						fail(at, "invalid_step", "invoke.method must be a string.");
					}
					checkArgs(at, record.args);
					break;
				}
				case "create":
				case "update":
				case "delete":
				case "restore": {
					repositoryOf(at, record[kind], kind);
					checkValue(at, record.value, "value");
					break;
				}
				case "increment": {
					const repository = repositoryOf(at, record.increment, kind);
					checkValue(at, record.id, "id");
					checkBy(at, record.by, repository, kind);
					const { create } = record;
					if (create === undefined) break;
					if (
						!(typeof create === "string" && create.startsWith("$")) &&
						(!isPlain(create) ||
							isComputedValue(create) ||
							(isLiteralEscape(create) && !isPlain(create.literal)))
					) {
						fail(
							at,
							"invalid_step",
							"increment.create must be a mapping or a reference.",
							["create"],
						);
					}
					checkValue(at, create, "create");
					break;
				}
				case "patch": {
					repositoryOf(at, record.patch, kind);
					checkPatchStep(
						record,
						useCaseDependency(record.patch),
						(code, reason, path) => fail(at, code, reason, path),
					);
					checkValue(at, record.id, "id");
					checkValue(at, record.set, "set");
					if (record.where !== undefined) {
						checkValue(at, record.where, "where");
					}
					break;
				}
				case "patchMany":
				case "incrementMany":
				case "deleteMany": {
					const repository = repositoryOf(at, record[kind], kind);
					const refuse = (
						code: string,
						reason: string,
						path: readonly (string | number)[],
					) => fail(at, code, reason, path);
					checkManyStep(kind, record, repository, refuse);
					checkValue(at, record.where, "where");
					if (kind === "patchMany") {
						checkPatchStep({ set: record.set }, repository, refuse, kind);
						checkValue(at, record.set, "set");
					} else if (kind === "incrementMany") {
						checkBy(at, record.by, repository, kind);
					}
					break;
				}
				case "call": {
					const dependency = useCaseDependency(record.call);
					if (
						typeof dependency !== "function" ||
						(dependency as unknown as { [Kind]?: unknown })[Kind] !== "use-case"
					) {
						fail(
							at,
							"unknown_dependency",
							`"${String(record.call)}" is not a use case dependency.`,
						);
					}
					checkValue(at, record.input, "input");
					break;
				}
				case "enqueue": {
					if (typeof record.enqueue !== "string" || record.enqueue === "") {
						fail(at, "invalid_step", "enqueue must be the name of a job.");
					}
					if (record.delay !== undefined && record.at !== undefined) {
						fail(
							at,
							"invalid_step",
							"enqueue takes a delay or a date (at), not both.",
						);
					}
					const { delay } = record;
					if (
						delay !== undefined &&
						!(typeof delay === "string" && delay.startsWith("$")) &&
						!isComputedValue(delay) &&
						!(
							isPlain(delay) &&
							Object.keys(delay).every((unit) => DURATION_UNITS.has(unit))
						)
					) {
						fail(
							at,
							"invalid_step",
							'enqueue.delay must be a duration, e.g. { "minutes": 5 }, or a reference.',
						);
					}
					for (const field of ["input", "delay", "at", "key"]) {
						if (record[field] !== undefined) {
							checkValue(at, record[field], field);
						}
					}
					break;
				}
				case "service": {
					const [key, method, ...rest] =
						typeof record.service === "string" ? record.service.split(".") : [];
					if (!key || !method || rest.length > 0) {
						fail(at, "invalid_step", 'service must be "<service>.<method>".');
					}
					if (!isService(useCaseDependency(key))) {
						fail(
							at,
							"unknown_dependency",
							`"${key}" is not a service dependency.`,
						);
					}
					// What every object has is not what a service offers.
					if (!isStepName(method) || method in Object.prototype) {
						fail(
							at,
							"invalid_step",
							`"${method}" cannot be the method of a service.`,
						);
					}
					checkArgs(at, record.args);
					break;
				}
				case "run": {
					const runName = record.run;
					if (!isStepName(runName) || runs.has(runName)) {
						fail(
							at,
							"invalid_step_name",
							typeof runName === "string" && runs.has(runName)
								? `Another run is named "${runName}": give this one a name of its own. It does not have to be the name of the function.`
								: `run "${String(runName)}" must be an identifier.`,
						);
					}
					if (typeof record.fn !== "function") {
						fail(at, "invalid_step", "run.fn must be a function.");
					}
					runs.add(runName as string);
					checkArgs(at, record.args);
					if (record.params !== undefined) {
						if (!isBlueprint(record.params)) {
							fail(at, "invalid_step", "run.params must be a blueprint.");
						}
						const declared = Object.keys(
							(record.params as AnyBlueprint).properties,
						).length;
						const given =
							record.args === undefined
								? 0
								: Array.isArray(record.args)
									? record.args.length
									: undefined;
						if (given !== undefined && given !== declared) {
							fail(
								at,
								"invalid_args",
								`run.params declares ${declared} parameter(s), args gives ${given}.`,
							);
						}
					}
					if (record.returns !== undefined && !isField(record.returns)) {
						fail(
							at,
							"invalid_step",
							"run.returns must be the field the function gives.",
						);
					}
					break;
				}
				case "return": {
					checkValue(
						at,
						withoutViews(record.return, (reason, path) =>
							fail(at, "invalid_view", reason, ["return", ...path]),
						),
						"return",
					);
					if (record.when !== undefined) break;
					returned = true;
					if (index !== list.length - 1) {
						fail(
							at,
							"misplaced_return",
							"return must be the last step, exactly once, unless it has a when.",
						);
					}
					break;
				}
				case "each": {
					checkEach(at, record);
					break;
				}
				case "cases":
				case "try": {
					returned =
						kind === "try" ? checkTry(at, record) : checkCases(at, record);
					if (returned && index !== list.length - 1) {
						fail(
							at,
							"misplaced_return",
							kind === "try"
								? "The try and each catch return, so no step after them runs."
								: "Every case returns, so no step after them runs.",
						);
					}
					break;
				}
			}
			if (typeof as === "string") bound.set(as, { record: knownRecord });
		}
		return returned;
	};
	const list = steps as readonly unknown[];
	if (!checkList(list, [])) {
		fail([list.length], "missing_return", "The steps must end with return.");
	}
}
