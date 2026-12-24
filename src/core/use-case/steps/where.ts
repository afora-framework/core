import type { Issue } from "../../parse/types/parse.interface";
import { type KeyReader, keyReaderOf } from "../../repository/key-reader";
import {
	isComputedValue,
	isLiteralEscape,
	isPlain,
	parseReference,
} from "./references";

/*
 * The `where` a step writes, resolved. Its operators are those the step
 * writes: what a reference or an `{ expr }` gives is a value to compare with,
 * never an operator, so that whoever fills an input does not choose how the
 * rows are matched.
 */

type Json = Readonly<Record<string, unknown>>;

/** What resolves a `where` of a step. */
export interface WhereResolver {
	/** The value of a reference, a literal or a mapping. */
	readonly value: (raw: unknown) => unknown;
	/** Refuses the input of the call. */
	readonly refuse: (issues: readonly Issue[]) => never;
}

const RANGE: ReadonlySet<string> = new Set(["gt", "gte", "lt", "lte"]);

/** Whether `raw` is only known when the step runs. */
const isDynamic = (raw: unknown): boolean =>
	(typeof raw === "string" && raw.startsWith("$")) || isComputedValue(raw);

/** What `raw`, given for `key` in a `where` of the entity of `reader`, compares with. */
export function resolvedCondition(
	reader: KeyReader,
	key: string,
	raw: unknown,
	{ value, refuse }: WhereResolver,
): unknown {
	const fail = (at: unknown, message: string): never => {
		const reference = typeof at === "string" ? parseReference(at) : undefined;
		return refuse([
			{
				code: "invalid_type",
				path:
					reference?.root === "input" && reference.path.length > 0
						? reference.path
						: [key],
				message,
				source: key,
			},
		]);
	};
	const resolved = value(raw);
	const scalar = reader.isScalar(key);
	const items = (list: readonly unknown[], at: unknown) => {
		if (scalar && list.some(isPlain)) fail(at, "must hold values, not objects");
	};
	if (isDynamic(raw)) {
		if (!isPlain(resolved)) return resolved;
		// A list of values to compare with, as a function of the use case gives it.
		if (Object.keys(resolved).join() === "in" && Array.isArray(resolved.in)) {
			items(resolved.in, raw);
			return resolved;
		}
		if (scalar) return fail(raw, "must be a value, not an object");
		return reader.takes(key, resolved)
			? resolved
			: fail(raw, "is no value of the key");
	}
	if (!scalar || !isPlain(raw) || isLiteralEscape(raw) || !isPlain(resolved))
		return resolved;
	for (const [name, inner] of Object.entries(raw)) {
		const given = resolved[name];
		if (given === undefined || given === null) continue;
		if (name === "in") {
			if (Array.isArray(given)) items(given, inner);
			else if (isDynamic(inner)) fail(inner, "must be a list");
		} else if (RANGE.has(name) && isDynamic(inner)) {
			const expected = reader.boundRefusal(key, given);
			if (expected !== undefined) fail(inner, `must be ${expected}`);
		}
	}
	return resolved;
}

/** `where`, as a step writes it, resolved. One that is itself a reference is what it gives. */
function resolvedWhere(
	reader: KeyReader,
	where: unknown,
	resolver: WhereResolver,
): unknown {
	if (!isPlain(where) || isLiteralEscape(where) || isComputedValue(where))
		return resolver.value(where);
	return Object.fromEntries(
		Object.entries(where).map(([key, raw]) => [
			key,
			resolvedCondition(reader, key, raw, resolver),
		]),
	);
}

/** The options of a query as a step writes them, resolved. */
export function resolvedQuery(
	reader: KeyReader | undefined,
	query: unknown,
	resolver: WhereResolver,
): unknown {
	if (
		reader === undefined ||
		!isPlain(query) ||
		isLiteralEscape(query) ||
		isComputedValue(query) ||
		query.where === undefined
	)
		return resolver.value(query);
	const { where, ...options } = query as Json;
	return {
		...(resolver.value(options) as object),
		where: resolvedWhere(reader, where, resolver),
	};
}

const KEYED = /^find(?:Many)?By([A-Z].*)$/;

/** The arguments of the read `action` of `repository`, as a step writes them, resolved. */
export function resolvedArgs(
	repository: unknown,
	action: string,
	args: readonly unknown[],
	resolver: WhereResolver,
): unknown[] {
	const reader = keyReaderOf(repository);
	const [first, ...others] = args;
	if (reader === undefined || args.length === 0)
		return args.map((raw) => resolver.value(raw));
	const name = KEYED.exec(action)?.[1];
	const key =
		name === undefined
			? undefined
			: reader
					.keys()
					.find(
						(one) => `${one.charAt(0).toUpperCase()}${one.slice(1)}` === name,
					);
	return [
		name === undefined
			? resolvedQuery(reader, first, resolver)
			: key === undefined
				? resolver.value(first)
				: resolvedCondition(reader, key, first, resolver),
		...others.map((raw) => resolver.value(raw)),
	];
}
