import { describe, expect, test } from "bun:test";
import type { IRepositoryProvider } from "../../adapters";
import { formulaOf, outboxEvents } from "../../experimental";
import {
	applicationOf,
	blueprintOf,
	commandOf,
	type EventDefinition,
	entityOf,
	eventOf,
	type IEventPublisher,
	inMemoryProvider,
	repositoryOf,
	useCaseOf,
} from "../../index";
import { Delivery, deliveriesOf } from "../../std/delivery";

/** What happened, in order. */
const log: string[] = [];

class Note extends entityOf(
	blueprintOf((ctx) => ({ text: ctx.string })),
	{ versioned: true, onUpdate: () => Changed, onRestore: () => Restored },
) {}
const Changed: EventDefinition = eventOf("changed", Note);
const Restored: EventDefinition = eventOf("restored", Note, {
	payload: blueprintOf((ctx) => ({ text: ctx.string })),
	// runs as the event is queued
	from: (note: Note) => {
		log.push("from");
		return { text: note.text };
	},
	handler: async () => {
		log.push("handled");
	},
});

const actions = ["create", "findById", "delete", "restore"] as const;

/** A repository of notes whose writes are recorded, or fail when `broken`. */
function notes(broken: { update?: boolean } = {}) {
	const memory = inMemoryProvider();
	const provider: IRepositoryProvider = {
		...memory,
		update: async (context, data, options) => {
			if (broken.update) throw new Error("down");
			log.push("update");
			await memory.update?.(context, data, options);
		},
	};
	return repositoryOf({
		entity: Note,
		actions,
		provider,
		deletion: "soft",
	});
}

/** A deleted note, with what happened until then forgotten. */
async function deleted(Notes: ReturnType<typeof notes>) {
	const note = await Notes.create({ text: "a" });
	await Notes.delete(note.id);
	log.length = 0;
	return note.id;
}

const namesOf = (entity: Note) => entity.pullEvents().map(({ name }) => name);

describe("onRestore", () => {
	test("restore raises onRestore and not onUpdate (#913)", async () => {
		const Notes = notes();
		const id = await deleted(Notes);
		const restored = await Notes.restore(id);
		expect(log).toEqual(["update", "from"]);
		expect(namesOf(restored)).toEqual(["restored"]);
	});

	test("a live row raises nothing (#913)", async () => {
		const Notes = notes();
		const note = await Notes.create({ text: "a" });
		log.length = 0;
		expect(namesOf(await Notes.restore(note.id))).toEqual([]);
		expect(log).toEqual([]);
	});

	test("a refused or conflicting write raises nothing (#913)", async () => {
		const broken = { update: false };
		const Notes = notes(broken);
		const id = await deleted(Notes);
		broken.update = true;
		await expect(Notes.restore(id)).rejects.toThrow("down");
		await expect(Notes.restore(id, { version: 99 })).rejects.toMatchObject({
			message: expect.stringContaining("another version"),
		});
		expect(log).toEqual([]);
	});

	test("the standard restore and the step give the event (#913)", async () => {
		const Notes = notes();
		const raised: string[] = [];
		class Back extends useCaseOf({
			name: "Back",
			blueprint: blueprintOf((ctx) => ({ id: ctx.string })),
			response: blueprintOf(() => ({})),
			dependencies: { notes: Notes },
			steps: [{ restore: "notes", value: "$input.id" }, { return: {} }],
		}) {}
		const Desk = commandOf({
			name: "Desk",
			useCases: (ctx) => ({ restore: ctx.restore(Notes), back: Back }),
			events: (events) => {
				raised.push(...events.map(({ name }) => name));
			},
		});
		const App = applicationOf({
			name: "desk",
			entities: { Note },
			repositories: { Notes },
			useCases: { Back },
			commands: { Desk },
		});
		await App.commands.Desk.run("restore", { id: await deleted(Notes) });
		await App.commands.Desk.run("back", { id: await deleted(Notes) });
		expect(raised).toEqual(["restored", "restored"]);
	});

	test.each([false, true])(
		"a restore rolled back gives no event (outbox: %p) (#913)",
		async (outbox) => {
			const published: unknown[] = [];
			const raised: string[] = [];
			const Notes = repositoryOf({
				entity: Note,
				actions,
				deletion: "soft",
			});
			const Deliveries = deliveriesOf();
			class Fail extends useCaseOf({
				name: "Fail",
				blueprint: blueprintOf((ctx) => ({
					id: ctx.string,
					fail: ctx.boolean,
				})),
				response: blueprintOf(() => ({})),
				dependencies: { notes: Notes },
			}) {
				override async execute({ notes = this.dependencies.notes } = {}) {
					await notes.restore(this.input.id);
					if (this.input.fail) throw new Error("no");
					return {};
				}
			}
			const Desk = commandOf({
				name: "Desk",
				useCases: { back: Fail },
				transaction: true,
				events: outbox
					? outboxEvents({ publisher: "broker", topic: "notes" })
					: (events) => {
							raised.push(...events.map(({ name }) => name));
						},
			});
			const App = applicationOf({
				name: "desk",
				provider: inMemoryProvider(),
				entities: { Note, Delivery },
				repositories: { Notes, Deliveries },
				useCases: { Fail },
				commands: { Desk },
				publishers: {
					broker: {
						publish: (topic: string) => {
							published.push(topic);
						},
					} as unknown as IEventPublisher,
				},
				delivery: { repository: Deliveries },
			});
			const Bound = App.repositories.Notes;
			const { id } = await Bound.create({ text: "a" });
			await Bound.delete(id);
			await expect(
				App.commands.Desk.run("back", { id, fail: true }),
			).rejects.toThrow("no");
			expect((await App.deliveries.drain()).done).toBe(0);
			expect([published, raised]).toEqual([[], []]);
			expect(await Bound.findById(id)).toBeUndefined();
			// the same call that succeeds does give it
			await App.commands.Desk.run("back", { id, fail: false });
			await App.deliveries.drain();
			expect(outbox ? published : raised).toEqual([
				outbox ? "notes" : "restored",
			]);
		},
	);

	test("a formula gives onRestore (#913)", async () => {
		const revived = formulaOf("revived", {
			description: "Says when a row comes back.",
			version: "1.0.0",
			events: (entity) => ({ onRestore: eventOf("revived", entity) }),
		});
		class Card extends entityOf(
			blueprintOf((ctx) => ({ text: ctx.string })),
			{ name: "Card", formulas: [revived] },
		) {}
		const Cards = repositoryOf({ entity: Card, actions, deletion: "soft" });
		const card = await Cards.create({ text: "a" });
		await Cards.delete(card.id);
		const restored = await Cards.restore(card.id);
		expect(restored.pullEvents().map(({ name }) => name)).toEqual(["revived"]);
	});
});
