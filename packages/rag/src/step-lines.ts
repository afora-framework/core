import { entriesOf, keys as keysIn, record, text, texts } from "./read";

/**
 * The verb of a step, the more specific key first: an `increment` may hold
 * `create`, and a `patch` `where`.
 */
const VERBS = [
	"increment",
	"incrementMany",
	"patchMany",
	"patch",
	"deleteMany",
	"find",
	"ensure",
	"build",
	"change",
	"invoke",
	"create",
	"update",
	"delete",
	"restore",
	"call",
	"service",
	"enqueue",
	"run",
	"each",
	"try",
	"cases",
	"return",
] as const;

/** Those whose value is the name of what they act on, and not a value. */
const NAMED = new Set([
	"increment",
	"incrementMany",
	"patchMany",
	"patch",
	"deleteMany",
	"find",
	"build",
	"change",
	"invoke",
	"create",
	"update",
	"delete",
	"restore",
	"call",
	"service",
	"enqueue",
	"run",
]);

const errorName = (error: unknown): string | undefined =>
	text(error) ?? text(record(error).core);

/** The keys a step names: of `by` and `set`, never what is in them. */
const keysOf = (value: unknown): string => keysIn(value).join(", ");

/** The steps nested in a step: of `each`, `try`, `cases` and `catch` handlers. */
function nestedOf(step: Readonly<Record<string, unknown>>): unknown[] {
	const handlers = Array.isArray(step.catch) ? step.catch : [];
	return [
		step.steps,
		step.try,
		step.present,
		step.absent,
		...entriesOf(step.of).map(([, steps]) => steps),
		step.default,
		...handlers.map((handler) => record(handler).steps),
	].filter(Array.isArray);
}

/**
 * A line per step: its verb, what it names, the name it binds and the error it
 * throws. No operand, argument, condition or case value is said.
 */
export function stepLines(steps: unknown, under = ""): string[] {
	if (!Array.isArray(steps)) return [];
	return steps.flatMap((entry, at) => {
		const step = record(entry);
		const number = `${under}${at + 1}`;
		const verb = VERBS.find((key) => Object.hasOwn(step, key));
		if (!verb) return [];
		const kind = verb === "ensure" ? text(step.ensure) : undefined;
		const error = errorName(step.error);
		// the handlers of a `try` name what they catch; other steps map it
		const caught = Array.isArray(step.catch)
			? step.catch.flatMap((handler) => texts(record(handler).on))
			: entriesOf(step.catch).flatMap(([, e]) => errorName(e) ?? []);
		const keys = keysOf(step.by) || keysOf(step.set);
		const words = [
			verb,
			NAMED.has(verb) ? text(step[verb]) : kind,
			verb === "invoke" ? text(step.method) : undefined,
			verb === "change" ? text(step.key) : undefined,
			keys === "" ? undefined : `keys ${keys}`,
			text(step.as) && `as ${step.as}`,
			error && `or throw ${error}`,
			caught.length > 0
				? `catching ${verb === "try" ? "" : "into "}${caught.join(", ")}`
				: undefined,
		].filter(Boolean);
		return [
			`step ${number}: ${words.join(" ")}`,
			...nestedOf(step).flatMap((inner, part) =>
				stepLines(inner, `${number}.${part + 1}.`),
			),
		];
	});
}
