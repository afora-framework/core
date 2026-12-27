import type { StepReference, StepValue } from "./steps.interface";

/** The operators of a {@link StepExpression}. */
export type StepExpressionOperator =
	| "eq"
	| "ne"
	| "lt"
	| "lte"
	| "gt"
	| "gte"
	| "in"
	| "and"
	| "or"
	| "not"
	| "exists"
	| "coalesce"
	| "concat";

/**
 * What an operator takes: a reference, a JSON literal, a list of operands or
 * another expression. An object that is data goes in `{ literal: ... }`, as
 * does a string that starts with `$`.
 *
 * @experimental
 */
export type StepOperand =
	| StepReference
	| string
	| number
	| boolean
	| null
	| readonly StepOperand[]
	| { readonly literal: StepValue }
	| StepExpression;

type Pair = readonly [StepOperand, StepOperand];
type Operands = readonly [StepOperand, ...StepOperand[]];

/**
 * A condition or a value computed from others, as a JSON tree with one
 * operator per object: `{ and: [{ eq: ["$entry.status", "published"] }, { not:
 * "$canPublish" }] }`. It never throws, and a missing path is `undefined`.
 *
 * @experimental
 */
export type StepExpression =
	/** Strict deep equality. */
	| { readonly eq: Pair }
	| { readonly ne: Pair }
	/** Order of two numbers or of two strings; `false` for anything else. */
	| { readonly lt: Pair }
	| { readonly lte: Pair }
	| { readonly gt: Pair }
	| { readonly gte: Pair }
	/** Whether the first equals an item of the second, a list. */
	| { readonly in: Pair }
	/** Whether every one, or one at least, is `true`. */
	| { readonly and: Operands }
	| { readonly or: Operands }
	/** Whether it is not `true`. */
	| { readonly not: StepOperand }
	/** Whether it is neither `undefined` nor `null`. */
	| { readonly exists: StepOperand }
	/** The first that is neither `undefined` nor `null`, else the last. */
	| { readonly coalesce: Operands }
	/** The texts and numbers joined in one text; `undefined` when one is anything else. */
	| { readonly concat: Operands };
