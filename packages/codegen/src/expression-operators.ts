/** What each operator takes: two operands, a list of them (one at least), or one. */
export const EXPRESSION_OPERATORS = Object.freeze({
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
