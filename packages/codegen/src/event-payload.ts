import type { EventPayloadDescription } from "@afora/core/adapters";
import { identityKeysOf, recordPlugin } from "./catalog";
import { eventEntriesOf, eventListsOf } from "./entity-events";
import { fieldsOfDecl, flagOf, typesIn } from "./graph";
import { fieldsOfRef, sensitivePathIn } from "./jobs";
import { type Field, parseFields } from "./model";
import { heldBy } from "./record-derive";
import { type Decl, issue, type Scope } from "./scope";
import { isObject } from "./spec/field";
import type { SpecIssue } from "./spec/types";
import {
	expectedOf,
	mayLack,
	misfitOf,
	type StepType,
	typeAt,
	typeOfName,
} from "./step-types";
import {
	checkBlueprintRef,
	type InlineChecker,
	sensitiveKeysOf,
} from "./use-case";

type Json = Readonly<Record<string, unknown>>;
type Path = readonly (string | number)[];
type Fields = Readonly<Record<string, Field>>;

/** The `from` of an event as written: the well formed entries. */
const fromOf = (from: unknown): Record<string, string> =>
	Object.fromEntries(
		Object.entries(isObject(from) ? from : {}).filter(
			(entry): entry is [string, string] => typeof entry[1] === "string",
		),
	);

/** `from` in the canonical form: its keys in order, without those that take the key of their own name. */
export function canonicalFrom(
	from: unknown,
): Record<string, string> | undefined {
	const entries = Object.entries(fromOf(from)).filter(
		([key, source]) => key !== source,
	);
	return entries.length === 0
		? undefined
		: Object.fromEntries(
				entries.sort(([one], [other]) => (one < other ? -1 : 1)),
			);
}

/** The names the payloads of the events of an entity use: blueprints, and the types of fields in place. */
export const payloadTypesOf = (spec: Json): string[] =>
	eventEntriesOf(spec.events).flatMap(({ payload }) =>
		typeof payload === "string"
			? [payload]
			: isObject(payload)
				? typesIn(parseFields(payload.fields, [], []) ?? {})
				: [],
	);

/** The fields of the payload `entity` declares the event `name` with; `undefined` for one without. */
export function payloadFieldsOf(
	entity: Decl,
	name: string | undefined,
	scope: Scope,
): Fields | undefined {
	const payload = eventEntriesOf(entity.spec.events).find(
		(event) => event.name === name,
	)?.payload;
	return payload === undefined ? undefined : fieldsOfRef(payload, scope);
}

/** The dates that an event of a cycle always finds set. */
const DATES: Readonly<Record<string, string>> = {
	onUpdate: "updatedAt",
	onDelete: "deletedAt",
	onRestore: "updatedAt",
};

/** The optional date that every event `name` of an entity has: the one all the cycles raising it set. */
export function dateOfEvent(
	entity: Decl,
	name: string | undefined,
): string | undefined {
	const dates = Object.entries(eventListsOf(entity.spec.events)).flatMap(
		([source, events]) =>
			events.some((event) => event.name === name) ? [DATES[source]] : [],
	);
	return new Set(dates).size === 1 ? dates[0] : undefined;
}

/** Whether a value read at `segments` of `entity` would be masked, at any depth; `undefined` when it is no path. */
function isSecret(
	entity: Decl,
	segments: readonly string[],
	target: Field,
	scope: Scope,
): boolean {
	let held: ReturnType<typeof heldBy> = {
		fields: fieldsOfDecl(entity) ?? {},
		others: [],
		sensitive: [...sensitiveKeysOf(entity, scope)],
	};
	let field: Field | undefined;
	for (const segment of segments) {
		if (held === undefined) return false;
		field = Object.hasOwn(held.fields, segment)
			? held.fields[segment]
			: undefined;
		if (
			held.sensitive.includes(segment) ||
			(field !== undefined && flagOf(field, "sensitive", scope))
		) {
			return true;
		}
		held = field && heldBy(field, scope);
	}
	const same =
		field?.kind === "type" &&
		target.kind === "type" &&
		field.type === target.type;
	return (
		field !== undefined &&
		!same &&
		sensitivePathIn({ value: field }, scope) !== undefined
	);
}

/**
 * Checks the `payload` and the `from` of the event `name` of `entity`, as
 * `eventOf` does: each key of the payload is taken from one of the entity
 * that always has a value it takes, and nothing sensitive goes into a key that
 * would not mask it.
 */
export function checkEventPayload(
	entity: Decl,
	name: string,
	given: Json,
	path: Path,
	scope: Scope,
	inline: InlineChecker,
	issues: SpecIssue[],
): void {
	const add = (
		at: Path,
		message: string,
		code = "invalid_event_payload",
		meant?: { readonly name: string; readonly among: readonly string[] },
	): void => {
		issues.push(
			issue([...path, ...at], code, message, ...(meant ? [meant] : [])),
		);
	};
	const { payload, from } = given;
	if (payload === undefined) {
		if (from !== undefined) {
			add(
				["from"],
				'"from" says what the "payload" of the event takes from the entity, and it declares none.',
			);
		}
		return;
	}
	if (
		checkBlueprintRef(payload, [...path, "payload"], scope, inline, issues) ===
		undefined
	) {
		return;
	}
	const fields = fieldsOfRef(payload, scope);
	const own = fieldsOfDecl(entity);
	if (fields === undefined || own === undefined) return;
	if (from !== undefined && !isObject(from)) {
		add(
			["from"],
			'"from" is an object of the key of the entity each key of the payload is copied from: { "postId": "id" }.',
		);
		return;
	}
	for (const [key, source] of Object.entries(from ?? {})) {
		if (!Object.hasOwn(fields, key)) {
			add(
				["from", key],
				`"${key}" is not a key of the payload.`,
				"unknown_key",
				{
					name: key,
					among: Object.keys(fields),
				},
			);
		} else if (typeof source !== "string") {
			add(
				["from", key],
				`"${key}" is copied from a key of the entity, by name ("title", or "address.city" inside an object). A function of the entity is written in TypeScript, where the spec cannot follow it.`,
			);
		}
	}
	const keys = [
		...new Set([
			...Object.keys(own),
			...identityKeysOf(entity.spec),
			...(Array.isArray(entity.spec.plugins)
				? entity.spec.plugins.flatMap(
						(plugin) => recordPlugin(String(plugin))?.keys ?? [],
					)
				: []),
		]),
	];
	const sources = isObject(from) ? from : {};
	const date = dateOfEvent(entity, name);
	for (const [key, target] of Object.entries(fields)) {
		const source = Object.hasOwn(sources, key) ? sources[key] : key;
		if (typeof source !== "string") continue;
		const at = Object.hasOwn(sources, key) ? ["from", key] : ["payload"];
		const segments = keys.includes(source) ? [source] : source.split(".");
		const root = segments[0] as string;
		const found: ReturnType<typeof typeAt> = keys.includes(root)
			? typeAt(
					typeOfName(entity.name),
					segments,
					scope,
					(depth) => depth === 1 && root === date,
				)
			: { missing: root, depth: 0, among: keys };
		if ("missing" in found) {
			add(
				at,
				Object.hasOwn(sources, key)
					? `"${source}" is not a path of "${entity.name}": "${found.missing}" is not a key there.`
					: `"${key}" of the payload is not a key of "${entity.name}": say which one it takes, "from": { "${key}": "<key>" }.`,
				"unknown_field",
				{ name: found.missing, among: found.among },
			);
			continue;
		}
		if (
			!flagOf(target, "sensitive", scope) &&
			isSecret(entity, segments, target, scope)
		) {
			add(
				at,
				`"${source}" is sensitive and "${key}" of the payload is not, so its value would no longer be masked: leave it out, and let the consumer read it by the id of the entity.`,
			);
			continue;
		}
		const expected = expectedOf(target as StepType, scope);
		const misfit =
			mayLack(found, scope) && !expected.optional
				? "it may be missing: make the key of the payload optional"
				: misfitOf(found, expected, scope);
		if (misfit !== undefined) {
			add(at, `"${key}" of the payload does not take "${source}": ${misfit}.`);
		}
	}
}

/** The `payload` and `from` of an event from its description. Throws what `refuse` makes of a function, which a spec cannot hold. */
export function describedPayload(
	payload: EventPayloadDescription | undefined,
	fieldsOf: (fields: EventPayloadDescription["fields"]) => unknown,
	refuse: () => Error,
): Json {
	if (payload === undefined) return {};
	const { ref, fields, from } = payload;
	if (from === "opaque") {
		throw refuse();
	}
	return {
		payload: ref ?? { fields: fieldsOf(fields) },
		...(from === undefined ? {} : { from: { ...from } }),
	};
}
