/**
 * The expressions of steps, checked as `@afora/core` checks them when a use
 * case is declared. The rules are written twice, as those of the steps are;
 * `tests/conformance/expressions/` runs both over the same vectors.
 */
import { EXPRESSION_OPERATORS } from "./expression-operators";
import { isObject } from "./spec/field";
import { isLiteralEscape, parseReference } from "./use-case";

type Operator = keyof typeof EXPRESSION_OPERATORS;

/** How deep an expression may nest, and how many nodes it may have. */
const EXPRESSION_LIMITS = Object.freeze({ depth: 16, size: 256 });

/** Where a node of an expression is: the keys and indexes from its root. */
type ExpressionPath = readonly (string | number)[];

/** What `checkExpression` tells of an expression. */
interface ExpressionVisitor {
	/** A well-formed reference, to be checked against what is in scope. */
	readonly reference: (text: string, path: ExpressionPath) => void;
	/** Every operand of a list. */
	readonly operand?: (value: unknown, path: ExpressionPath) => void;
	readonly issue: (
		code: "invalid_expression" | "invalid_reference",
		reason: string,
		path: ExpressionPath,
	) => void;
}

/** The operators whose operands are conditions of their own. */
const CONNECTIVES: ReadonlySet<string> = new Set(["and", "or", "not"]);

/**
 * The operator that compares something `isRead` says a `find` read, if any:
 * what a concurrent call may change before the write that follows. Whether a
 * value exists is left out, and so are `eq` or `ne` with the caller (an owner)
 * and a comparison with something `isCounted` says an `increment` gave, which
 * no concurrent call changes.
 */
export function comparedReadOf(
	expression: unknown,
	isRead: (reference: string) => boolean,
	isCounted: (value: unknown) => boolean,
): string | undefined {
	if (!isObject(expression) || isLiteralEscape(expression)) return undefined;
	for (const [operator, taken] of Object.entries(expression)) {
		if (operator === "exists") continue;
		if (!CONNECTIVES.has(operator) && isCounted(taken)) continue;
		const operands = (Array.isArray(taken) ? taken : [taken]).flat(
			Number.POSITIVE_INFINITY,
		);
		const ofCaller =
			(operator === "eq" || operator === "ne") &&
			operands.some(
				(one) => typeof one === "string" && one.startsWith("$context."),
			);
		if (
			!ofCaller &&
			operands.some((one) => typeof one === "string" && isRead(one))
		)
			return operator;
		for (const one of operands) {
			const nested = comparedReadOf(one, isRead, isCounted);
			if (nested !== undefined) return nested;
		}
	}
	return undefined;
}

/** Whether an operand may give a list: only a literal is known not to. */
function mayBeList(operand: unknown): boolean {
	if (typeof operand === "string") return operand.startsWith("$");
	if (isObject(operand) && isLiteralEscape(operand))
		return Array.isArray(operand.literal);
	return Array.isArray(operand) || isObject(operand);
}

/**
 * Checks that `expression` is a tree of known operators with the operands
 * each one takes, within `EXPRESSION_LIMITS`, and gives each reference in it.
 * The root, an operator nested in it and a list are each one level of depth;
 * they and every other operand are each one node. What a `literal` holds is
 * not looked into.
 */
export function checkExpression(
	expression: unknown,
	visitor: ExpressionVisitor,
): void {
	const { depth: maxDepth, size: maxSize } = EXPRESSION_LIMITS;
	let size = 0;
	const invalid = (reason: string, path: ExpressionPath): void =>
		visitor.issue("invalid_expression", reason, path);

	/** Counts a node; `false` past a limit, told once for the size. */
	const enter = (depth: number, path: ExpressionPath): boolean => {
		size++;
		if (size > maxSize) {
			if (size === maxSize + 1)
				invalid(`An expression has at most ${maxSize} nodes.`, path);
			return false;
		}
		if (depth > maxDepth) {
			invalid(`An expression nests at most ${maxDepth} levels.`, path);
			return false;
		}
		return true;
	};

	const operand = (value: unknown, path: ExpressionPath, depth: number) => {
		if (isObject(value) && !isLiteralEscape(value)) {
			tree(value, path, depth + 1);
			return;
		}
		if (!enter(Array.isArray(value) ? depth + 1 : depth, path)) return;
		if (Array.isArray(value)) {
			operands(value, path, depth + 1);
			return;
		}
		if (typeof value === "string") {
			if (!value.startsWith("$")) return;
			if (parseReference(value)) visitor.reference(value, path);
			else
				visitor.issue(
					"invalid_reference",
					`"${value}" is not a valid reference.`,
					path,
				);
			return;
		}
		if (
			value !== null &&
			typeof value !== "number" &&
			typeof value !== "boolean" &&
			!isLiteralEscape(value)
		) {
			invalid(
				"An operand is a reference, a JSON literal, a list of operands or an expression.",
				path,
			);
		}
	};
	const operands = (
		list: readonly unknown[],
		path: ExpressionPath,
		depth: number,
	): void => {
		for (const [index, item] of list.entries()) {
			if (size > maxSize) return;
			operand(item, [...path, index], depth);
			visitor.operand?.(item, [...path, index]);
		}
	};

	const tree = (value: unknown, path: ExpressionPath, depth: number): void => {
		if (!enter(depth, path)) return;
		const keys = isObject(value) ? Object.keys(value) : [];
		const operator = keys[0] as Operator;
		if (keys.length !== 1 || !Object.hasOwn(EXPRESSION_OPERATORS, operator)) {
			invalid(
				`An expression has one operator: ${Object.keys(EXPRESSION_OPERATORS).join(", ")}. Data that is an object goes in { "literal": ... }.`,
				path,
			);
			return;
		}
		const taken = (value as Record<string, unknown>)[operator];
		const here = [...path, operator];
		if (EXPRESSION_OPERATORS[operator] === "one") {
			if (Array.isArray(taken))
				invalid(`"${operator}" takes one operand, not a list.`, here);
			else operand(taken, here, depth);
			return;
		}
		if (EXPRESSION_OPERATORS[operator] === "pair") {
			if (!Array.isArray(taken) || taken.length !== 2) {
				invalid(`"${operator}" takes a list of two operands.`, here);
				return;
			}
			if (operator === "in" && !mayBeList(taken[1])) {
				invalid(
					'The second operand of "in" is a list, or a reference to one.',
					[...here, 1],
				);
				return;
			}
		} else if (!Array.isArray(taken) || taken.length === 0) {
			invalid(`"${operator}" takes a list of one operand or more.`, here);
			return;
		}
		operands(taken as unknown[], here, depth);
	};
	tree(expression, [], 1);
}
