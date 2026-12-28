/** What a package says a use case of its own was declared as, for `describe()`. */
import { InvalidUseCaseDeclaration } from "./exceptions";

/** What made a use case, as data. @experimental */
export interface UseCaseDeclared {
	/** Who reads it knows it by this, as `"notification"`. */
	readonly kind: string;
	/** The name of what was declared. */
	readonly name: string;
	/** Plain JSON, frozen: what a reader of this `kind` needs. */
	readonly value: unknown;
}

const DeclaredKey = Symbol("afora.use-case.declared");

interface Held {
	readonly declared: UseCaseDeclared;
	readonly execute: unknown;
}

const executeOf = (UseCase: object): unknown =>
	(UseCase as { readonly prototype: { readonly execute: unknown } }).prototype
		.execute;

/** A frozen copy of `value`, refused when it is not plain JSON. */
function dataOf(value: unknown, seen: ReadonlySet<object>): unknown {
	const refuse = (): never => {
		throw new InvalidUseCaseDeclaration({
			source: "declareAs",
			details: {
				reason:
					"A use case is declared as data only: null, booleans, finite numbers, strings, arrays and plain objects of them.",
			},
		});
	};
	if (
		value === null ||
		typeof value === "string" ||
		typeof value === "boolean" ||
		(typeof value === "number" && Number.isFinite(value))
	) {
		return value;
	}
	if (typeof value !== "object" || seen.has(value)) return refuse();
	const within = new Set(seen).add(value);
	if (Array.isArray(value)) {
		return Object.freeze(value.map((item) => dataOf(item, within)));
	}
	const prototype = Object.getPrototypeOf(value);
	if (prototype !== Object.prototype && prototype !== null) return refuse();
	return Object.freeze(
		Object.fromEntries(
			Object.entries(value).map(([key, item]) => [key, dataOf(item, within)]),
		),
	);
}

/**
 * Says what `UseCase` was declared as, for `describe()` to tell: how a tool
 * reads back what a package made. `value` is data only, and holds no secret.
 * A class that extends it with an `execute` of its own is not it.
 *
 * @experimental
 */
export function declareAs(UseCase: object, declared: UseCaseDeclared): void {
	const { kind, name, value } = declared;
	if (!kind || !name) {
		throw new InvalidUseCaseDeclaration({
			source: "declareAs",
			details: { reason: "A declaration has a kind and a name." },
		});
	}
	Object.defineProperty(UseCase, DeclaredKey, {
		configurable: true,
		value: {
			declared: Object.freeze({ kind, name, value: dataOf(value, new Set()) }),
			execute: executeOf(UseCase),
		} satisfies Held,
	});
}

/** What `UseCase` was declared as, if it was. @internal */
export function declaredOf(UseCase: object): UseCaseDeclared | undefined {
	const held = (UseCase as { readonly [DeclaredKey]?: Held })[DeclaredKey];
	return held !== undefined && executeOf(UseCase) === held.execute
		? held.declared
		: undefined;
}
