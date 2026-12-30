import type { AnyCommand } from "../command/types/command.interface";
import { emittedEventsOf, lifecycleEventsOf } from "../entity/event";
import { eventPolicyDescriptionOf } from "../event-policy/event-policy";
import type { AnyOutput } from "../output/types/output.interface";
import { inspectRepository } from "../repository/state";
import { useCaseLiveOf } from "../use-case/live";
import { liveInputOf } from "../use-case/live-input";
import { isReport } from "../use-case/origin";
import { useCaseOriginOf } from "../use-case/plugin";
import type { LiveDeclaration } from "../use-case/types/live.interface";
import { type AnyUseCaseClass, isUseCaseClass } from "../use-case/use-case";

/** The policies whose topics are known, and the standard use cases that only read. */
const PUBLISHING = ["publishEvents", "outboxEvents"];
const READING = ["list", "get"];

const entityOfRepository = (repository: unknown): unknown =>
	inspectRepository(repository)?.entity;

/** Whether an operation of `UseCase` may write `entity`, itself or by a use case it depends on. */
function mayWrite(
	UseCase: AnyUseCaseClass,
	entity: unknown,
	seen = new Set<unknown>(),
): boolean {
	if (seen.has(UseCase)) return false;
	seen.add(UseCase);
	const origin = useCaseOriginOf(UseCase);
	if (origin !== undefined) {
		return (
			!READING.includes(origin.plugin.name) &&
			!isReport(UseCase) &&
			entityOfRepository(origin.repository) === entity
		);
	}
	return Object.values(UseCase.dependencies).some(
		(dependency) =>
			entityOfRepository(dependency) === entity ||
			(isUseCaseClass(dependency) && mayWrite(dependency, entity, seen)),
	);
}

/** The topics the events of `entity` are published to by `command`, `{id}` left in them. */
function topicsOf(command: AnyCommand, entity: object): string[] {
	const policy = eventPolicyDescriptionOf(command.events);
	if (policy === undefined || !PUBLISHING.includes(policy.name)) return [];
	const { topic, events: only } = policy.options as {
		readonly topic: string;
		readonly events?: readonly string[];
	};
	const events = [
		...Object.values(lifecycleEventsOf(entity)).flat(),
		...emittedEventsOf(entity),
	]
		.map(({ name }) => name)
		.filter((name) => only === undefined || only.includes(name));
	return Object.entries(command.useCases)
		.filter(([, UseCase]) => mayWrite(UseCase as AnyUseCaseClass, entity))
		.flatMap(([operation]) =>
			events.map((event) =>
				topic
					.replaceAll("{command}", command.commandName)
					.replaceAll("{operation}", operation)
					.replaceAll("{event}", event),
			),
		);
}

/** Whether a stage of `output` lets clients follow live queries: it has the option `live`. */
export const servesLive = (output: AnyOutput): boolean =>
	output.stages.some((stage) => {
		const live = (stage.options as { readonly live?: unknown } | undefined)
			?.live;
		return live !== undefined && live !== false;
	});

/**
 * The `live` of each standard `list` and `get` of an application that has none
 * of its own, by use case name: the topics its commands publish the events of
 * the entity to. Nothing in an application no output of which serves live
 * queries, nor for an entity whose events are not published. A `list` cannot
 * follow a topic with `{id}`. The events of an entity may be declared after
 * the application: asked when it is used, not when it is declared.
 */
export function defaultLiveOf(
	useCases: Iterable<AnyUseCaseClass>,
	commands: readonly AnyCommand[],
	outputs: readonly AnyOutput[],
): ReadonlyMap<string, LiveDeclaration> {
	const found = new Map<string, LiveDeclaration>();
	if (!outputs.some(servesLive)) return found;
	for (const UseCase of useCases) {
		const origin = useCaseOriginOf(UseCase);
		if (
			origin === undefined ||
			!READING.includes(origin.plugin.name) ||
			useCaseLiveOf(UseCase) !== undefined
		) {
			continue;
		}
		const entity = entityOfRepository(origin.repository);
		if (entity === undefined) continue;
		const topics = commands
			.flatMap((command) => topicsOf(command, entity as object))
			.map((topic) =>
				origin.plugin.name === "get"
					? topic.replaceAll("{id}", "{input.id}")
					: topic,
			);
		const valid = [...new Set(topics)].filter(
			(topic) => typeof declared(UseCase, [topic]) !== "string",
		);
		const live = valid.length > 0 ? declared(UseCase, valid) : undefined;
		if (typeof live === "object") found.set(UseCase.useCaseName, live);
	}
	return found;
}

const declared = (UseCase: AnyUseCaseClass, topics: readonly string[]) =>
	liveInputOf(
		{ topics },
		{
			blueprint: UseCase.blueprint,
			route: UseCase.route,
			idempotent: UseCase.idempotent,
		},
	);
