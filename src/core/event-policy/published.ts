import { CommandEventFailed } from "../command/exceptions";
import type { CommandEventInfo } from "../command/types/command.interface";
import type { EntityEvent } from "../entity/event";
import { entityJsonOf } from "../entity/event-state";
import type { JsonValue } from "../json";
import type { PublishPayload } from "./types/event-policy.interface";

const IDENTIFIER = /^[A-Za-z_$][\w$]*$/;
const PLACEHOLDER = /\{(event|command|operation|id)\}/g;

/** Why the options every publishing policy takes cannot be used, or `undefined`. */
export function publishingProblem(
	policy: string,
	keys: readonly string[],
	given: Readonly<Record<string, unknown>>,
): string | undefined {
	for (const key of Object.keys(given)) {
		if (!keys.includes(key)) return `${policy} has no option "${key}".`;
	}
	const { publisher, topic, events, handle } = given;
	if (typeof publisher !== "string" || !IDENTIFIER.test(publisher)) {
		return `Expected ${policy}.publisher to be the key of a publisher of the application.`;
	}
	if (typeof topic !== "string" || topic === "") {
		return `Expected ${policy}.topic to be a non-empty string, such as "posts/{id}".`;
	}
	const unknown = topic.replaceAll(PLACEHOLDER, "").match(/\{[^}]*\}/);
	if (unknown) {
		return `${policy}.topic has an unknown placeholder ${unknown[0]}: use {event}, {command}, {operation} or {id}.`;
	}
	if (
		events !== undefined &&
		(!Array.isArray(events) ||
			events.some((name) => typeof name !== "string" || name === ""))
	) {
		return `Expected ${policy}.events to be a list of event names.`;
	}
	if (handle !== undefined && typeof handle !== "boolean") {
		return `Expected ${policy}.handle to be a boolean.`;
	}
	return undefined;
}

/**
 * What a publisher is given for `event` of a call: its topic and the event as
 * JSON. `entity` is the entity as it is now, unless given; an event with a
 * payload has that instead, and `null` as its entity.
 */
export function publishedOf(
	event: EntityEvent,
	topic: string,
	{ command, operation }: Pick<CommandEventInfo, "command" | "operation">,
	entity: JsonValue = entityJsonOf(event),
): PublishPayload {
	const commandName = command.commandName;
	const { payload } = event;
	const id = (
		(payload === undefined ? entity : event.entity) as {
			id?: unknown;
		} | null
	)?.id;
	const values: Readonly<Record<string, string>> = {
		event: event.name,
		command: commandName,
		operation,
		id: id === undefined ? "" : String(id),
	};
	return {
		topic: topic.replaceAll(
			PLACEHOLDER,
			(_, key: string) => values[key] as string,
		),
		event: Object.freeze({
			name: event.name,
			command: commandName,
			operation,
			entity,
			...(payload === undefined ? {} : { payload }),
		}),
	};
}

/** The failure of the event at `index` of `events`, in a policy that ran those before it. */
export function eventFailedOf(
	cause: unknown,
	events: readonly EntityEvent[],
	index: number,
	{ command, operation }: Pick<CommandEventInfo, "command" | "operation">,
) {
	return new CommandEventFailed({
		source: `${command.commandName}.${operation}`,
		cause,
		details: {
			operation,
			event: (events[index] as EntityEvent).name,
			handled: index,
			remaining: events.length - index - 1,
		},
	});
}
