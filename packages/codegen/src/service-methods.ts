/** The `methods` of a service: of a catalog entry, or written beside `import`. */
import { isObject } from "./spec/field";

/** By method name, a count of arguments or `[fewest, most]`. */
export type ServiceMethods = Readonly<
	Record<string, number | readonly [number, number]>
>;

/**
 * Whether a step can name the method `name`: the pattern of the core, which
 * takes no `$`, and nothing that every object has.
 */
export const isMethodName = (name: string): boolean =>
	/^[A-Za-z_][A-Za-z0-9_]*$/.test(name) && !(name in Object.prototype);

/** Whether `value` is the `methods` of a service. */
export function isServiceMethods(value: unknown): value is ServiceMethods {
	const isCount = (count: unknown) =>
		Number.isSafeInteger(count) && (count as number) >= 0;
	return (
		isObject(value) &&
		Object.entries(value).every(
			([name, count]) =>
				isMethodName(name) &&
				(isCount(count) ||
					(Array.isArray(count) &&
						count.length === 2 &&
						count.every(isCount) &&
						count[0] <= count[1])),
		)
	);
}
