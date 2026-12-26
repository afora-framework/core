/** The application of the recipe: a command whose events go to the Durable Object. */
import {
	applicationOf,
	blueprintOf,
	commandOf,
	type EventDefinition,
	entityOf,
	eventOf,
	outputOf,
	publishEvents,
	repositoryOf,
} from "@afora/core";
import { websocket } from "@afora/ws";
import { realtime } from "./realtime";

class Task extends entityOf(
	blueprintOf((ctx) => ({ title: ctx.text })),
	{ name: "Task", onCreate: () => TaskCreated },
) {}
const TaskCreated: EventDefinition = eventOf("task.created", Task);
const TaskStore = repositoryOf({ entity: Task, actions: ["create"] });
const Tasks = commandOf({
	name: "Tasks",
	useCases: (ctx) => ({ create: ctx.create(TaskStore, { as: "task" }) }),
	events: publishEvents({ publisher: "realtime", topic: "tasks" }),
});
const Live = outputOf({
	name: "Live",
	commands: [Tasks],
	pipe: [websocket({ subscriptions: { topics: ["tasks"] } })],
});

export const App = applicationOf({
	name: "board",
	entities: { Task },
	repositories: { TaskStore },
	commands: { Tasks },
	outputs: { Live },
	publishers: { realtime },
});
