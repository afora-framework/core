import { isBlueprint } from "../../blueprint/is-blueprint";
import { isBlueprintList } from "../../blueprint/list";
import { isRecordClass, recordFieldOf } from "../../blueprint/record-field";
import type {
	AnyBlueprint,
	BlueprintVariants,
} from "../../blueprint/types/blueprint.interface";
import {
	blueprintOfVariant,
	isBlueprintVariant,
} from "../../blueprint/variant";
import { isEnvironment } from "../../environment/environment";
import { isDeclaredException } from "../../exception/exception";
import { isRepository } from "../../repository/repository";
import { Kind } from "../../symbols/kind";
import { InvalidUseCaseStep } from "../exceptions";
import type { AccessDeclaration } from "../types/access.interface";
import { checkExpression, type ExpressionPath, pointerOf } from "./expression";
import {
	isPlain,
	isStepName,
	parseReference,
	RESERVED_NAMES,
	walkValue,
} from "./references";

/** What `validateSteps` needs to know of the use case being declared. */
export interface StepsDeclaration {
	readonly name: string;
	readonly blueprint: AnyBlueprint;
	readonly context: AnyBlueprint | undefined;
	readonly dependencies: Readonly<Record<string, unknown>>;
	readonly errors: readonly unknown[];
	readonly access?: AccessDeclaration | undefined;
}

/** The kind of each step, with the fields it requires and those it may add. */
const SHAPES = {
	find: { required: ["find"], optional: ["args", "as"] },
	ensure: {
		required: ["ensure", "value", "error"],
		optional: ["other", "details"],
	},
	build: { required: ["build", "values", "as"], optional: [] },
	change: {
		required: ["change", "key", "value"],
		optional: ["ifPresent", "as"],
	},
	invoke: { required: ["invoke", "method"], optional: ["args", "as"] },
	create: { required: ["create", "value"], optional: ["as"] },
	update: { required: ["update", "value"], optional: ["as"] },
	delete: { required: ["delete", "value"], optional: ["as"] },
	restore: { required: ["restore", "value"], optional: ["as"] },
	call: { required: ["call", "input"], optional: ["as"] },
	enqueue: {
		required: ["enqueue", "input"],
		optional: ["delay", "at", "key", "as"],
	},
	run: { required: ["run", "fn"], optional: ["args", "params", "as"] },
	return: { required: ["return"], optional: [] },
} as const;

/** The fields of an `ensure` whose condition is an expression. */
const ENSURE_EXPRESSION = {
	required: ["ensure", "error"],
	optional: ["details"],
} as const;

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
/** What `$delivery` holds. */
const DELIVERY_KEYS = new Set(["id", "attempt"]);
const DURATION_UNITS = new Set(["days", "hours", "minutes", "seconds"]);
const READ_ACTION =
	/^(?:findBy.+|findManyBy.+|findMany|exists|findPage|findCursor|count)$/;
const WRITE_ACTIONS = new Set([
	"create",
	"update",
	"delete",
	"restore",
	"increment",
]);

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

/** What is known of a name bound by a step: the class `build` made, if known. */
interface Bound {
	readonly record: object | undefined;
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
		index: number,
		code: string,
		reason: string,
		pointer?: string,
	): never => {
		throw new InvalidUseCaseStep({
			source: name,
			details:
				pointer === undefined
					? { index, reason, code }
					: { index, reason: `${reason} At ${pointer}.`, code, pointer },
		});
	};
	if (!Array.isArray(steps) || steps.length === 0) {
		fail(0, "missing_return", "Expected steps to be a list ending in return.");
	}
	const list = steps as readonly unknown[];
	const bound = new Map<string, Bound>();
	const runs = new Set<string>();
	let returned = false;

	const useCaseDependency = (key: unknown): unknown =>
		typeof key === "string" && Object.hasOwn(declaration.dependencies, key)
			? declaration.dependencies[key]
			: undefined;

	/** Checks an expression at `field` of a step, each issue with its pointer from the step. */
	const checkCondition = (
		index: number,
		expression: unknown,
		field: string,
	): void => {
		const at = (path: ExpressionPath) => pointerOf([field, ...path]);
		checkExpression(expression, {
			reference: (text, path) => checkReference(index, text, at(path)),
			issue: (code, reason, path) => fail(index, code, reason, at(path)),
		});
	};

	const checkReference = (
		index: number,
		text: string,
		pointer?: string,
	): void => {
		const reference = parseReference(text);
		if (!reference) {
			fail(
				index,
				"invalid_reference",
				`"${text}" is not a valid reference.`,
				pointer,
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
					index,
					"invalid_reference",
					`"${text}" uses $context, but the use case declares no context.`,
					pointer,
				);
				return;
			}
			const missing = missingSegment(blueprint, path);
			if (missing !== undefined) {
				fail(
					index,
					"unknown_key",
					`"${text}" names "${missing}", which the ${root} does not declare.`,
					pointer,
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
					index,
					"unknown_dependency",
					`"${text}" must name an environment dependency.`,
					pointer,
				);
			}
			return;
		}
		if (RESERVED_NAMES.includes(root)) {
			fail(index, "invalid_reference", `"${root}" is reserved.`, pointer);
			return;
		}
		// The delivery the call runs for, unless an earlier step binds the name.
		if (root === "delivery" && !bound.has(root)) {
			if (path.length !== 1 || !DELIVERY_KEYS.has(firstKey as string)) {
				fail(
					index,
					"unknown_key",
					`"${text}" must be $delivery.id or $delivery.attempt.`,
					pointer,
				);
			}
			return;
		}
		if (!bound.has(root)) {
			fail(
				index,
				"unbound_reference",
				`"${text}" uses "${root}", which no earlier step binds.`,
				pointer,
			);
		}
	};

	const checkValue = (index: number, value: unknown, field: string): void => {
		walkValue(
			value,
			(_reference, text) => checkReference(index, text),
			(issue, text) =>
				fail(
					index,
					issue,
					issue === "invalid_reference"
						? `"${text}" is not a valid reference.`
						: `${field} must hold only JSON values and references.`,
				),
		);
	};

	const checkArgs = (index: number, args: unknown): void => {
		if (args === undefined) return;
		if (typeof args === "string" && args.startsWith("$")) {
			checkReference(index, args);
			return;
		}
		if (!Array.isArray(args)) {
			fail(
				index,
				"invalid_step",
				"args must be a list of values or a reference to one.",
			);
		}
		checkValue(index, args, "args");
	};

	const checkTarget = (index: number, target: unknown, kind: string): void => {
		if (typeof target !== "string" || !target.startsWith("$")) {
			fail(index, "invalid_reference", `${kind} must be a reference.`);
			return;
		}
		checkReference(index, target);
	};

	/** A scope, written or referenced, checked where the use case can read its tenant. */
	const checkHeld = (index: number, value: unknown): void => {
		const scope =
			isPlain(value) && Object.hasOwn(value, "literal") ? value.literal : value;
		if (typeof scope !== "string" || scope === "") {
			fail(
				index,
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
				index,
				"unknown_key",
				`ensure "holds" reads the tenant from the context key "${key}" (access.tenant), which the use case does not declare in its context.`,
			);
		}
	};

	const repositoryOf = (
		index: number,
		key: unknown,
		action: string,
	): { actions: readonly string[] } => {
		const dependency = useCaseDependency(key);
		if (!isRepository(dependency)) {
			return fail(
				index,
				"unknown_dependency",
				`"${String(key)}" is not a repository dependency.`,
			);
		}
		const actions = (dependency as { actions: readonly string[] }).actions;
		if (!actions.includes(action)) {
			fail(
				index,
				"unknown_action",
				`The repository "${String(key)}" has no "${action}" action.`,
			);
		}
		return { actions };
	};

	for (const [index, step] of list.entries()) {
		if (!isPlain(step) || Array.isArray(step)) {
			fail(index, "unknown_step", "A step must be an object.");
		}
		const record = step as Record<string, unknown>;
		const kinds = KINDS.filter((kind) => Object.hasOwn(record, kind));
		if (kinds.length !== 1) {
			fail(
				index,
				"unknown_step",
				kinds.length === 0
					? `Unknown step; expected one of ${KINDS.join(", ")}.`
					: `A step has one kind, found ${kinds.join(" and ")}.`,
			);
		}
		const kind = kinds[0] as StepKind;
		const byExpression = kind === "ensure" && isPlain(record.ensure);
		const shape = (byExpression ? ENSURE_EXPRESSION : SHAPES[kind]) as {
			readonly required: readonly string[];
			readonly optional: readonly string[];
		};
		for (const key of shape.required) {
			if (!Object.hasOwn(record, key) || record[key] === undefined) {
				fail(index, "invalid_step", `A ${kind} step needs "${key}".`);
			}
		}
		for (const key of Object.keys(record)) {
			if (!shape.required.includes(key) && !shape.optional.includes(key)) {
				fail(index, "invalid_step", `A ${kind} step has no "${key}".`);
			}
		}
		const as = record.as;
		if (as !== undefined) {
			if (!isStepName(as) || RESERVED_NAMES.includes(as) || bound.has(as)) {
				fail(
					index,
					"invalid_step_name",
					`"${String(as)}" must be an identifier, not reserved, bound once.`,
				);
			}
		}
		let knownRecord: object | undefined;
		switch (kind) {
			case "find": {
				const target = record.find;
				const parts = typeof target === "string" ? target.split(".") : [];
				const [repository, action] = parts;
				if (parts.length !== 2 || !repository || !action) {
					fail(index, "invalid_step", 'find must be "<repository>.<action>".');
				}
				if (WRITE_ACTIONS.has(action as string)) {
					fail(index, "write_in_find", `find cannot call "${action}".`);
				}
				if (action === "forEachPage") {
					fail(
						index,
						"unknown_action",
						'"forEachPage" runs a function on each page and cannot be a step; call it from a use case written in TypeScript.',
					);
				}
				if (!READ_ACTION.test(action as string)) {
					fail(index, "unknown_action", `"${action}" is not a read action.`);
				}
				repositoryOf(index, repository, action as string);
				checkArgs(index, record.args);
				break;
			}
			case "ensure": {
				if (byExpression) checkCondition(index, record.ensure, "ensure");
				else if (!ENSURE_KINDS.has(record.ensure as string)) {
					fail(
						index,
						"invalid_step",
						`ensure must be one of ${[...ENSURE_KINDS].join(", ")}, or an expression.`,
					);
				}
				const compares = COMPARE_KINDS.has(record.ensure as string);
				if (compares && record.other === undefined) {
					fail(index, "invalid_step", `ensure "${record.ensure}" needs other.`);
				}
				if (!compares && record.other !== undefined) {
					fail(
						index,
						"invalid_step",
						`ensure "${String(record.ensure)}" has no other.`,
					);
				}
				if (
					!isDeclaredException(record.error) ||
					!declaration.errors.includes(record.error)
				) {
					fail(
						index,
						"undeclared_error",
						"ensure.error must be a class made by exceptionOf, listed in errors.",
					);
				}
				if (!byExpression) checkValue(index, record.value, "value");
				if (record.ensure === "holds") checkHeld(index, record.value);
				if (record.other !== undefined)
					checkValue(index, record.other, "other");
				if (record.details !== undefined) {
					checkValue(index, record.details, "details");
				}
				break;
			}
			case "build": {
				if (!isRecordClass(record.build)) {
					fail(
						index,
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
						index,
						"invalid_step",
						"build.values must be a mapping or a reference.",
					);
				}
				checkValue(index, values, "values");
				knownRecord = record.build as object;
				break;
			}
			case "change": {
				checkTarget(index, record.change, "change");
				if (typeof record.key !== "string" || record.key === "") {
					fail(index, "invalid_step", "change.key must be a string.");
				}
				if (
					record.ifPresent !== undefined &&
					typeof record.ifPresent !== "boolean"
				) {
					fail(index, "invalid_step", "change.ifPresent must be a boolean.");
				}
				const reference = parseReference(record.change as string);
				const known =
					reference && reference.path.length === 0
						? bound.get(reference.root)?.record
						: undefined;
				if (known) {
					const keys =
						(known as { options?: { change?: readonly string[] } }).options
							?.change ?? [];
					if (!keys.includes(record.key as string)) {
						fail(
							index,
							"invalid_change_key",
							`"${String(record.key)}" is not a change key of ${(known as { name: string }).name}.`,
						);
					}
				}
				checkValue(index, record.value, "value");
				knownRecord = known;
				break;
			}
			case "invoke": {
				checkTarget(index, record.invoke, "invoke");
				if (typeof record.method !== "string" || record.method === "") {
					fail(index, "invalid_step", "invoke.method must be a string.");
				}
				checkArgs(index, record.args);
				break;
			}
			case "create":
			case "update":
			case "delete":
			case "restore": {
				repositoryOf(index, record[kind], kind);
				checkValue(index, record.value, "value");
				break;
			}
			case "call": {
				const dependency = useCaseDependency(record.call);
				if (
					typeof dependency !== "function" ||
					(dependency as unknown as { [Kind]?: unknown })[Kind] !== "use-case"
				) {
					fail(
						index,
						"unknown_dependency",
						`"${String(record.call)}" is not a use case dependency.`,
					);
				}
				checkValue(index, record.input, "input");
				break;
			}
			case "enqueue": {
				if (typeof record.enqueue !== "string" || record.enqueue === "") {
					fail(index, "invalid_step", "enqueue must be the name of a job.");
				}
				if (record.delay !== undefined && record.at !== undefined) {
					fail(
						index,
						"invalid_step",
						"enqueue takes a delay or a date (at), not both.",
					);
				}
				const { delay } = record;
				if (
					delay !== undefined &&
					!(typeof delay === "string" && delay.startsWith("$")) &&
					!(
						isPlain(delay) &&
						Object.keys(delay).every((unit) => DURATION_UNITS.has(unit))
					)
				) {
					fail(
						index,
						"invalid_step",
						'enqueue.delay must be a duration, e.g. { "minutes": 5 }, or a reference.',
					);
				}
				for (const field of ["input", "delay", "at", "key"]) {
					if (record[field] !== undefined) {
						checkValue(index, record[field], field);
					}
				}
				break;
			}
			case "run": {
				const runName = record.run;
				if (!isStepName(runName) || runs.has(runName)) {
					fail(
						index,
						"invalid_step_name",
						`run "${String(runName)}" must be an identifier, unique in the use case.`,
					);
				}
				if (typeof record.fn !== "function") {
					fail(index, "invalid_step", "run.fn must be a function.");
				}
				runs.add(runName as string);
				checkArgs(index, record.args);
				if (record.params !== undefined) {
					if (!isBlueprint(record.params)) {
						fail(index, "invalid_step", "run.params must be a blueprint.");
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
							index,
							"invalid_args",
							`run.params declares ${declared} parameter(s), args gives ${given}.`,
						);
					}
				}
				break;
			}
			case "return": {
				checkValue(index, record.return, "return");
				returned = true;
				if (index !== list.length - 1) {
					fail(
						index,
						"misplaced_return",
						"return must be the last step, exactly once.",
					);
				}
				break;
			}
		}
		if (typeof as === "string") bound.set(as, { record: knownRecord });
	}
	if (!returned) {
		fail(list.length, "missing_return", "The steps must end with return.");
	}
}
