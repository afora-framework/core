/**
 * What makes a query live: the topics whose events may change its answer. A
 * client that follows the query is told when its own answer changed, and
 * reads it again.
 */
export interface LiveDeclaration {
	/**
	 * Topics as `publishEvents` and `outboxEvents` fill them, with
	 * `{input.<key>}` for a value of the input: `["orders", "orders/{input.id}"]`.
	 */
	readonly topics: readonly string[];
}
