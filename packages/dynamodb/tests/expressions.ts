/*
 * The part of the expressions of DynamoDB the provider writes, evaluated over
 * plain items: conditions (`AND`, `OR`, `NOT`, parentheses, `=`, `>`, `<`,
 * `attribute_exists`, `attribute_not_exists`, `attribute_type` of `NULL`, `begins_with`, `IN`,
 * `BETWEEN`) and
 * updates (`SET` with `+` and `if_not_exists`, `REMOVE`). Anything else throws.
 */

type Item = Record<string, unknown>;

interface Expression {
	readonly ExpressionAttributeNames?: Readonly<Record<string, string>>;
	readonly ExpressionAttributeValues?: Readonly<Record<string, unknown>>;
}

const equal = (a: unknown, b: unknown): boolean =>
	a !== undefined && b !== undefined && Bun.deepEquals(a, b, true);

/** Compares as DynamoDB does: values of one type only, strings by their UTF-8 bytes. */
const greater = (a: unknown, b: unknown): boolean => {
	if (typeof a === "number" && typeof b === "number") return a > b;
	if (typeof a === "string" && typeof b === "string")
		return Buffer.compare(Buffer.from(a), Buffer.from(b)) > 0;
	return false;
};

function readerOf(text: string, { ...input }: Expression) {
	const tokens = text.match(/[#:]?\w+|[().,=><+]/g) ?? [];
	if (tokens.join("") !== text.replace(/\s/g, ""))
		throw new Error(`Cannot read the expression "${text}".`);
	let at = 0;
	const peek = () => tokens[at];
	const next = () => tokens[at++] as string;
	const expect = (token: string) => {
		const found = next();
		if (found !== token)
			throw new Error(`Expected "${token}", found "${found}" in "${text}".`);
	};
	const name = (token: string): string => {
		if (!token.startsWith("#")) return token;
		const known = input.ExpressionAttributeNames?.[token];
		if (known === undefined) throw new Error(`${token} is not defined.`);
		return known;
	};
	const path = (): string[] => {
		const parts = [name(next())];
		while (peek() === ".") {
			next();
			parts.push(name(next()));
		}
		return parts;
	};
	const value = (token: string): unknown => {
		const values = input.ExpressionAttributeValues ?? {};
		if (!Object.hasOwn(values, token))
			throw new Error(`${token} is not defined.`);
		return values[token];
	};
	return { peek, next, expect, path, value, done: () => at >= tokens.length };
}

const read = (item: Item | undefined, path: readonly string[]): unknown =>
	path.reduce<unknown>(
		(value, key) =>
			typeof value === "object" && value !== null && Object.hasOwn(value, key)
				? (value as Item)[key]
				: undefined,
		item,
	);

/** As DynamoDB does, refuses an input with a name or a value no expression uses. */
export function assertUsed(input: Record<string, unknown>): void {
	const text = Object.entries(input)
		.filter(([key]) => key.endsWith("Expression"))
		.map(([, expression]) => expression)
		.join(" ");
	const used = new Set(text.match(/[#:]\w+/g) ?? []);
	for (const key of ["ExpressionAttributeNames", "ExpressionAttributeValues"])
		for (const token of Object.keys((input[key] as object | undefined) ?? {}))
			if (!used.has(token))
				throw new Error(`${token} is not used in the expressions.`);
}

/** Whether `item` (`undefined` when there is none) meets the condition `text`. */
export function meets(
	item: Item | undefined,
	text: string,
	input: Expression,
): boolean {
	const reader = readerOf(text, input);
	const operand = (): unknown =>
		reader.peek()?.startsWith(":")
			? reader.value(reader.next())
			: read(item, reader.path());
	const term = (): boolean => {
		const token = reader.peek() as string;
		if (token === "(") {
			reader.next();
			const result = either();
			reader.expect(")");
			return result;
		}
		if (token === "NOT") {
			reader.next();
			return !term();
		}
		if (token === "begins_with") {
			reader.next();
			reader.expect("(");
			const found = read(item, reader.path());
			reader.expect(",");
			const prefix = reader.value(reader.next());
			reader.expect(")");
			return typeof found === "string" && found.startsWith(prefix as string);
		}
		if (/^attribute_(not_exists|exists|type)$/.test(token)) {
			reader.next();
			reader.expect("(");
			const found = read(item, reader.path());
			let result = (found !== undefined) === (token === "attribute_exists");
			if (token === "attribute_type") {
				reader.expect(",");
				if (reader.value(reader.next()) !== "NULL")
					throw new Error("Only the type NULL is known.");
				result = found === null;
			}
			reader.expect(")");
			return result;
		}
		const left = operand();
		const operator = reader.next();
		if (operator === "IN") {
			reader.expect("(");
			const list = [operand()];
			while (reader.peek() === ",") {
				reader.next();
				list.push(operand());
			}
			reader.expect(")");
			if (list.length > 100) throw new Error("IN takes 100 values.");
			return list.some((value) => equal(left, value));
		}
		const right = operand();
		if (operator === "BETWEEN") {
			reader.expect("AND");
			const last = operand();
			if (greater(right, last))
				throw new Error("BETWEEN takes its first value before its last.");
			return !greater(right, left) && !greater(left, last);
		}
		if (operator === "=") return equal(left, right);
		if (operator === ">") return greater(left, right);
		if (operator === "<") return greater(right, left);
		throw new Error(`Unknown operator "${operator}".`);
	};
	const both = (): boolean => {
		let result = term();
		while (reader.peek() === "AND") {
			reader.next();
			result = term() && result;
		}
		return result;
	};
	const either = (): boolean => {
		let result = both();
		while (reader.peek() === "OR") {
			reader.next();
			result = both() || result;
		}
		return result;
	};
	const result = either();
	if (!reader.done()) throw new Error(`Cannot read the expression "${text}".`);
	return result;
}

/** A copy of `item` with the update `text` applied. */
export function updated(item: Item, text: string, input: Expression): Item {
	const copy = structuredClone(item);
	const reader = readerOf(text, input);
	const holder = (path: readonly string[]): Item => {
		const parent = read(copy, path.slice(0, -1));
		if (path.length > 1 && (typeof parent !== "object" || parent === null))
			throw new Error("The document path is not valid for update.");
		return path.length > 1 ? (parent as Item) : copy;
	};
	// Operands read the item as it was.
	const operand = (): unknown => {
		const token = reader.peek() as string;
		if (token.startsWith(":")) return reader.value(reader.next());
		if (token !== "if_not_exists") return read(item, reader.path());
		reader.next();
		reader.expect("(");
		const found = read(item, reader.path());
		reader.expect(",");
		const fallback = reader.value(reader.next());
		reader.expect(")");
		return found ?? fallback;
	};
	while (!reader.done()) {
		const clause = reader.next();
		if (clause !== "SET" && clause !== "REMOVE")
			throw new Error(`Unknown clause "${clause}".`);
		for (;;) {
			const path = reader.path();
			const key = path.at(-1) as string;
			if (clause === "REMOVE") delete holder(path)[key];
			else {
				reader.expect("=");
				let value = operand();
				if (reader.peek() === "+") {
					reader.next();
					value = (value as number) + (operand() as number);
				}
				holder(path)[key] = value;
			}
			if (reader.peek() !== ",") break;
			reader.next();
		}
	}
	return copy;
}
