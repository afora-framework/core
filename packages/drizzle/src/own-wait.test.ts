import { Database } from "bun:sqlite";
import { afterEach, beforeEach, describe, expect, it, jest } from "bun:test";
import {
	applicationOf,
	blueprintOf,
	commandOf,
	entityOf,
	repositoryOf,
	useCaseOf,
} from "@afora/core";
import type { IRepositoryProvider } from "@afora/core/adapters";
import { drizzle } from "drizzle-orm/bun-sqlite";
import { drizzleProvider, drizzleTableOf } from "./index";

class Note extends entityOf(
	blueprintOf((ctx) => ({ title: ctx.string })),
	{ name: "Note" },
) {}

/** A provider whose table exists. */
const open = () => {
	const client = new Database(":memory:");
	client.exec(
		'CREATE TABLE notes (id text PRIMARY KEY, "createdAt" text, "updatedAt" text, "deletedAt" text, title text)',
	);
	return drizzleProvider({
		db: drizzle(client),
		tables: {
			Note: drizzleTableOf(Note, { dialect: "sqlite", name: "notes" }),
		},
	});
};
const notes = (provider: IRepositoryProvider) =>
	repositoryOf({ entity: Note, provider, actions: ["create", "findMany"] });
const titles = async (provider: IRepositoryProvider) =>
	(await notes(provider).findMany()).map(({ title }) => title).sort();
const within = <Result>(
	provider: IRepositoryProvider,
	run: (tx: IRepositoryProvider) => Promise<Result>,
) =>
	(provider.transaction as NonNullable<IRepositoryProvider["transaction"]>)(
		run,
	);
/** Lets what can go on do so, without the clock. */
const settle = async () => {
	for (let i = 0; i < 200; i++) await Promise.resolve();
};
/** How `work` ended, or `undefined` while it did not. */
const watched = (work: Promise<unknown>) => {
	const seen: { end?: string } = {};
	work.then(
		() => {
			seen.end = "done";
		},
		(error: Error) => {
			seen.end = `${error.name}: ${error.message}`;
		},
	);
	return seen;
};
const REFUSED = expect.stringMatching(
	/^InvalidRepositoryDeclaration: .*inside its own transaction/,
);

beforeEach(() => {
	jest.useFakeTimers();
});
afterEach(() => {
	jest.useRealTimers();
});

describe("a synchronous SQLite provider called inside its own transaction", () => {
	for (const [what, ask] of [
		["a read", (provider) => titles(provider)],
		["a write", (provider) => notes(provider).create({ title: "outside" })],
		[
			"a transaction",
			(provider) =>
				within(provider, (tx) => notes(tx).create({ title: "outside" })),
		],
	] as [string, (provider: IRepositoryProvider) => Promise<unknown>][]) {
		it(`refuses ${what} that the transaction awaits, and other calls go on`, async () => {
			const provider = open();
			const call = watched(
				within(provider, async (tx) => {
					await notes(tx).create({ title: "undone" });
					await ask(provider);
				}),
			);
			await settle();
			const other = watched(notes(provider).create({ title: "other" }));
			jest.advanceTimersByTime(4999);
			await settle();
			expect([call.end, other.end]).toEqual([undefined, undefined]);

			jest.advanceTimersByTime(1);
			await settle();
			expect([call.end, other.end]).toEqual([REFUSED, "done"]);
			// Nor does what was refused run later.
			expect(await titles(provider)).toEqual(["other"]);
		});
	}

	it("refuses it from a savepoint too", async () => {
		const provider = open();
		const call = watched(
			within(provider, (tx) => within(tx, () => titles(provider))),
		);
		await settle();
		jest.advanceTimersByTime(5000);
		await settle();
		expect(call.end).toEqual(REFUSED);
		expect(await titles(provider)).toEqual([]);
	});

	it("runs what the transaction does not await after it, while its work goes on", async () => {
		const provider = open();
		const go = Promise.withResolvers<void>();
		let outside = watched(Promise.resolve());
		const call = watched(
			within(provider, async (tx) => {
				outside = watched(notes(provider).create({ title: "outside" }));
				for (let i = 0; i < 3; i++) {
					await new Promise((resolve) => setTimeout(resolve, 4000));
					await notes(tx).create({ title: `inside ${i}` });
				}
				await go.promise;
			}),
		);
		for (let i = 0; i < 3; i++) {
			await settle();
			jest.advanceTimersByTime(4000);
		}
		await settle();
		expect([call.end, outside.end]).toEqual([undefined, undefined]);
		go.resolve();
		await settle();
		expect([call.end, outside.end]).toEqual(["done", "done"]);
		expect(await titles(provider)).toHaveLength(4);
	});

	it("does not refuse it once its transaction ended, however long others take", async () => {
		const provider = open();
		const first = Promise.withResolvers<void>();
		const second = Promise.withResolvers<void>();
		let outside = watched(Promise.resolve());
		const one = within(provider, () => first.promise);
		const other = within(provider, () => second.promise);
		await settle();
		const asked = within(provider, async () => {
			outside = watched(notes(provider).create({ title: "outside" }));
		});
		const last = Promise.withResolvers<void>();
		const blocking = within(provider, () => last.promise);
		first.resolve();
		second.resolve();
		await Promise.all([one, other, asked]);
		await settle();
		expect(outside.end).toBeUndefined();
		jest.advanceTimersByTime(60_000);
		await settle();
		expect(outside.end).toBeUndefined();
		last.resolve();
		await blocking;
		await settle();
		expect(outside.end).toBe("done");
	});

	it("refuses a use case that calls its application beside its dependencies", async () => {
		const Notes = repositoryOf({ entity: Note, actions: ["create", "count"] });
		const fields = blueprintOf((ctx) => ({ through: ctx.string }));
		class Add extends useCaseOf({
			name: "Add",
			blueprint: fields,
			response: fields,
			dependencies: { notes: Notes },
		}) {
			override async execute() {
				const { through } = this.input;
				await this.dependencies.notes.create({ title: through });
				if (through === "repository") await app.repositories.Notes.count();
				if (through === "command") {
					await app.commands.Desk.run("add", { through: "none" });
				}
				return { through };
			}
		}
		const app: {
			readonly repositories: { readonly Notes: { count(): Promise<number> } };
			readonly commands: {
				readonly Desk: {
					run(name: "add", input: { through: string }): Promise<unknown>;
				};
			};
		} = applicationOf({
			name: "desk",
			entities: { Note },
			repositories: { Notes },
			useCases: { Add },
			commands: {
				Desk: commandOf({
					name: "Desk",
					useCases: { add: Add },
					transaction: true,
				}),
			},
			provider: open(),
		});
		for (const through of ["repository", "command"]) {
			const call = watched(app.commands.Desk.run("add", { through }));
			await settle();
			const other = watched(app.repositories.Notes.count());
			jest.advanceTimersByTime(5000);
			await settle();
			expect([call.end, other.end]).toEqual([REFUSED, "done"]);
		}
		expect(await app.repositories.Notes.count()).toBe(0);
	});
});
