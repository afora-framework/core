import { CommandEventFailed } from "../command/exceptions";
import type { CommandEventInfo } from "../command/types/command.interface";
import type { EntityEvent } from "../entity/event";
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

/** The entity of an event as JSON: its `toJSON` masks sensitive values. */
function entityJson(event: EntityEvent): JsonValue {
	const text = JSON.stringify(event.entity);
	return text === undefined ? null : (JSON.parse(text) as JsonValue);
}

/** What a publisher is given for `event` of a call: its topic and the event as JSON. */
export function publishedOf(
	event: EntityEvent,
	topic: string,
	{ command, operation }: Pick<CommandEventInfo, "command" | "operation">,
): PublishPayload {
	const commandName = command.commandName;
	const entity = entityJson(event);
	const id = (entity as { id?: unknown } | null)?.id;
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
