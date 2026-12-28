import type { BlueprintField } from "../blueprint/types/blueprint.interface";
import { parseField } from "../parse/parse";
import type {
	Issue,
	IssueCode,
	ParseResult,
} from "../parse/types/parse.interface";
import type {
	AnyFlag,
	Flag,
	FlagRule,
	FlagRuleSet,
	FlagValueOf,
} from "./types/flags.interface";

type Obj = Record<string, unknown>;
type Path = readonly (string | number)[];
type Refuse = (path: Path, code: IssueCode, message: string) => void;

const isObject = (value: unknown): value is Obj =>
	typeof value === "object" && value !== null && !Array.isArray(value);
const isText = (value: unknown) => typeof value === "string" && value !== "";
const isScalar = (value: unknown) =>
	typeof value === "string" ||
	typeof value === "boolean" ||
	Number.isFinite(value);

const isPercent = (value: unknown): value is number =>
	typeof value === "number" &&
	value >= 0 &&
	value <= 100 &&
	Math.abs(value * 100 - Math.round(value * 100)) < 1e-9;

/** What each condition of `when` takes as an entry of its list. */
const CONDITION_LISTS: Readonly<Record<string, (value: unknown) => boolean>> = {
	subjects: isText,
	scopes: isText,
	tenants: (value) => isText(value) || Number.isFinite(value),
};

/** Refuses the keys of `value` that are not in `known`. */
function knownKeys(
	value: Obj,
	known: readonly string[],
	path: Path,
	refuse: Refuse,
): void {
	for (const key of Object.keys(value)) {
		if (!known.includes(key)) {
			refuse([...path, key], "undeclared_key", `"${key}" is not a key here.`);
		}
	}
}

function checkList(
	list: unknown,
	accepts: (value: unknown) => boolean,
	path: Path,
	refuse: Refuse,
): void {
	if (!Array.isArray(list)) {
		refuse(path, "invalid_type", "Expected a list.");
		return;
	}
	list.forEach((entry, index) => {
		if (!accepts(entry)) {
			refuse([...path, index], "invalid_value", "Not a value of this list.");
		}
	});
}

function checkCondition(when: unknown, path: Path, refuse: Refuse): void {
	if (!isObject(when)) {
		refuse(path, "invalid_type", "Expected an object.");
		return;
	}
	knownKeys(when, [...Object.keys(CONDITION_LISTS), "claims"], path, refuse);
	for (const [key, accepts] of Object.entries(CONDITION_LISTS)) {
		if (when[key] !== undefined) {
			checkList(when[key], accepts, [...path, key], refuse);
		}
	}
	const { claims } = when;
	if (claims === undefined) return;
	if (!isObject(claims)) {
		refuse([...path, "claims"], "invalid_type", "Expected an object.");
		return;
	}
	for (const [claim, expected] of Object.entries(claims)) {
		const at = [...path, "claims", claim];
		if (Array.isArray(expected)) checkList(expected, isScalar, at, refuse);
		else if (!isScalar(expected)) {
			refuse(at, "invalid_value", "Expected a text, a number or a boolean.");
		}
	}
}

/**
 * The rule set of `flag`, checked: every rule and every value, with the
 * issues by path.
 */
function parseRuleSet<Value>(
	flag: AnyFlag,
	input: unknown,
): ParseResult<FlagRuleSet<Value>> {
	const issues: Issue[] = [];
	const refuse: Refuse = (path, code, message) => {
		issues.push({ path, code, message, source: flag.name });
	};
	const rules: FlagRule<Value>[] = [];
	if (!isObject(input) || !Array.isArray(input.rules)) {
		refuse([], "invalid_type", "Expected { rules: [...] }.");
		return { issues };
	}
	knownKeys(input, ["salt", "rules"], [], refuse);
	const { salt } = input;
	if (salt !== undefined && typeof salt !== "string") {
		refuse(["salt"], "invalid_type", "Expected a text.");
	}
	input.rules.forEach((rule: unknown, index: number) => {
		const path = ["rules", index];
		if (!isObject(rule)) {
			refuse(path, "invalid_type", "Expected a rule.");
			return;
		}
		knownKeys(rule, ["when", "percent", "value"], path, refuse);
		const { percent } = rule;
		if (percent !== undefined && !isPercent(percent)) {
			refuse(
				[...path, "percent"],
				"invalid_value",
				"Expected a number from 0 to 100, with at most two decimals.",
			);
		}
		if (rule.when !== undefined) {
			checkCondition(rule.when, [...path, "when"], refuse);
		}
		const parsed = parseField(
			flag.field,
			rule.value,
			[...path, "value"],
			flag.name,
			true,
		);
		if (parsed.issues) issues.push(...parsed.issues);
		else {
			rules.push({
				...(rule.when === undefined ? {} : { when: rule.when }),
				...(percent === undefined ? {} : { percent }),
				value: parsed.value as Value,
			} as FlagRule<Value>);
		}
	});
	if (issues.length > 0) return { issues };
	return {
		value: { ...(salt === undefined ? {} : { salt: salt as string }), rules },
	};
}

/**
 * The parser of the rule sets of `flag`: `safeParse` checks each rule and each
 * value by the field of the flag, and never throws. A provider calls it when
 * rules are saved.
 *
 * @experimental
 */
export function ruleSetOf<Field extends BlueprintField>(
	flag: Flag<string, Field>,
): {
	safeParse(input: unknown): ParseResult<FlagRuleSet<FlagValueOf<Field>>>;
} {
	return Object.freeze({
		safeParse: (input: unknown) =>
			parseRuleSet<FlagValueOf<Field>>(flag, input),
	});
}
