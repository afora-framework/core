import { findState } from "../../repository/state";
import { isPlain, parseReference } from "./references";

/*
 * Whoever sees the order of rows compares the values it goes by, masked or not,
 * so no order a caller sees goes by a sensitive key.
 */

/** The reads that take an `orderBy`, and give the rows in it. */
const ORDERED = /^find(?:Many|Page|Cursor)$/;

/** The first sensitive key `query` orders the rows of `repository` by, and its place. */
export function sensitiveOrder(
	repository: unknown,
	query: unknown,
	action: string,
): { readonly key: string; readonly index: number } | undefined {
	const sensitive: readonly string[] | undefined =
		findState(repository)?.entity.options.sensitive;
	if (sensitive === undefined || !ORDERED.test(action) || !isPlain(query)) {
		return undefined;
	}
	const { orderBy } = query;
	if (!Array.isArray(orderBy)) return undefined;
	for (const [index, order] of orderBy.entries()) {
		const key = isPlain(order) ? order.key : undefined;
		if (typeof key === "string" && sensitive.includes(key)) {
			return { key, index };
		}
	}
	return undefined;
}

/** The path in the input of what gives the order at `index` of `args`, as a step writes them. */
export function orderPathOf(args: unknown, index: number): readonly string[] {
	const query = Array.isArray(args) ? args[0] : undefined;
	const orderBy = isPlain(query) ? query.orderBy : undefined;
	const order = Array.isArray(orderBy) ? orderBy[index] : undefined;
	const key = isPlain(order) ? order.key : undefined;
	for (const raw of [args, query, orderBy, order, key]) {
		const reference = typeof raw === "string" ? parseReference(raw) : undefined;
		if (reference?.root === "input" && reference.path.length > 0) {
			return reference.path;
		}
	}
	return ["orderBy"];
}
