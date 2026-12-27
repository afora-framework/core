import {
	followPath,
	isLiteralEscape,
	isPlain,
	parseReference,
} from "./references";
import type {
	StepExpression,
	StepExpressionOperator,
} from "./types/expression.interface";

/** How deep an expression may nest, and how many nodes it may have. */
const EXPRESSION_LIMITS = Object.freeze({ depth: 16, size: 256 });

/** How deep `eq` compares: two values that differ only below it are not equal. */
const COMPARED_DEPTH = 64;

/** What each operator takes: two operands, a list of them (one at least), or one. */
export const EXPRESSION_OPERATORS: {
	readonly [Operator in StepExpressionOperator]: "pair" | "list" | "one";
} = Object.freeze({
	eq: "pair",
	ne: "pair",
	lt: "pair",
	lte: "pair",
	gt: "pair",
	gte: "pair",
	in: "pair",
	and: "list",
	or: "list",
	not: "one",
	exists: "one",
	coalesce: "list",
	concat: "list",
});

/** Where a node of an expression is: the keys and indexes from its root. */
export type ExpressionPath = readonly (string | number)[];

/** What `checkExpression` tells of an expression. */
export interface ExpressionVisitor {
	/** A well-formed reference, to be checked against what is in scope. */
	readonly reference: (text: string, path: ExpressionPath) => void;
	readonly issue: (
		code: "invalid_expression" | "invalid_reference",
		reason: string,
		path: ExpressionPath,
	) => void;
}

/** `path` as a JSON Pointer (RFC 6901). */
export function pointerOf(path: ExpressionPath): string {
	return path
		.map((key) => `/${String(key).replaceAll("~", "~0").replaceAll("/", "~1")}`)
		.join("");
}

/** Whether an operand may give a list: only a literal is known not to. */
function mayBeList(operand: unknown): boolean {
	if (typeof operand === "string") return operand.startsWith("$");
	if (isLiteralEscape(operand)) return Array.isArray(operand.literal);
	return Array.isArray(operand) || isPlain(operand);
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
		if (isPlain(value) && !isLiteralEscape(value)) {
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
		}
	};

	const tree = (value: unknown, path: ExpressionPath, depth: number): void => {
		if (!enter(depth, path)) return;
		const keys = isPlain(value) ? Object.keys(value) : [];
		const operator = keys[0] as StepExpressionOperator;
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

/** The pairs found equal so far, each with the levels it took. */
type EqualPairs = Map<object, Map<object, number>>;

/**
 * How many levels were compared to find `left` and `right` equal, 0 for the
 * same value; `undefined` when they are not equal, or not within
 * `COMPARED_DEPTH` levels. A pair is compared once however many paths reach
 * it, so data that shares its parts costs what it holds, not its paths. A
 * pair that is not equal ends the whole comparison, so only equal ones are
 * remembered.
 */
function levelsOf(
	left: unknown,
	right: unknown,
	depth: number,
	pairs: EqualPairs,
): number | undefined {
	if (left === right) return 0;
	if (depth >= COMPARED_DEPTH) return undefined;
	if (left instanceof Date && right instanceof Date) {
		return left.getTime() === right.getTime() ? 1 : undefined;
	}
	const lists = Array.isArray(left) && Array.isArray(right);
	if (!lists && !(isPlain(left) && isPlain(right))) return undefined;
	const one = left as Record<string, unknown>;
	const other = right as Record<string, unknown>;
	const known = pairs.get(one)?.get(other);
	if (known !== undefined) {
		return depth + known > COMPARED_DEPTH ? undefined : known;
	}
	const keys = Object.keys(one);
	if (
		keys.length !== Object.keys(other).length ||
		(lists && left.length !== right.length)
	) {
		return undefined;
	}
	let below = 0;
	for (const key of keys) {
		if (!Object.hasOwn(other, key)) return undefined;
		const levels = levelsOf(one[key], other[key], depth + 1, pairs);
		if (levels === undefined) return undefined;
		below = Math.max(below, levels);
	}
	const found = pairs.get(one) ?? new Map<object, number>();
	pairs.set(one, found.set(other, below + 1));
	return below + 1;
}

/** Strict deep equality of data: no value equals one of another type, and a `Date` equals one of the same time. */
const equal = (left: unknown, right: unknown): boolean =>
	levelsOf(left, right, 0, new Map()) !== undefined;

/** A UTF-16 unit moved so that units sort as the code points they are part of. */
const ranked = (unit: number): number =>
	unit < 0xd800 ? unit : unit < 0xe000 ? unit + 0x2000 : unit - 0x800;

/**
 * Below 0 when `left` comes first, above 0 when `right` does, 0 when neither
 * does; `undefined` when they are not two numbers or two strings. Strings
 * are compared by code point, which does not depend on a locale or on how a
 * language stores them.
 */
function order(left: unknown, right: unknown): number | undefined {
	if (typeof left === "number" && typeof right === "number") {
		if (Number.isNaN(left) || Number.isNaN(right)) return undefined;
		return left < right ? -1 : left > right ? 1 : 0;
	}
	if (typeof left !== "string" || typeof right !== "string") return undefined;
	const length = Math.min(left.length, right.length);
	for (let at = 0; at < length; at++) {
		const units = [left.charCodeAt(at), right.charCodeAt(at)] as const;
		if (units[0] !== units[1]) return ranked(units[0]) - ranked(units[1]);
	}
	return left.length - right.length;
}

const isThere = (value: unknown): boolean =>
	value !== undefined && value !== null;

/**
 * What the reference `text` gives an expression, which reads data only: a
 * function, and what is below one, is `undefined`. Without it, the members
 * every object inherits (`$post.toString`) would exist in any value.
 */
function dataAt(text: string, value: (raw: unknown) => unknown): unknown {
	const { root = "", path = [] } = parseReference(text) ?? {};
	// An environment is read by the name of its dependency.
	const start = root === "env" ? 1 : 0;
	let current = value(`$${[root, ...path.slice(0, start)].join(".")}`);
	for (const segment of path.slice(start)) {
		if (typeof current === "function") return undefined;
		current = followPath(current, [segment]);
	}
	return typeof current === "function" ? undefined : current;
}

/**
 * The value of an expression `checkExpression` accepted; `value` gives that
 * of a reference or of a `literal`. Over data it never throws: a missing path
 * is `undefined`, and operands an operator does not compare give `false`. An
 * error of a getter of a record is of the domain, and is let through. Every
 * operator but `coalesce` and `concat` gives a boolean, and a condition holds
 * only when it is exactly `true`.
 *
 * What each operator means is written as data in
 * `tests/conformance/expressions/`, for any implementation to check.
 */
export function evaluateExpression(
	expression: StepExpression,
	value: (raw: unknown) => unknown,
): unknown {
	const of = (raw: unknown): unknown => {
		if (typeof raw === "string") {
			return raw.startsWith("$") ? dataAt(raw, value) : raw;
		}
		if (isLiteralEscape(raw)) return value(raw);
		if (Array.isArray(raw)) return raw.map(of);
		return isPlain(raw)
			? evaluateExpression(raw as unknown as StepExpression, value)
			: raw;
	};
	const [operator, taken] = Object.entries(expression)[0] as [
		StepExpressionOperator,
		unknown,
	];
	const list = taken as readonly unknown[];
	const compared = (passes: (sign: number) => boolean): boolean => {
		const sign = order(of(list[0]), of(list[1]));
		return sign !== undefined && passes(sign);
	};
	switch (operator) {
		case "eq":
			return equal(of(list[0]), of(list[1]));
		case "ne":
			return !equal(of(list[0]), of(list[1]));
		case "lt":
			return compared((sign) => sign < 0);
		case "lte":
			return compared((sign) => sign <= 0);
		case "gt":
			return compared((sign) => sign > 0);
		case "gte":
			return compared((sign) => sign >= 0);
		case "in": {
			const item = of(list[0]);
			const among = of(list[1]);
			return Array.isArray(among) && among.some((one) => equal(item, one));
		}
		case "and":
			return list.every((one) => of(one) === true);
		case "or":
			return list.some((one) => of(one) === true);
		case "not":
			return of(taken) !== true;
		case "exists":
			return isThere(of(taken));
		case "coalesce": {
			let last: unknown;
			for (const one of list) {
				last = of(one);
				if (isThere(last)) return last;
			}
			return last;
		}
		case "concat": {
			let text = "";
			for (const one of list) {
				const part = of(one);
				if (typeof part !== "string" && !Number.isFinite(part))
					return undefined;
				text += part;
			}
			return text;
		}
	}
}
