import { canonicalFrom, checkEventPayload } from "./event-payload";
import { checkImport, isImportObject } from "./provider";
import { type Decl, issue, type Scope } from "./scope";
import { isIdentifier, isObject } from "./spec/field";
import type { SpecIssue } from "./spec/types";
import type { InlineChecker } from "./use-case";

/** The lifecycle cycles an entity spec can name events for, in order. */
const CYCLES = ["onCreate", "onUpdate", "onDelete", "onRestore"] as const;

/** The keys of `events`: the cycles, then `emits`, the events the methods raise. */
export const EVENT_KEYS = [...CYCLES, "emits"] as const;
/** The keys of an event written as an object. */
const EVENT_ENTRY_KEYS = ["name", "handler", "payload", "from"];
export type EventKey = (typeof EVENT_KEYS)[number];

/** One event of an entity: its name and, when it has them, the import of its handler and its payload. */
export interface EntityEventEntry {
	readonly name: string;
	readonly handler?: string;
	/** The payload as written: a blueprint by name, or `{ fields }`. */
	readonly payload?: unknown;
	/** The key of the entity each key of the payload is copied from, for those whose name differs. */
	readonly from?: Readonly<Record<string, string>>;
}

/** The name of the object the events of entity `name` are generated in: `PostEvents`. */
export const eventsConstOf = (name: string): string => `${name}Events`;

/** One event as written: `"created"` or `{ "name": "created", "handler": { "import": ... } }`. */
function entryOf(value: unknown): EntityEventEntry | undefined {
	if (typeof value === "string") return { name: value };
	if (isObject(value) && typeof value.name === "string") {
		const from =
			value.payload === undefined ? undefined : canonicalFrom(value.from);
		return {
			name: value.name,
			...(isImportObject(value.handler)
				? { handler: String(value.handler.import) }
				: {}),
			...(value.payload === undefined ? {} : { payload: value.payload }),
			...(from === undefined ? {} : { from }),
		};
	}
	return undefined;
}

/** The events of each cycle and of `emits` as written, a single event made a list. */
export function eventListsOf(
	events: unknown,
): Partial<Record<EventKey, readonly EntityEventEntry[]>> {
	if (!isObject(events)) return {};
	const found: Partial<Record<EventKey, EntityEventEntry[]>> = {};
	for (const cycle of EVENT_KEYS) {
		const value = events[cycle];
		if (value === undefined) continue;
		found[cycle] = (Array.isArray(value) ? value : [value])
			.map(entryOf)
			.filter((entry): entry is EntityEventEntry => entry !== undefined);
	}
	return found;
}

/** Every distinct event of an entity spec, by name, in the order they appear. */
export function eventEntriesOf(events: unknown): EntityEventEntry[] {
	const byName = new Map<string, EntityEventEntry>();
	for (const list of Object.values(eventListsOf(events))) {
		for (const entry of list) {
			if (!byName.has(entry.name)) byName.set(entry.name, entry);
		}
	}
	return [...byName.values()];
}

/**
 * Checks the `events` of an entity: an object of `onCreate`, `onUpdate`,
 * `onDelete`, `onRestore` and `emits` (the events its methods raise), each one event or a
 * non-empty list of them; an event is
 * an identifier, or `{ name, handler: { import }, payload, from }`. One name
 * is one event, so naming it twice with different handlers or payloads is
 * `event_conflict`. The
 * events are generated in `<Name>Events`, which no declaration may take.
 */
export function checkEntityEvents(
	entity: Decl,
	path: readonly (string | number)[],
	scope: Scope,
	inline: InlineChecker,
	issues: SpecIssue[],
): void {
	const { name } = entity;
	const { events } = entity.spec;
	if (!isObject(events)) {
		issues.push(
			issue(
				path,
				"invalid_events",
				'"events" is { "onCreate"?, "onUpdate"?, "onDelete"?, "onRestore"?, "emits"? }, each an event name or a list of them.',
			),
		);
		return;
	}
	for (const key of Object.keys(events)) {
		if (!(EVENT_KEYS as readonly string[]).includes(key)) {
			issues.push(
				issue(
					[...path, key],
					"unknown_key",
					`"${key}" is not a cycle or "emits". Valid keys: ${EVENT_KEYS.join(", ")}.`,
					{ name: key, among: EVENT_KEYS },
				),
			);
		}
	}
	const known = new Map<string, string>();
	for (const cycle of EVENT_KEYS) {
		const value = events[cycle];
		if (value === undefined) continue;
		const list = Array.isArray(value) ? value : [value];
		if (list.length === 0) {
			issues.push(
				issue(
					[...path, cycle],
					"invalid_events",
					`"${cycle}" lists no event: remove it or name one.`,
				),
			);
		}
		for (const [index, item] of list.entries()) {
			const here = Array.isArray(value)
				? [...path, cycle, index]
				: [...path, cycle];
			const object = isObject(item);
			if (object) {
				for (const key of Object.keys(item)) {
					if (!EVENT_ENTRY_KEYS.includes(key)) {
						issues.push(
							issue(
								[...here, key],
								"unknown_key",
								`"${key}" is not a key of an event: { "name", "handler"?, "payload"?, "from"? }.`,
								{ name: key, among: EVENT_ENTRY_KEYS },
							),
						);
					}
				}
			}
			const eventName = object ? item.name : item;
			if (typeof eventName !== "string" || !isIdentifier(eventName)) {
				issues.push(
					issue(
						here,
						"invalid_event",
						'An event is an identifier ("created") or { "name": "created", "handler": { "import": "./events.ts#onCreated" } }.',
					),
				);
				continue;
			}
			if (object && item.handler !== undefined) {
				if (isImportObject(item.handler)) {
					checkImport(item.handler, [...here, "handler"], issues);
				} else {
					issues.push(
						issue(
							[...here, "handler"],
							"invalid_import",
							'A handler is written by hand: { "import": "./events.ts#onCreated" }.',
						),
					);
				}
			}
			const entry = JSON.stringify(entryOf(item));
			const other = known.get(eventName);
			if (other === entry) continue;
			if (object) {
				checkEventPayload(entity, eventName, item, here, scope, inline, issues);
			}
			if (other !== undefined) {
				issues.push(
					issue(
						here,
						"event_conflict",
						`The event "${eventName}" is named again with another handler or payload; one name is one event.`,
					),
				);
			} else known.set(eventName, entry);
		}
	}
	const holder = eventsConstOf(name);
	if (known.size > 0 && scope.decls.has(holder)) {
		issues.push(
			issue(
				path,
				"name_collision",
				`The events of "${name}" are generated as "${holder}", which another declaration already takes. Rename it.`,
			),
		);
	}
}
