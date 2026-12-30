import { afterEach, describe, expect, test } from "bun:test";
import type { IRepositoryProvider } from "../../adapters";
import {
	ApplicationNotStarted,
	applicationOf,
	blueprintOf,
	commandOf,
	type Exception,
	ExceptionLayers,
	entityOf,
	environmentOf,
	exceptionOf,
	InvalidApplicationDeclaration,
	InvalidApplicationEnvironment,
	InvalidCommandDeclaration,
	inMemoryProvider,
	isProviderFactory,
	logFrom,
	providerFrom,
	repositoryOf,
	resetApplication,
	UnregisteredApplicationReference,
	useCaseOf,
} from "../../index";

const Name = blueprintOf((ctx) => ({ name: ctx.string }));
const Empty = blueprintOf(() => ({}));
class Note extends entityOf(Name) {}
const Notes = repositoryOf({ entity: Note, actions: ["create", "count"] });

const Boom = exceptionOf({
	layer: ExceptionLayers.UseCase,
	name: "Boom",
	message: "boom",
});
class Write extends useCaseOf({
	name: "Write",
	blueprint: Name,
	response: Empty,
	errors: [Boom],
	dependencies: { notes: Notes },
}) {
	override async execute({ notes = this.dependencies.notes } = {}) {
		await notes.create(new Note(this.input));
		if (this.input.name === "boom") throw new Boom({ source: "Write" });
		return {};
	}
}

/** An environment reading from `variables`, which a test can change. */
const variablesOf = (variables: Record<string, string | undefined>) => ({
	variables,
	source: () => variables,
});

const failureOf = async (run: () => Promise<unknown>) => {
	try {
		await run();
	} catch (error) {
		return error as { name: string; details: unknown; layer: string };
	}
	throw new Error("did not throw");
};

// Each start makes its application the started one of the process.
afterEach(() => resetApplication());

describe("start", () => {
	test("validates every environment at once", async () => {
		const database = variablesOf({});
		const Database = environmentOf(
			blueprintOf((ctx) => ({ DATABASE_URL: ctx.url })),
			{ source: database.source },
		);
		const Mail = environmentOf(
			blueprintOf((ctx) => ({ FROM: ctx.email, PORT: ctx.integer })),
			{ source: () => ({ FROM: "nope" }) },
		);
		const Fine = environmentOf(
			blueprintOf((ctx) => ({ A: ctx.string })),
			{
				source: () => ({ A: "a" }),
			},
		);
		const app = applicationOf({
			name: "a",
			environments: { Database, Mail, Fine },
		});
		expect(app.started).toBe(false);
		const error = await failureOf(() => app.start());
		expect(error).toBeInstanceOf(InvalidApplicationEnvironment);
		expect(error.layer).toBe(ExceptionLayers.Environment);
		expect(error.details).toEqual({
			environments: { Database: ["DATABASE_URL"], Mail: ["FROM", "PORT"] },
		});
		expect(app.started).toBe(false);
	});

	test("names the variables when the error of an environment wraps InvalidEnvironment", async () => {
		const Database = environmentOf(
			blueprintOf((ctx) => ({ DATABASE_URL: ctx.string })),
			{ source: () => ({}) },
		);
		const Wrapped = Object.freeze({
			...Database,
			load: (): never => {
				try {
					Database.load();
				} catch (error) {
					throw (error as Exception).propagate({
						layer: ExceptionLayers.Environment,
						source: "wrapped",
						name: "Wrapped",
					});
				}
				throw new Error("unreachable");
			},
		});
		const app = applicationOf({
			name: "a",
			environments: { Database: Wrapped },
		});
		const error = await failureOf(() => app.start());
		expect(error.details).toEqual({
			environments: { Database: ["DATABASE_URL"] },
		});
	});

	test("is idempotent, and gives the application", async () => {
		const app = applicationOf({ name: "a" });
		const first = app.start();
		expect(app.start()).toBe(first);
		expect(await first).toBe(app);
		expect(app.started).toBe(true);
	});

	test("an application with a provider object needs no start", async () => {
		const app = applicationOf({
			name: "a",
			entities: { Note },
			repositories: { Notes },
			provider: inMemoryProvider(),
		});
		await app.repositories.Notes.create({ name: "n" });
		expect(await app.repositories.Notes.count()).toBe(1);
	});
});

describe("providerFrom", () => {
	const Database = environmentOf(
		blueprintOf((ctx) => ({ DATABASE_URL: ctx.url })),
		{ source: () => ({ DATABASE_URL: "memory://notes" }) },
	);
	const made: { url: string; provider: IRepositoryProvider; closed: number }[] =
		[];
	const factory = providerFrom(Database, async (env) => {
		const provider: IRepositoryProvider = {
			...inMemoryProvider(),
			close: () => {
				entry.closed++;
			},
		};
		const entry = { url: env.DATABASE_URL, provider, closed: 0 };
		made.push(entry);
		return provider;
	});
	const appOf = () =>
		applicationOf({
			name: "notes",
			entities: { Note },
			environments: { Database },
			repositories: { Notes },
			useCases: { Write },
			exceptions: { Boom },
			provider: factory,
		});

	test("is a frozen factory of the environments", () => {
		expect(isProviderFactory(factory)).toBe(true);
		expect(isProviderFactory(inMemoryProvider())).toBe(false);
		expect(factory.environments).toEqual([Database]);
		expect(Object.isFrozen(factory)).toBe(true);
		for (const make of [
			() => providerFrom({} as never, () => inMemoryProvider()),
			() => providerFrom([Database, Database], () => inMemoryProvider()),
			() => providerFrom(Database, "x" as never),
		]) {
			expect(make).toThrow(InvalidApplicationDeclaration);
		}
	});

	test("calls before start throw ApplicationNotStarted", async () => {
		made.length = 0;
		const app = appOf();
		const error = await failureOf(() => app.repositories.Notes.count());
		expect(error.name).toBe(ApplicationNotStarted.name);
		expect(made).toHaveLength(0);
	});

	test("start makes the provider once, from the variables", async () => {
		made.length = 0;
		const app = appOf();
		await Promise.all([app.start(), app.start()]);
		expect(made.map(({ url }) => url)).toEqual(["memory://notes"]);
		await app.repositories.Notes.create({ name: "a" });
		expect(await app.repositories.Notes.count()).toBe(1);
		// the writes went to the provider made on start
		const provider = made[0]?.provider as IRepositoryProvider;
		expect(
			await provider.count({ entity: Note, name: "NoteRepository" } as never),
		).toBe(1);
		await new (app.useCases.Write as typeof Write)({ name: "b" }).execute();
		expect(await app.repositories.Notes.count()).toBe(2);
	});

	test("stop closes it; the next start makes another", async () => {
		made.length = 0;
		const app = appOf();
		await app.start();
		await app.repositories.Notes.create({ name: "a" });
		await app.stop();
		expect(app.started).toBe(false);
		expect(made[0]?.closed).toBe(1);
		const error = await failureOf(() => app.repositories.Notes.count());
		expect(error.name).toBe(ApplicationNotStarted.name);
		await app.start();
		expect(made).toHaveLength(2);
		expect(await app.repositories.Notes.count()).toBe(0);
	});

	test("its environments must be registered", () => {
		expect(() =>
			applicationOf({
				name: "a",
				entities: { Note },
				repositories: { Notes },
				provider: factory,
			}),
		).toThrow(UnregisteredApplicationReference);
	});

	test("a failed start can be tried again", async () => {
		const database = variablesOf({});
		const Late = environmentOf(
			blueprintOf((ctx) => ({ URL: ctx.url })),
			{
				source: database.source,
			},
		);
		let creates = 0;
		const app = applicationOf({
			name: "a",
			environments: { Late },
			provider: providerFrom(Late, () => {
				creates++;
				return inMemoryProvider();
			}),
		});
		await expect(app.start()).rejects.toThrow(InvalidApplicationEnvironment);
		expect(creates).toBe(0);
		database.variables.URL = "https://example.com";
		// the environment keeps no failed read
		await app.start();
		expect(creates).toBe(1);
		expect(app.started).toBe(true);
	});

	test("create must give a provider", async () => {
		const app = applicationOf({
			name: "a",
			environments: { Database },
			provider: providerFrom(Database, () => undefined as never),
		});
		await expect(app.start()).rejects.toThrow(InvalidApplicationDeclaration);
	});

	test("transactions run on the provider made on start", async () => {
		made.length = 0;
		const Writes = commandOf({
			name: "Writes",
			useCases: { write: Write },
			transaction: true,
		});
		const app = applicationOf({
			name: "notes",
			entities: { Note },
			environments: { Database },
			repositories: { Notes },
			useCases: { Write },
			commands: { Writes },
			exceptions: { Boom },
			provider: factory,
		});
		await app.start();
		await app.commands.Writes.run("write", { name: "kept" });
		await expect(
			app.commands.Writes.run("write", { name: "boom" }),
		).rejects.toThrow();
		expect(await app.repositories.Notes.count()).toBe(1);
	});

	test("start fails when the provider has no transactions a command needs", async () => {
		const Writes = commandOf({
			name: "Writes",
			useCases: { write: Write },
			transaction: true,
		});
		const { transaction: _, ...plain } = inMemoryProvider();
		const app = applicationOf({
			name: "notes",
			entities: { Note },
			environments: { Database },
			repositories: { Notes },
			useCases: { Write },
			commands: { Writes },
			exceptions: { Boom },
			provider: providerFrom(Database, () => plain as IRepositoryProvider),
		});
		await expect(app.start()).rejects.toThrow(InvalidCommandDeclaration);
		expect(app.started).toBe(false);
	});

	test("start fails when the provider does not add up and a repository declares aggregate (#663)", async () => {
		const Counted = repositoryOf({ entity: Note, actions: ["aggregate"] });
		const given = inMemoryProvider();
		const app = applicationOf({
			name: "counted",
			entities: { Note },
			environments: { Database },
			repositories: { Counted },
			provider: providerFrom(
				Database,
				() =>
					({
						...given,
						capabilities: { ...given.capabilities, aggregates: false },
					}) as IRepositoryProvider,
			),
		});
		await expect(app.start()).rejects.toThrow(
			"The provider made on start does not add up its rows (capabilities.aggregates), which the aggregate of Counted needs.",
		);
		expect(app.started).toBe(false);
	});

	test("start fails when the provider does not search and a repository declares search (#662)", async () => {
		const Counted = repositoryOf({
			entity: Note,
			actions: ["search"],
			indexes: { words: { where: [], search: ["name"] } },
		});
		const given = inMemoryProvider();
		const app = applicationOf({
			name: "counted",
			entities: { Note },
			environments: { Database },
			repositories: { Counted },
			provider: providerFrom(
				Database,
				() =>
					({
						...given,
						capabilities: { ...given.capabilities, search: false },
					}) as IRepositoryProvider,
			),
		});
		await expect(app.start()).rejects.toThrow(
			"The provider made on start does not search the words of its rows (capabilities.search), which the search of Counted needs.",
		);
		expect(app.started).toBe(false);
	});

	test("start fails when the provider does not read by cursor and a repository declares findCursor", async () => {
		const Paged = repositoryOf({
			entity: Note,
			actions: ["create", "findCursor"],
		});
		const { capabilities: _, ...plain } = inMemoryProvider();
		const app = applicationOf({
			name: "paged",
			entities: { Note },
			environments: { Database },
			repositories: { Paged },
			provider: providerFrom(Database, () => plain as IRepositoryProvider),
		});
		const error = await app.start().then(
			() => undefined,
			(error: Error) => error,
		);
		expect(error).toBeInstanceOf(InvalidApplicationDeclaration);
		expect(error?.message).toBe(
			"The provider made on start does not read by cursor (capabilities.keyset), which the findCursor of Paged needs.",
		);
		expect(app.started).toBe(false);
		const keyset = applicationOf({
			name: "keyset",
			entities: { Note },
			environments: { Database },
			repositories: { Paged },
			provider: providerFrom(Database, () => inMemoryProvider()),
		});
		await keyset.start();
		expect(keyset.started).toBe(true);
		await keyset.stop();
	});

	test("an extending application shares the provider", async () => {
		made.length = 0;
		const base = appOf();
		const extended = applicationOf({ name: "more", extends: [base] });
		await extended.start();
		expect(made).toHaveLength(1);
		await base.start({ register: false });
		expect(made).toHaveLength(1);
		await extended.repositories.Notes.create({ name: "a" });
		expect(await base.repositories.Notes.count()).toBe(1);
	});

	/** An application whose providers log when made and closed; `gate` holds back the first of each. */
	const loggedApp = (
		gate: { made?: Promise<unknown>; closed?: Promise<unknown> } = {},
	) => {
		const log: string[] = [];
		let count = 0;
		const app = applicationOf({
			name: "logged",
			entities: { Note },
			repositories: { Notes },
			provider: providerFrom([], async () => {
				const name = ++count;
				if (name === 1) await gate.made;
				log.push(`made ${name}`);
				return {
					...inMemoryProvider(),
					close: async () => {
						if (name === 1) await gate.closed;
						log.push(`closed ${name}`);
					},
				};
			}),
		});
		return { app, log };
	};

	test("a start during the stop starts again, with a provider of its own", async () => {
		const closing = Promise.withResolvers<void>();
		const { app, log } = loggedApp({ closed: closing.promise });
		await app.start();
		const stop = app.stop();
		const again = app.start();
		expect(app.start()).toBe(again);
		await again;
		expect(log).toEqual(["made 1", "made 2"]);
		closing.resolve();
		await stop;
		expect(log).toEqual(["made 1", "made 2", "closed 1"]);
		expect(app.started).toBe(true);
		await app.repositories.Notes.create({ name: "a" });

		// A stop after that start ends it, even when it had only begun.
		const second = app.stop();
		const late = app.start();
		await Promise.all([second, late, app.stop()]);
		expect(app.started).toBe(false);
		expect(log.filter((line) => line.startsWith("made"))).toHaveLength(3);
		expect(log.filter((line) => line.startsWith("closed"))).toHaveLength(3);
	});

	test("a close that never ends, or that awaits a start, holds no start back", async () => {
		for (const close of [
			() => new Promise<void>(() => {}),
			(app: { start(): Promise<unknown> }) => app.start(),
		]) {
			let count = 0;
			const app = applicationOf({
				name: "held",
				entities: { Note },
				repositories: { Notes },
				provider: providerFrom([], (): IRepositoryProvider => {
					const first = ++count === 1;
					return {
						...inMemoryProvider(),
						close: async () => {
							if (first) await close(app);
						},
					};
				}),
			});
			await app.start();
			void app.stop();
			await app.start();
			expect(app.started).toBe(true);
			await app.repositories.Notes.create({ name: "a" });
			await app.stop();
			expect(app.started).toBe(false);
		}
	});

	test("the log of a start is kept when the stop before it ends later", async () => {
		const closing = Promise.withResolvers<void>();
		let closes = 0;
		const messages: string[] = [];
		const app = applicationOf({
			name: "log",
			provider: {
				...inMemoryProvider(),
				close: async () => {
					if (++closes === 1) await closing.promise;
				},
			},
			log: logFrom(() => ({
				providers: [
					{ name: "list", write: ({ event }) => void messages.push(event) },
				],
			})),
		});
		await app.start();
		const stop = app.stop();
		await app.start();
		closing.resolve();
		await stop;
		app.logger.info("kept");
		expect(messages).toEqual(["kept"]);
		await app.stop();
		app.logger.info("dropped");
		expect(messages).toEqual(["kept"]);
	});

	test("a stop flushes the log of its start, also when another start came after", async () => {
		const closing = Promise.withResolvers<void>();
		const flushed: number[] = [];
		let count = 0;
		const app = applicationOf({
			name: "flush",
			provider: providerFrom([], () => ({
				...inMemoryProvider(),
				close: () => closing.promise,
			})),
			log: logFrom(() => {
				const life = ++count;
				return {
					providers: [
						{
							name: "list",
							write: () => {},
							flush: async () => void flushed.push(life),
						},
					],
				};
			}),
		});
		await app.start();
		const stop = app.stop();
		await app.start();
		closing.resolve();
		await stop;
		expect(flushed).toEqual([1]);
		await app.stop();
		expect(flushed).toEqual([1, 2]);
	});

	test("a stop during the start ends it", async () => {
		const making = Promise.withResolvers<void>();
		const { app, log } = loggedApp({ made: making.promise });
		const start = app.start();
		const stop = app.stop();
		making.resolve();
		await Promise.all([start, stop]);
		expect(app.started).toBe(false);
		expect(log).toEqual(["made 1", "closed 1"]);
		await expect(app.repositories.Notes.count()).rejects.toThrow(
			ApplicationNotStarted,
		);
	});

	test("several starts and stops at once end as the last one asked", async () => {
		const { app, log } = loggedApp();
		const open = () =>
			log.filter((line) => line.startsWith("made")).length -
			log.filter((line) => line.startsWith("closed")).length;
		await app.start();
		await Promise.all([
			app.stop(),
			app.stop(),
			app.start(),
			app.start(),
			app.stop(),
			app.start(),
		]);
		expect(app.started).toBe(true);
		expect(open()).toBe(1);
		await app.repositories.Notes.create({ name: "a" });
		await Promise.all([app.stop(), app.start(), app.stop(), app.stop()]);
		expect(app.started).toBe(false);
		expect(open()).toBe(0);
	});

	test("a start that fails leaves the one after it alone", async () => {
		let count = 0;
		const app = applicationOf({
			name: "retried",
			entities: { Note },
			repositories: { Notes },
			provider: providerFrom([], async () => {
				if (++count === 1) throw new Error("cannot connect");
				return inMemoryProvider();
			}),
		});
		const first = app.start();
		const stop = app.stop();
		const second = app.start();
		await expect(first).rejects.toThrow("cannot connect");
		await stop;
		expect(app.start()).toBe(second);
		await second;
		expect(app.started).toBe(true);
		expect(count).toBe(2);
		await app.repositories.Notes.create({ name: "a" });
		await app.stop();
	});

	test("a stop that fails and nobody awaits is an unhandled rejection (#484)", async () => {
		// In a process of its own: this one would fail with it.
		const script = `
			import { applicationOf, inMemoryProvider } from ${JSON.stringify(Bun.fileURLToPath(new URL("../../index.ts", import.meta.url)))};
			process.on("unhandledRejection", (error) => console.log("unhandled: " + error.message));
			const app = applicationOf({
				name: "silent",
				provider: {
					...inMemoryProvider(),
					close: async () => {
						throw new Error("cannot close");
					},
				},
			});
			await app.start();
			void app.stop();
			await app.start();
			await new Promise((resolve) => setImmediate(resolve));
		`;
		const child = Bun.spawn([process.execPath, "-e", script], {
			stdout: "pipe",
		});
		expect(await new Response(child.stdout).text()).toBe(
			"unhandled: cannot close\n",
		);
	});

	test("a start after a stop that failed starts", async () => {
		let closes = 0;
		const app = applicationOf({
			name: "failing",
			provider: {
				...inMemoryProvider(),
				close: async () => {
					if (++closes === 1) throw new Error("cannot close");
				},
			},
		});
		await app.start();
		const stop = app.stop();
		const again = app.start();
		await expect(stop).rejects.toThrow("cannot close");
		await again;
		expect(app.started).toBe(true);
		await app.stop();
		expect(app.started).toBe(false);
	});

	test("stop closes a provider object that has close", async () => {
		let closed = 0;
		const app = applicationOf({
			name: "a",
			provider: { ...inMemoryProvider(), close: () => void closed++ },
		});
		await app.start();
		await app.stop();
		expect(closed).toBe(1);
	});
});
