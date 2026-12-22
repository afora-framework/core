import { describe, expect, test } from "bun:test";
import {
	applicationOf,
	blueprintOf,
	commandOf,
	ExceptionLayers,
	entityOf,
	exceptionOf,
	type InvalidUseCaseStep,
	inMemoryProvider,
	memoryTracer,
	repositoryOf,
	type ServiceScope,
	serviceOf,
	useCaseOf,
} from "../../../index";
import { RUNNERS } from "./steps.fixtures";

const Unavailable = exceptionOf({
	layer: ExceptionLayers.Service,
	name: "Unavailable",
	message: "unavailable",
});
class Entry extends entityOf(
	blueprintOf((ctx) => ({ title: ctx.string })),
	{ change: ["title"] },
) {}

interface Search {
	index(entry: Entry): Promise<{ readonly position: number }>;
}
interface Files {
	put(key: string, body: string, options?: { type: string }): Promise<string>;
}
const SearchService = serviceOf<Search>("search");
const FilesService = serviceOf<Files>("files");
const Input = blueprintOf((ctx) => ({ id: ctx.string, title: ctx.string }));
const Nothing = blueprintOf(() => ({}));

/** Services in memory, each with a member of its own that its method reads through `this`. */
function memoryServices() {
	const search = {
		titles: [] as string[],
		async index(entry: Entry) {
			this.titles.push(entry.title);
			return { position: this.titles.length };
		},
	};
	const files = {
		stored: new Map<string, string>(),
		async put(key: string, body: string) {
			this.stored.set(key, body);
			return `file:${key}`;
		},
	};
	return { search, files };
}

describe.each(RUNNERS)("the service step, on %s", (_, { useCaseOf }) => {
	function cms(transaction = false) {
		const Entries = repositoryOf({
			entity: Entry,
			actions: ["create", "findById", "update"],
		});
		class Edit extends useCaseOf({
			name: "Edit",
			blueprint: Input,
			response: blueprintOf((ctx) => ({
				position: ctx.integer,
				file: ctx.string,
			})),
			dependencies: {
				entries: Entries,
				search: SearchService,
				files: FilesService,
			},
			errors: [Unavailable],
			strictSteps: true,
			steps: [
				{ find: "entries.findById", args: ["$input.id"], as: "entry" },
				{ ensure: "exists", value: "$entry", error: Unavailable },
				{ change: "$entry", key: "title", value: "$input.title" },
				{ update: "entries", value: "$entry", as: "saved" },
				{ service: "search.index", args: ["$saved"], as: "indexed" },
				{
					service: "files.put",
					args: ["$input.id", "$input.title"],
					as: "file",
					catch: { TypeError: Unavailable },
				},
				{ return: { position: "$indexed.position", file: "$file" } },
			],
		}) {}
		const services = memoryServices();
		const scopes: ServiceScope[] = [];
		const trace = memoryTracer();
		const App = applicationOf({
			name: "cms",
			provider: inMemoryProvider(),
			entities: { Entry },
			repositories: { Entries },
			exceptions: { Unavailable },
			useCases: { Edit },
			commands: {
				Cms: commandOf({
					name: "Cms",
					useCases: { edit: Edit },
					context: blueprintOf((ctx) => ({ userId: ctx.string })),
					transaction,
				}),
			},
			services: {
				search: (scope) => {
					scopes.push(scope);
					return services.search;
				},
				files: () => services.files,
			},
			trace,
		});
		const edit = async () => {
			const { id } = await App.repositories.Entries.create(
				new Entry({ title: "a" }),
			);
			const result = await App.commands.Cms.run(
				"edit",
				{ id, title: "b" },
				{ context: { userId: "u1" } },
			).catch((error: Error) => error);
			return { id, result };
		};
		return { App, services, scopes, trace, edit };
	}

	test("a use case indexes what it updated and stores a file (#356)", async () => {
		const { edit, services, scopes } = cms();
		const { id, result } = await edit();
		expect(result).toEqual({ position: 1, file: `file:${id}` });
		expect(services.search.titles).toEqual(["b"]);
		expect([...services.files.stored]).toEqual([[id, "b"]]);
		// The factory gets the context of the call, once.
		expect(scopes.map(({ context }) => context)).toEqual([{ userId: "u1" }]);
	});

	test("an override of execute takes the place of the service (#356)", async () => {
		const { App, services, scopes } = cms();
		const { id } = await App.repositories.Entries.create(
			new Entry({ title: "a" }),
		);
		const result = await new App.useCases.Edit({ id, title: "b" }).execute({
			search: { index: async () => ({ position: 9 }) },
		});
		expect(result).toMatchObject({ position: 9 });
		expect(services.search.titles).toEqual([]);
		expect(scopes).toEqual([]);
	});

	test("its call has a span under the one of the step (#356)", async () => {
		const { edit, trace } = cms();
		await edit();
		const step = trace.spans.find(
			({ name }) => name === "step indexed (service)",
		);
		expect(step?.attributes).toMatchObject({
			"afora.step.kind": "service",
			"afora.step.position": "4",
		});
		const call = trace.spans.find(
			({ name }) => name === "service search.index",
		);
		expect(call?.parent).toBe(step as NonNullable<typeof step>);
	});

	test("catch translates its errors, and a transaction does not cover it (#356)", async () => {
		const { App, edit, services } = cms(true);
		services.files.put = async () => {
			throw new TypeError("disk");
		};
		const { id, result } = await edit();
		expect(result).toMatchObject({ name: "Unavailable" });
		// The update is undone, and what was indexed stays.
		expect((await App.repositories.Entries.findById(id))?.title).toBe("a");
		expect(services.search.titles).toEqual(["b"]);
	});

	test("retry runs it again (#356)", async () => {
		let calls = 0;
		class Ping extends useCaseOf({
			name: "Ping",
			blueprint: Nothing,
			response: blueprintOf((ctx) => ({ calls: ctx.integer })),
			dependencies: { api: serviceOf<{ ping(): number }>("api") },
			steps: [
				{
					service: "api.ping",
					retry: { times: 2, when: ["TypeError"] },
					as: "calls",
				},
				{ return: { calls: "$calls" } },
			],
		}) {}
		const api = {
			ping: () => {
				calls++;
				if (calls < 3) throw new TypeError("again");
				return calls;
			},
		};
		expect(await new Ping({}).execute({ api })).toEqual({ calls: 3 });
	});

	test("a method the service does not have, or that every function has, fails when it runs (#356)", async () => {
		const calling = (service: `api.${string}`) =>
			class Ping extends useCaseOf({
				name: "Ping",
				blueprint: Nothing,
				response: Nothing,
				dependencies: { api: serviceOf("api") },
				steps: [{ service }, { return: {} }],
			}) {};
		const outcome = async (service: `api.${string}`, api: unknown) => {
			try {
				return await new (calling(service))({}).execute({ api });
			} catch (error) {
				return (error as { origin: unknown }).origin;
			}
		};
		const reason = {
			name: "InvalidUseCaseStep",
			details: { index: 0, code: "invalid_target" },
		};
		expect(await outcome("api.nope", {})).toMatchObject(reason);
		expect(await outcome("api.nope", null)).toMatchObject(reason);
		expect(await outcome("api.call", () => 1)).toMatchObject(reason);
		expect(await outcome("api.size", new Map())).toMatchObject(reason);
		expect(await outcome("api.clear", new Map([[1, 1]]))).toEqual({});
		// As for a hand-written execute, when no application gives it.
		const unbound = await new (calling("api.ping"))({})
			.execute()
			.catch((error: Error) => error);
		expect(unbound).toMatchObject({ name: "ServiceNotBound" });
	});
});

test("what is wrong in one is said at declaration (#356)", () => {
	const declared = (step: object, dependencies: object = {}) => {
		try {
			useCaseOf({
				name: "Wrong",
				blueprint: Input,
				response: Nothing,
				dependencies: { search: SearchService, ...dependencies } as never,
				steps: [step, { return: {} }] as never,
			});
			return undefined;
		} catch (error) {
			const { details } = error as InstanceType<typeof InvalidUseCaseStep>;
			return `${details?.code}@${details?.index}`;
		}
	};
	const args = ["$input.id"];
	expect(declared({ service: "search.index", args })).toBeUndefined();
	for (const service of ["search", "search.", "a.b.c", 1]) {
		expect(declared({ service })).toBe("invalid_step@0");
	}
	for (const method of ["constructor", "__proto__", "toString", "a-b", "$a"]) {
		expect(declared({ service: `search.${method}` })).toBe("invalid_step@0");
	}
	expect(declared({ service: "nope.index" })).toBe("unknown_dependency@0");
	const entries = repositoryOf({ entity: Entry, actions: ["count"] });
	expect(declared({ service: "entries.count" }, { entries })).toBe(
		"unknown_dependency@0",
	);
	expect(declared({ service: "search.index", input: {} })).toBe(
		"invalid_step@0",
	);
	expect(declared({ service: "search.index", args: ["$nope"] })).toBe(
		"unbound_reference@0",
	);
});

test("describe() gives it as data (#356)", () => {
	class Index extends useCaseOf({
		name: "Index",
		blueprint: Input,
		response: Nothing,
		dependencies: { search: serviceOf("search") },
		steps: [
			{ service: "search.index", args: ["$input"], as: "indexed" },
			{ return: {} },
		],
	}) {}
	const App = applicationOf({
		name: "index",
		useCases: { Index },
		services: { search: () => ({}) },
	});
	expect(App.describe().useCases.Index?.implementation).toEqual({
		kind: "steps",
		steps: [
			{ service: "search.index", args: ["$input"], as: "indexed" },
			{ return: {} },
		],
	});
});

test("strictSteps types its method, its args and its result (#356)", () => {
	const settings = {
		name: "Typed",
		blueprint: Input,
		response: blueprintOf((ctx) => ({ file: ctx.string })),
		dependencies: { files: FilesService },
		strictSteps: true,
	} as const;
	const done = { return: { file: "$file" } } as const;
	const typed = [
		useCaseOf({
			...settings,
			steps: [
				{ service: "files.put", args: ["$input.id", "a"], as: "file" },
				done,
			],
		}),
		useCaseOf({
			...settings,
			steps: [
				// @ts-expect-error the service has no such method
				{ service: "files.nope", as: "file" },
				done,
			],
		}),
		useCaseOf({
			...settings,
			steps: [
				// @ts-expect-error a number is not the body
				{ service: "files.put", args: ["$input.id", 1], as: "file" },
				done,
			],
		}),
		useCaseOf({
			...settings,
			steps: [
				// @ts-expect-error put takes two arguments at least
				{ service: "files.put", args: ["$input.id"], as: "file" },
				done,
			],
		}),
		useCaseOf({
			...settings,
			steps: [
				// @ts-expect-error put needs its arguments
				{ service: "files.put", as: "file" },
				done,
			],
		}),
		useCaseOf({
			...settings,
			steps: [
				{ service: "files.put", args: ["$input.id", "a"], as: "file" },
				// @ts-expect-error put gives a text, which has no such key
				{ return: { file: "$file.nope" } },
			],
		}),
	];
	expect(typed).toHaveLength(6);
});

test("strictSteps types what an include in a try gives to it (#356, #355, #607)", () => {
	const Entries = repositoryOf({
		entity: Entry,
		provider: inMemoryProvider(),
		actions: ["findById"],
	});
	class Note extends entityOf(
		blueprintOf((ctx) => ({ entryId: ctx.string })),
	) {}
	const Notes = repositoryOf({
		entity: Note,
		provider: inMemoryProvider(),
		actions: ["count"],
		parents: { entryId: { repository: Entries, onDelete: "restrict" } },
	});
	const settings = {
		name: "Typed",
		blueprint: Input,
		response: blueprintOf((ctx) => ({ position: ctx.number })),
		dependencies: { entries: Entries, notes: Notes, search: SearchService },
		errors: [Unavailable],
		strictSteps: true,
	} as const;
	const find = {
		find: "entries.findById",
		args: ["$input.id"],
		include: { notes: { count: true } },
		as: "entry",
	} as const;
	const exists = {
		ensure: "exists",
		value: "$entry",
		error: Unavailable,
	} as const;
	const done = { return: { position: "$indexed.position" } } as const;
	const failed = [{ steps: [{ return: { position: 0 } }] }] as const;
	const typed = [
		useCaseOf({
			...settings,
			steps: [
				{
					try: [
						find,
						exists,
						{ service: "search.index", args: ["$entry.entity"], as: "indexed" },
						done,
					],
					catch: failed,
				},
			],
		}),
		useCaseOf({
			...settings,
			steps: [
				{
					try: [
						find,
						exists,
						// @ts-expect-error the number of notes is not an entry
						{ service: "search.index", args: ["$entry.notes"], as: "indexed" },
						done,
					],
					catch: failed,
				},
			],
		}),
	];
	expect(typed).toHaveLength(2);
});
