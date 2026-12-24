import { describe, expect, expectTypeOf, test } from "bun:test";
import { type IRepositoryProvider, sequenceCounterOf } from "../../adapters";
import {
	applicationOf,
	blueprintOf,
	commandOf,
	type EventDefinition,
	entityOf,
	eventOf,
	ImmutableEntityKey,
	InvalidRepositoryDeclaration,
	InvalidSequence,
	inMemoryProvider,
	jsonSchemaOf,
	listOf,
	openapi,
	outputOf,
	recordOf,
	recordPluginOf,
	repositoryOf,
	Serial,
	StdUseCases,
	sequenceOf,
	toOpenAPI,
	UnsupportedSequence,
	useCaseOf,
	variantOf,
} from "../../index";
import { factoryOf } from "../../testing/index";
import { filePathOf } from "../blueprint/files";
import { assertOwnSequences } from "../entity/sequence";

class Deploy extends entityOf(
	blueprintOf((ctx) => ({
		projectId: ctx.string,
		number: ctx.sequence({ per: "projectId" }),
		note: ctx.optional.string,
	})),
	{ name: "Deploy", change: ["note"], versioned: true },
) {
	move(projectId: string) {
		return this.set("projectId", projectId);
	}
	renumber(number: number) {
		return this.set("number", number);
	}
}

const ACTIONS = [
	"create",
	"findById",
	"findMany",
	"update",
	"delete",
	"count",
] as const;

function deploysOf(provider: IRepositoryProvider = inMemoryProvider()) {
	return repositoryOf({ entity: Deploy, actions: ACTIONS, provider });
}

async function failure(work: () => unknown): Promise<unknown> {
	try {
		await work();
	} catch (error) {
		return error;
	}
	return undefined;
}

/** The first cause of `error` that is a `kind`. */
function causeOf(
	error: unknown,
	kind: abstract new (...args: never[]) => unknown,
): unknown {
	let current = error;
	while (current instanceof Error && !(current instanceof kind)) {
		current = current.cause;
	}
	return current;
}

describe("sequences", () => {
	test("create assigns the next number of each parent (#353)", async () => {
		const Deploys = deploysOf();
		expect(new Deploy({ projectId: "a" }).number).toBeUndefined();
		const made = [];
		for (const projectId of ["a", "a", "b", "a"]) {
			made.push(await Deploys.create({ projectId }));
		}
		expect(made.map(({ number }) => number)).toEqual([1, 2, 1, 3]);
		const stored = await Deploys.findById(made[3]?.id as string);
		expect(stored?.number).toBe(3);
	});

	test("concurrent creates get distinct consecutive numbers (#353)", async () => {
		const Deploys = deploysOf();
		const made = await Promise.all(
			Array.from({ length: 40 }, (_, index) =>
				Deploys.create({ projectId: index % 2 === 0 ? "a" : "b" }),
			),
		);
		for (const project of ["a", "b"]) {
			const numbers = made
				.filter(({ projectId }) => projectId === project)
				.map(({ number }) => number as number);
			expect(numbers.sort((a, b) => a - b)).toEqual(
				Array.from({ length: 20 }, (_, index) => index + 1),
			);
		}
	});

	test("a number given to create is refused, and an update cannot change it (#353)", async () => {
		const Deploys = deploysOf();
		const given = await failure(() =>
			Deploys.create({ projectId: "a", number: 9 }),
		);
		expect(given).toBeInstanceOf(UnsupportedSequence);
		expect(await Deploys.count()).toBe(0);
		const one = await Deploys.create({ projectId: "a" });
		expect(() => one.renumber(7)).toThrow(ImmutableEntityKey);
		expect(() => one.move("b")).toThrow(ImmutableEntityKey);
		for (const change of [{ number: 7 }, { projectId: "b" }]) {
			const rebuilt = new Deploy({
				...(one.toJSON() as object),
				...change,
			} as never);
			expect(await failure(() => Deploys.update(rebuilt))).toBeInstanceOf(
				ImmutableEntityKey,
			);
		}
		one.change.note("ready");
		expect((await Deploys.update(one)).number).toBe(1);
	});

	test("increment does not create an entity with a sequence (#353)", async () => {
		class Counter extends entityOf(
			blueprintOf((ctx) => ({ hits: ctx.integer, number: ctx.sequence() })),
			{ name: "Counter", change: ["hits"] },
		) {}
		const Counters = repositoryOf({
			entity: Counter,
			actions: ["create", "increment"],
		});
		const made = await Counters.create({ hits: 1 });
		expect((await Counters.increment(made, { hits: 2 })).number).toBe(1);
		const id = "0190a1b2-c3d4-7e5f-8a9b-000000000001";
		expect(
			await failure(() => Counters.increment(id, { hits: 1 }, { create: {} })),
		).toBeInstanceOf(UnsupportedSequence);
	});

	test("the number of a deleted last row is not given again (#353)", async () => {
		const Deploys = deploysOf();
		await Deploys.create({ projectId: "a" });
		await Deploys.delete(await Deploys.create({ projectId: "a" }));
		expect((await Deploys.create({ projectId: "a" })).number).toBe(3);
	});

	test("the first number follows the rows stored before the sequence (#353)", async () => {
		const provider = inMemoryProvider();
		class Before extends entityOf(
			blueprintOf((ctx) => ({
				projectId: ctx.string,
				number: ctx.optional.integer,
			})),
			{ name: "Deploy", versioned: true },
		) {}
		const Old = repositoryOf({ entity: Before, actions: ["create"], provider });
		await Old.create({ projectId: "a", number: 4 });
		const unnumbered = await Old.create({ projectId: "a" });
		await Old.create({ projectId: "b", number: 9 });
		const Deploys = deploysOf(provider);
		expect((await Deploys.create({ projectId: "a" })).number).toBe(5);
		expect((await Deploys.create({ projectId: "b" })).number).toBe(10);
		expect((await Deploys.create({ projectId: "c" })).number).toBe(1);
		// A row without a number is still read and updated.
		const old = (await Deploys.findById(unnumbered.id)) as Deploy;
		expect(old.number).toBeUndefined();
		await Deploys.update(old.change.note("kept"));
	});

	test("app.migrate moves the rows of a previous name with their numbers (#353)", async () => {
		const provider = inMemoryProvider();
		class Release extends entityOf(
			blueprintOf((ctx) => ({ number: ctx.optional.integer })),
			{ name: "Release" },
		) {}
		class Version extends entityOf(
			blueprintOf((ctx) => ({ number: ctx.sequence() })),
			{ name: "Version", previousNames: ["Release"] },
		) {}
		const Old = repositoryOf({
			entity: Release,
			actions: ["create"],
			provider,
		});
		for (const number of [undefined, 1, 2, undefined]) {
			await Old.create({ number });
		}
		const Versions = repositoryOf({
			entity: Version,
			actions: ["create", "findMany"],
			provider,
		});
		const App = applicationOf({
			name: "app",
			entities: { Version },
			repositories: { Versions },
			commands: {},
		} as never) as unknown as { migrate(options: object): Promise<unknown> };
		await App.migrate({ mode: "apply" });
		const numbers = (await Versions.findMany()).map(({ number }) => number);
		expect(numbers.sort()).toEqual([1, 2, undefined, undefined]);
		expect((await Versions.create({})).number).toBe(3);
	});

	test("a renamed sequence or per goes on from the rows of the old keys (#353)", async () => {
		const provider = inMemoryProvider();
		class Old extends entityOf(
			blueprintOf((ctx) => ({
				project: ctx.string,
				position: ctx.optional.integer,
			})),
			{ name: "Build" },
		) {}
		const Olds = repositoryOf({ entity: Old, actions: ["create"], provider });
		await Olds.create({ project: "a", position: 4 });
		await Olds.create({ project: "b", position: 7 });
		class Build extends entityOf(
			blueprintOf((ctx) => ({
				projectId: ctx.string.with({ renamedFrom: "project" }),
				number: ctx
					.sequence({ per: "projectId" })
					.with({ renamedFrom: "position" }),
			})),
			{ name: "Build" },
		) {}
		const Builds = repositoryOf({
			entity: Build,
			actions: ["create"],
			provider,
		});
		const next = async (projectId: string) =>
			(await Builds.create({ projectId })).number;
		expect(await next("a")).toBe(5);
		expect(await next("a")).toBe(6);
		expect(await next("b")).toBe(8);
		expect(await next("c")).toBe(1);
	});

	test("a transaction rolled back and a rejected create leave no gap (#353)", async () => {
		const provider = inMemoryProvider();
		class Release extends entityOf(
			blueprintOf((ctx) => ({ tag: ctx.string, number: ctx.sequence() })),
			{ name: "Release", unique: ["tag", "number"] },
		) {}
		const Releases = repositoryOf({
			entity: Release,
			actions: ["create", "findByNumber"],
			provider,
		});
		const context = {
			entity: Release,
			name: "ReleaseRepository",
			unique: ["id", "tag"],
			sequences: { number: {} },
			env: {},
		};
		await Releases.create({ tag: "one" });
		await failure(() => Releases.create({ tag: "one" }));
		await failure(
			async () =>
				await provider.transaction?.(async (child) => {
					await child.insert(context as never, {
						id: "0190a1b2-c3d4-7e5f-8a9b-000000000001",
						tag: "lost",
					});
					throw new Error("rolled back");
				}),
		);
		const two = await Releases.create({ tag: "two" });
		expect(two.number).toBe(2);
		expect((await Releases.findByNumber(2))?.tag).toBe("two");
		await provider.clear("Release");
		expect((await Releases.create({ tag: "one" })).number).toBe(1);
	});

	test("two tenants never share a counter (#353)", async () => {
		class Invoice extends entityOf(
			blueprintOf((ctx) => ({
				tenantId: ctx.string,
				series: ctx.string,
				number: ctx.sequence({ per: "series" }),
				position: ctx.sequence(),
			})),
			{ name: "Invoice" },
		) {}
		const Invoices = repositoryOf({
			entity: Invoice,
			actions: ["create"],
			provider: inMemoryProvider(),
			scope: { key: "tenantId", context: "tenantId" },
		});
		class Bill extends useCaseOf({
			name: "Bill",
			blueprint: blueprintOf((ctx) => ({ series: ctx.string })),
			response: blueprintOf((ctx) => ({
				number: ctx.integer,
				position: ctx.integer,
			})),
			context: blueprintOf((ctx) => ({ tenantId: ctx.string })),
			dependencies: { invoices: Invoices },
		}) {
			override async execute() {
				const { number, position } = await this.dependencies.invoices.create({
					series: this.input.series,
				});
				return { number: number as number, position: position as number };
			}
		}
		const bill = async (tenantId: string, series: string) => {
			const { number, position } = await Bill.run(
				{ series },
				{ context: { tenantId } },
			);
			return [number, position];
		};
		expect(await bill("one", "x")).toEqual([1, 1]);
		expect(await bill("one", "x")).toEqual([2, 2]);
		expect(await bill("one", "y")).toEqual([1, 3]);
		expect(await bill("two", "x")).toEqual([1, 1]);
	});

	test("two repositories that would count apart are refused by the application (#353)", async () => {
		const declare = (
			per: "tenantId" | "teamId" | undefined,
			scopes: readonly (string | undefined)[],
			{ apart = false, actions = ["create"] } = {},
		) => {
			class Invoice extends entityOf(
				blueprintOf((ctx) => ({
					tenantId: ctx.string,
					teamId: ctx.string,
					number: ctx.sequence(per === undefined ? {} : { per }),
				})),
				{ name: "Invoice" },
			) {}
			const shared = inMemoryProvider();
			const [One, Two] = scopes.map((key, index) =>
				repositoryOf({
					entity: Invoice,
					actions: index === 0 ? ["create"] : actions,
					provider: apart ? inMemoryProvider() : shared,
					...(key === undefined ? {} : { scope: { key, context: key } }),
				} as never),
			);
			const parts = { entities: { Invoice }, commands: {} };
			return {
				together: () =>
					applicationOf({
						...parts,
						name: "app",
						repositories: { One, Two },
					} as never),
				inherited: () =>
					applicationOf({
						...parts,
						name: "app",
						extends: [
							applicationOf({
								...parts,
								name: "base",
								repositories: { One },
							} as never),
						],
						repositories: { Two },
					} as never),
			};
		};
		for (const { together, inherited } of [
			declare(undefined, ["tenantId", undefined]),
			declare(undefined, [undefined, "tenantId"]),
			declare("teamId", ["tenantId", undefined]),
			declare(undefined, ["tenantId", "teamId"]),
			declare("tenantId", ["tenantId", "teamId"]),
		]) {
			for (const make of [together, inherited]) {
				const error = (await failure(make)) as InstanceType<
					typeof InvalidRepositoryDeclaration
				>;
				expect(error).toBeInstanceOf(InvalidRepositoryDeclaration);
				expect(JSON.stringify(error.details)).toContain("apart");
			}
		}
		for (const { together, inherited } of [
			declare("tenantId", ["tenantId", undefined]),
			declare(undefined, ["tenantId", "tenantId"]),
			declare(undefined, [undefined, undefined]),
			declare(undefined, ["tenantId", undefined], { apart: true }),
			declare(undefined, ["tenantId", undefined], { actions: ["findMany"] }),
		]) {
			expect(together).not.toThrow();
			expect(inherited).not.toThrow();
		}
	});

	test("counts by the id of an entity, next to a Serial id (#353)", async () => {
		class Project extends entityOf(
			blueprintOf((ctx) => ({ name: ctx.string })),
			{ name: "Project" },
		) {}
		class Version extends entityOf(
			blueprintOf((ctx) => ({
				project: Project,
				number: ctx.sequence({ per: "project" }),
			})),
			{ name: "Version", id: Serial },
		) {}
		const provider = inMemoryProvider();
		const Projects = repositoryOf({
			entity: Project,
			actions: ["create", "findById"],
			provider,
		});
		const Versions = repositoryOf({
			entity: Version,
			actions: ["create"],
			provider,
			relations: [Projects],
		});
		const a = await Projects.create({ name: "a" });
		const b = await Projects.create({ name: "b" });
		const made = [];
		for (const project of [a, b, a]) {
			made.push(await Versions.create({ project }));
		}
		expect(made.map(({ id, number }) => [id, number])).toEqual([
			[1, 1],
			[2, 1],
			[3, 2],
		]);
	});

	test("onCreate waits for the number, and comes before later events (#353)", async () => {
		for (const id of [undefined, Serial]) {
			class Ticket extends entityOf(
				blueprintOf((ctx) => ({ number: ctx.sequence() })),
				{ name: "Ticket", onCreate: () => Raised, ...(id && { id }) },
			) {
				note() {
					this.emit(Noted);
				}
			}
			const Raised: EventDefinition = eventOf(
				"ticket.raised",
				Ticket,
				async () => {},
			);
			const Noted: EventDefinition = eventOf(
				"ticket.noted",
				Ticket,
				async () => {},
			);
			const Tickets = repositoryOf({ entity: Ticket, actions: ["create"] });
			const ticket = new Ticket({});
			ticket.note();
			expect(ticket.pullEvents()).toHaveLength(1);
			ticket.note();
			await Tickets.create(ticket);
			expect(ticket.number).toBe(1);
			expect(ticket.pullEvents().map(({ name }) => name)).toEqual([
				"ticket.raised",
				"ticket.noted",
			]);
		}
	});

	test("counters keep values of two types and two keys apart (#353)", () => {
		const context = (scope?: object) =>
			({
				sequences: { number: { per: "by" } },
				...(scope === undefined ? {} : { scope }),
			}) as never;
		const ids = [
			sequenceCounterOf(context(), "number", { by: 1 }).id,
			sequenceCounterOf(context(), "number", { by: "1" }).id,
			sequenceCounterOf(context({ key: "t" }), "number", { by: "1", t: "a" })
				.id,
			sequenceCounterOf(context({ key: "t" }), "number", { by: "a", t: "1" })
				.id,
		];
		expect(new Set(ids).size).toBe(4);
		expect(
			sequenceCounterOf(context({ key: "by" }), "number", { by: "1" }).id,
		).toBe(ids[1] as string);
	});

	test("a provider without the capability refuses the declaration (#353)", async () => {
		const { insert, findOne, findMany, update, remove, count } =
			inMemoryProvider();
		const plain: IRepositoryProvider = {
			insert,
			findOne,
			findMany,
			update,
			remove,
			count,
		};
		const declare = () =>
			repositoryOf({ entity: Deploy, actions: ["create"], provider: plain });
		expect(declare).toThrow(UnsupportedSequence);
		expect(declare).toThrow(/"number" of Deploy.*capabilities\.sequences/);
		// Without create, nothing is assigned.
		repositoryOf({ entity: Deploy, actions: ["findById"], provider: plain });
		const Unbound = repositoryOf({ entity: Deploy, actions: ["create"] });
		expect(() =>
			applicationOf({
				name: "app",
				entities: { Deploy },
				repositories: { Deploys: Unbound },
				commands: {},
				provider: plain,
			} as never),
		).toThrow(UnsupportedSequence);
	});

	test("an invalid declaration throws (#353)", () => {
		const declare = (
			options: object,
			settings: object = {},
			number: unknown = undefined,
		) => {
			return () =>
				entityOf(
					blueprintOf((ctx) => ({
						projectId: ctx.string,
						maybe: ctx.optional.string,
						secret: ctx.password,
						tags: ctx.listOf(ctx.string),
						number: (number as never) ?? ctx.sequence(options),
					})),
					settings as never,
				);
		};
		for (const make of [
			() => sequenceOf({ by: "projectId" } as never),
			() => sequenceOf({ per: "" }),
			() => sequenceOf(null as never),
			declare({ per: "nope" }),
			declare({ per: "id" }),
			declare({ per: "maybe" }),
			declare({ per: "tags" }),
			declare({ per: "secret" }),
			declare({ per: "number" }),
			declare({ per: "projectId" }, { change: ["projectId"] }),
			declare({ per: "projectId" }, { sensitive: ["projectId"] }),
			declare({}, { change: ["number"] }),
			declare({}, {}, listOf(sequenceOf())),
		]) {
			expect(make).toThrow(InvalidSequence);
		}
		const Numbered = declare({ per: "projectId" }, { unique: ["number"] })();
		expect(() =>
			repositoryOf({ entity: Numbered, actions: ["create"] } as never),
		).toThrow(InvalidRepositoryDeclaration);
		repositoryOf({
			entity: Numbered,
			actions: ["create"],
			scope: { key: "projectId", context: "projectId" },
		} as never);
	});

	test("a sequence that is not a key of the blueprint of the entity throws (#353)", () => {
		const Inside = blueprintOf((ctx) => ({ number: ctx.sequence() }));
		class Part extends recordOf(Inside) {}
		class Numbered extends entityOf(Inside, { name: "Numbered" }) {}
		const holding = (field: unknown) => () =>
			entityOf(
				blueprintOf(() => ({ part: field as typeof Inside })),
				{
					name: "Holder",
				},
			);
		for (const field of [
			Inside,
			listOf(Inside),
			Part,
			blueprintOf(() => ({ deeper: Inside })),
			variantOf("kind", { a: Inside }),
		]) {
			expect(holding(field)).toThrow(InvalidSequence);
		}
		expect(() =>
			entityOf(
				blueprintOf((ctx) => ({ title: ctx.string })),
				{ name: "Plugged", plugins: [recordPluginOf("numbered", Part)] },
			),
		).toThrow(InvalidSequence);
		// Another entity is stored apart, with its own number.
		expect(holding(Numbered)).not.toThrow();
	});

	test("a blueprint held in many places is read once (#353)", () => {
		let reads = 0;
		const Leaf = blueprintOf((ctx) => ({ title: ctx.string }));
		const { properties } = Leaf;
		const counted = new Proxy(Leaf, {
			get(target, key) {
				if (key === "properties") reads += 1;
				return key === "properties" ? properties : Reflect.get(target, key);
			},
		});
		let Tree: typeof Leaf = counted;
		for (let depth = 0; depth < 10; depth++) {
			const Held = Tree;
			Tree = blueprintOf(() => ({
				one: Held,
				two: listOf(Held),
				three: variantOf("kind", { a: Held }),
			})) as never;
		}
		reads = 0;
		assertOwnSequences("Tree", Tree.properties, undefined);
		filePathOf(Tree.properties);
		expect(reads).toBe(2);
	});

	test("the standard create and update take no number (#353)", async () => {
		const Deploys = deploysOf();
		const Command = commandOf({
			name: "Deploys",
			useCases: (ctx) => ({
				add: ctx.create(Deploys),
				edit: ctx.update(Deploys),
			}),
		});
		expectTypeOf<Parameters<typeof Command.run<"add">>[1]>().toEqualTypeOf<{
			readonly projectId: string;
			readonly note?: string | undefined;
		}>();
		const { item } = await Command.run("add", { projectId: "a" });
		expect(item.number).toBe(1);
		for (const attempt of [
			() => Command.run("add", { projectId: "a", number: 7 } as never),
			() => Command.run("edit", { id: item.id, number: 7 } as never),
			() => Command.run("edit", { id: item.id, projectId: "b" } as never),
		]) {
			expect(await failure(attempt)).toBeDefined();
		}
		expect((await Deploys.findById(item.id))?.number).toBe(1);
		expect(() =>
			StdUseCases.context.create(Deploys, {
				values: { number: 3 },
			} as never),
		).toThrow();
	});

	test("a step that builds the entity cannot give the number (#353)", async () => {
		const Deploys = deploysOf();
		const Mass = useCaseOf({
			name: "Mass",
			blueprint: blueprintOf((ctx) => ({
				projectId: ctx.string,
				number: ctx.integer,
			})),
			response: blueprintOf(() => ({ item: Deploy })),
			dependencies: { deploys: Deploys },
			steps: [
				{
					build: Deploy,
					values: { projectId: "$input.projectId", number: "$input.number" },
					as: "built",
				},
				{ create: "deploys", value: "$built", as: "item" },
				{ return: { item: "$item" } },
			],
		} as never) as unknown as { run(input: object): Promise<unknown> };
		const error = await failure(() => Mass.run({ projectId: "a", number: 5 }));
		expect(causeOf(error, UnsupportedSequence)).toBeInstanceOf(
			UnsupportedSequence,
		);
		expect(await Deploys.count()).toBe(0);
	});

	test("OpenAPI leaves it out of inputs and gives it in responses (#353)", () => {
		const Deploys = deploysOf();
		const document = outputOf({
			name: "App",
			commands: [
				commandOf({
					name: "Deploys",
					useCases: (ctx) => ({ add: ctx.create(Deploys) }),
				}),
			],
			pipe: [openapi({ info: { title: "App", version: "1.0.0" } })],
		}).build();
		const text = JSON.stringify(Object.values(document.paths)[0]);
		const operation = Object.values(
			JSON.parse(text) as Record<string, never>,
		)[0] as unknown as {
			requestBody: {
				content: Record<string, { schema: { properties: object } }>;
			};
		};
		const input = operation.requestBody.content["application/json"]?.schema;
		expect(Object.keys(input?.properties ?? {})).toEqual(["projectId", "note"]);
		const schema = toOpenAPI(Deploy) as unknown as {
			properties: Record<string, unknown>;
		};
		expect(schema.properties.number).toMatchObject({
			type: "integer",
			minimum: 1,
			readOnly: true,
		});
		expect(JSON.stringify(document)).toContain('"number":');
		expect(jsonSchemaOf(Deploy)).toMatchObject({
			properties: { number: { readOnly: true } },
		});
	});

	test("describe tells the sequence, and a factory leaves it out (#353)", () => {
		const App = applicationOf({
			name: "app",
			entities: { Deploy },
			repositories: { Deploys: deploysOf() },
			commands: {},
		} as never) as unknown as { describe(): { entities: object } };
		expect(JSON.stringify(App.describe().entities)).toContain(
			'"factory":"sequenceOf","args":{"per":"projectId"}',
		);
		expect(factoryOf(Deploy).input()).not.toHaveProperty("number");
	});
});
