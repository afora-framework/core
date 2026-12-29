import { describe, expect, test } from "bun:test";
import {
	applicationOf,
	blueprintOf,
	commandOf,
	type EventDefinition,
	entityOf,
	eventOf,
	inMemoryProvider,
	repositoryOf,
	useCaseOf,
} from "../../index";
import { Delivery, deliveriesOf } from "../../std/delivery";

/**
 * Notes whose `onRestore`, and `onUpdate` when `both`, raise one event, and
 * an application that runs `Seen.note` for it.
 */
function desk(both = false) {
	const ran: unknown[] = [];
	class Note extends entityOf(
		blueprintOf((ctx) => ({ text: ctx.string })),
		{
			onRestore: () => Back,
			...(both ? { onUpdate: () => Back } : {}),
		},
	) {}
	const Back: EventDefinition = eventOf("back", Note);
	const Notes = repositoryOf({
		entity: Note,
		actions: ["create", "findById", "delete", "restore"],
		deletion: "soft",
	});
	const Deliveries = deliveriesOf();
	class See extends useCaseOf({
		name: "See",
		blueprint: blueprintOf((ctx) => ({ id: ctx.string, at: ctx.dateTime })),
		response: blueprintOf(() => ({})),
	}) {
		override async execute() {
			ran.push({ id: this.input.id, at: this.input.at });
			return {};
		}
	}
	const Desk = commandOf({
		name: "Desk",
		useCases: (ctx) => ({ restore: ctx.restore(Notes) }),
		transaction: true,
	});
	const Seen = commandOf({ name: "Seen", useCases: { note: See } });
	const App = applicationOf({
		name: "desk",
		provider: inMemoryProvider(),
		entities: { Note, Delivery },
		repositories: { Notes, Deliveries },
		useCases: { See },
		commands: { Desk, Seen },
		subscriptions: {
			seeBack: {
				on: "Note.back",
				run: "Seen.note",
				input: { id: "$event.id", at: "$event.updatedAt" },
			},
		},
		delivery: { repository: Deliveries },
	});
	return { App, ran };
}

describe("subscriptions on a restore", () => {
	test.each([
		["a subscription on a restored event runs, with updatedAt required", false],
		["an event of onUpdate and onRestore keeps updatedAt", true],
	])("%s (#913)", async (_, both) => {
		const { App, ran } = desk(both);
		const { id } = await App.repositories.Notes.create({ text: "a" });
		await App.repositories.Notes.delete(id);
		await App.commands.Desk.run("restore", { id });
		expect((await App.deliveries.drain()).done).toBe(1);
		const restored = await App.repositories.Notes.findById(id);
		expect(ran).toEqual([{ id, at: restored?.updatedAt }]);
	});

	test("describe gives onRestore (#913)", () => {
		expect(desk().App.describe().entities.Note?.events).toEqual({
			onRestore: [{ name: "back", handler: false }],
		});
	});
});
