import { isPlain } from "../use-case/steps/references";

/** The only key of a reference to an option, in the parts of a formula. */
const OPTION = "$option";

/**
 * The value of the option `name` of a formula, to write in its parts where the
 * value goes. It is data, `{ "$option": name }`, so a formula made with it can
 * be read without running it, as one of a package is; `give` can do more, and
 * is code. In a list, an option of type `"keys"` gives each of its names. What
 * holds an optional option that was not given is left out.
 *
 * @experimental
 *
 * @example
 * ```ts
 * import { formulaOf, formulaOption } from "@afora/core/experimental";
 *
 * const listedBy = formulaOf("listedBy", {
 * 	options: { key: { type: "key", kinds: ["text"] } },
 * 	indexes: { byKey: { where: [formulaOption("key")] } },
 * });
 *
 * listedBy.options.key.type; // "key"
 * ```
 */
// biome-ignore lint/suspicious/noExplicitAny: it stands for a value of any type
export const formulaOption = (name: string): any =>
	Object.freeze({ [OPTION]: name });

/** The option `value` refers to; `undefined` for any other value. */
const referredBy = (value: unknown): string | undefined =>
	isPlain(value) &&
	Object.keys(value).length === 1 &&
	typeof value[OPTION] === "string"
		? value[OPTION]
		: undefined;

/** The names of the options `value` refers to, at any depth. @internal */
export function optionsIn(value: unknown): readonly string[] {
	const name = referredBy(value);
	if (name !== undefined) return [name];
	return Array.isArray(value) || isPlain(value)
		? Object.values(value).flatMap(optionsIn)
		: [];
}

/**
 * `value` with the options it refers to in their place, from `options`; what
 * refers to none is the same object. @internal
 */
export function withOptionValues<Value>(
	value: Value,
	options: Readonly<Record<string, unknown>>,
): Value {
	if (optionsIn(value).length === 0) return value;
	const name = referredBy(value);
	if (name !== undefined) return options[name] as Value;
	const given = (item: unknown): readonly unknown[] => {
		const placed = withOptionValues(item, options);
		return placed === undefined ? [] : [placed];
	};
	if (Array.isArray(value)) {
		return value.flatMap((item) =>
			referredBy(item) === undefined ? given(item) : given(item).flat(),
		) as Value;
	}
	return Object.fromEntries(
		Object.entries(value as object).flatMap(([key, item]) =>
			given(item).map((placed) => [key, placed]),
		),
	) as Value;
}
