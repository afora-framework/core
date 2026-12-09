import type { Issue, ParseResult } from "../parse/types/parse.interface";
import { InvalidBlueprintValue } from "./exceptions";

/**
 * `target` with a `parse` that gives what `safeParse` gives, or throws
 * `InvalidBlueprintValue` with its issues. Not enumerable, so a copy of
 * `target` (`{ ...list, optional: true }`) gets its own.
 */
export function withParse<Target extends object>(
	target: Target,
	safeParse: (value: unknown) => ParseResult<unknown>,
	source: "blueprint" | "list" | "variant",
): Target {
	return Object.defineProperty(target, "parse", {
		value: (value: unknown) => {
			const result = safeParse(value);
			if (result.issues === undefined) return result.value;
			throw invalidValueOf(result.issues, source);
		},
		enumerable: false,
	});
}

/** `InvalidBlueprintValue` for `issues`, the message from the first. */
export function invalidValueOf(
	issues: readonly Issue[],
	source: string,
): InstanceType<typeof InvalidBlueprintValue> {
	const [first] = issues as readonly [Issue, ...Issue[]];
	const details = Object.defineProperty(
		{ key: first.path.join("."), errors: [first.message] },
		"issues",
		{ value: Object.freeze([...issues]), enumerable: false },
	) as { key: string; errors: string[]; readonly issues: readonly Issue[] };
	return new InvalidBlueprintValue({ source, details });
}
