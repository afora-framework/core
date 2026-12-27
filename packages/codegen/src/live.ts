import { flagOf } from "./graph";
import type { Field } from "./model";
import { issue, type Scope } from "./scope";
import { isObject } from "./spec/field";
import type { SpecIssue } from "./spec/types";

type Json = Readonly<Record<string, unknown>>;

/** The policies whose topics the spec tells. */
const PUBLISHING: ReadonlySet<unknown> = new Set([
	"publishEvents",
	"outboxEvents",
]);
/** `{input.id}` in a topic. */
const PLACEHOLDER = /\{input\.([^{}./]+)\}/g;
/** The properties whose values are not one text in a topic. */
const NOT_SCALAR = /^(?:json|record|password)$/i;

/** A text in which each `null` is any text. */
type Pattern = readonly (string | null)[];

/** `text` with what is in braces as any text. */
const patternOf = (text: string): Pattern =>
	text
		.split(/(\{[^{}]*\})/)
		.flatMap((part, index) => (index % 2 === 1 ? [null] : [...part]));

/** Whether some text is of both patterns. */
function overlap(left: Pattern, right: Pattern): boolean {
	// The ends in `right` each start of `left` can reach.
	let reached = new Set([0]);
	const skipping = (ends: ReadonlySet<number>) => {
		const all = new Set(ends);
		for (const end of all) if (right[end] === null) all.add(end + 1);
		return all;
	};
	reached = skipping(reached);
	for (const char of left) {
		const next = new Set<number>();
		for (const end of reached) {
			if (char === null) {
				for (let to = end; to <= right.length; to++) next.add(to);
			} else if (right[end] === null) next.add(end);
			else if (right[end] === char) next.add(end + 1);
		}
		reached = skipping(next);
	}
	return reached.has(right.length);
}

/**
 * The topics the commands of the spec publish to, with what a call decides as
 * any text; `undefined` when code decides some, or there is no command to
 * tell them.
 */
function publishedTopics(scope: Scope): readonly Pattern[] | undefined {
	const topics: Pattern[] = [];
	let commands = 0;
	for (const { kind, name, spec } of scope.decls.values()) {
		if (kind !== "command") continue;
		commands += 1;
		const { events, useCases } = spec;
		if (!isObject(events)) continue;
		if (!PUBLISHING.has(events.policy)) return undefined;
		const topic = isObject(events.options) ? events.options.topic : undefined;
		// Told by the check of the policy.
		if (typeof topic !== "string") return undefined;
		for (const operation of isObject(useCases) ? Object.keys(useCases) : []) {
			topics.push(
				patternOf(
					topic
						.replaceAll("{command}", () => name)
						.replaceAll("{operation}", () => operation),
				),
			);
		}
	}
	return commands === 0 ? undefined : topics;
}

/**
 * Checks the `live` of a use case at `path`. The keys of the input are
 * checked when the spec tells them; those of a standard use case are checked
 * when the application is made.
 */
export function checkLive(
	spec: Json,
	path: readonly (string | number)[],
	scope: Scope,
	known: {
		readonly input?: Readonly<Record<string, Field>>;
		/** The first sensitive key of an input the spec does not tell. */
		readonly secret?: string | undefined;
	},
	issues: SpecIssue[],
): void {
	const { live, route, idempotent } = spec;
	if (live === undefined) return;
	const bad = (at: readonly (string | number)[], message: string) =>
		issues.push(issue([...path, "live", ...at], "invalid_live", message));
	const topics = isObject(live) ? live.topics : undefined;
	if (
		!isObject(live) ||
		Object.keys(live).some((key) => key !== "topics") ||
		!Array.isArray(topics) ||
		topics.length === 0
	) {
		bad([], '"live" is { "topics": ["orders", ...] }.');
		return;
	}
	if (idempotent === true) {
		bad(
			[],
			"It is for a use case that only reads, and idempotent for one that writes.",
		);
	}
	if (isObject(route)) {
		if (
			typeof route.method === "string" &&
			route.method.toLowerCase() !== "get"
		) {
			bad(
				[],
				`It is for a use case that only reads: its route is a get, not a ${route.method}.`,
			);
		}
		if (
			[route.headers, route.cookie, route.setCookie].some(
				(keys) => isObject(keys) && Object.keys(keys).length > 0,
			)
		) {
			bad(
				[],
				"The input goes in the URL of a stream: the route takes no key from the headers or the cookies, and sets none.",
			);
		}
	}
	const { input } = known;
	const secret =
		known.secret ??
		Object.entries(input ?? {}).find(([, field]) =>
			flagOf(field, "sensitive", scope),
		)?.[0];
	if (secret !== undefined) {
		bad(
			[],
			`The input goes in the URL of a stream, and "${secret}" is sensitive.`,
		);
	}
	const published = publishedTopics(scope);
	for (const [index, topic] of topics.entries()) {
		const at = ["topics", index];
		if (
			typeof topic !== "string" ||
			topic.split("/").includes("") ||
			/[{}*]/.test(topic.replaceAll(PLACEHOLDER, ""))
		) {
			bad(
				at,
				"A topic has no empty segment and no pattern, and only {input.<key>} is replaced in it.",
			);
			continue;
		}
		if (topics.indexOf(topic) !== index) {
			bad(at, `"${topic}" is there twice.`);
			continue;
		}
		let valid = true;
		for (const [, key = ""] of topic.matchAll(PLACEHOLDER)) {
			if (input === undefined) continue;
			const field = Object.hasOwn(input, key) ? input[key] : undefined;
			if (
				field === undefined ||
				field.list !== undefined ||
				!["type", "enum"].includes(field.kind) ||
				(field.kind === "type" && NOT_SCALAR.test(field.type))
			) {
				valid = false;
				bad(at, `"input.${key}" is not a scalar key of the input.`);
			} else if (field.optional) {
				valid = false;
				bad(at, `"input.${key}" may be absent: make the key required.`);
			}
		}
		if (
			valid &&
			published !== undefined &&
			!published.some((pattern) => overlap(patternOf(topic), pattern))
		) {
			bad(
				at,
				`No command publishes to "${topic}": give one the events "publishEvents" or "outboxEvents" with that topic.`,
			);
		}
	}
}
