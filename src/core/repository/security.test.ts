import { describe, expect, test } from "bun:test";
import type { IRepositoryProvider } from "../../adapters";
import {
	applicationOf,
	blueprintOf,
	Exception,
	ExceptionLayers,
	entityOf,
	exceptionOf,
	InvalidApplicationDeclaration,
	InvalidRepositoryQuery,
	InvalidUseCaseDependencies,
	inMemoryProvider,
	RepositoryScopeRequired,
	repositoryOf,
	useCaseOf,
} from "../../index";

class Member extends entityOf(
	blueprintOf((ctx) => ({
		name: ctx.string,
		email: ctx.email,
		code: ctx.optional.string,
		team: ctx.optional.string,
	})),
	{ name: "Member", unique: ["email", "code"] },
) {}

class Task extends entityOf(
	blueprintOf((ctx) => ({ title: ctx.string, owner: Member })),
	{ name: "Task" },
) {}

/** A repository whose provider counts the reads it is asked for. */
async function seeded() {
	const Members = repositoryOf({
		entity: Member,
		actions: ["findByCode", "findManyByTeam", "findById", "create"],
	});
	await Members.create({ name: "Ana", email: "ana@example.com" });
	await Members.create({
		name: "Bia",
		email: "bia@example.com",
		code: "code-bia",
		team: "core",
	});
	return Members;
}

describe("SEC-20: findBy<Key> and findManyBy<Key> with a missing value", () => {
	test("SEC-20: findBy<Key>(undefined) and findBy<Key>(null) give undefined", async () => {
		const Members = await seeded();
		expect(await Members.findByCode(undefined as never)).toBeUndefined();
		expect(await Members.findByCode(null as never)).toBeUndefined();
		expect((await Members.findByCode("code-bia"))?.name).toBe("Bia");
	});

	test("SEC-20: findManyBy<Key>(undefined) and findManyBy<Key>(null) give no entity", async () => {
		const Members = await seeded();
		expect(await Members.findManyByTeam(undefined as never)).toEqual([]);
		expect(await Members.findManyByTeam(null as never)).toEqual([]);
		expect(await Members.findManyByTeam("core")).toHaveLength(1);
	});

	test("SEC-20: the provider is not asked for a missing value", async () => {
		const reads: string[] = [];
		const Members = await seeded();
		const provider = (Members as unknown as { provider: IRepositoryProvider })
			.provider;
		const original = { findOne: provider.findOne, findMany: provider.findMany };
		provider.findOne = (...args) => {
			reads.push("findOne");
			return original.findOne.apply(provider, args);
		};
		provider.findMany = (...args) => {
			reads.push("findMany");
			return original.findMany.apply(provider, args);
		};
		await Members.findByCode(undefined as never);
		await Members.findManyByTeam(null as never);
		expect(reads).toEqual([]);
	});

	test("SEC-20: a declarative use case given no value finds nothing", async () => {
		const Members = await seeded();
		const NotFound = exceptionOf({
			layer: ExceptionLayers.UseCase,
			name: "NotFound",
			message: "No member has this code.",
		});
		class WhoseCode extends useCaseOf({
			name: "WhoseCode",
			blueprint: blueprintOf((ctx) => ({ code: ctx.optional.string })),
			response: blueprintOf((ctx) => ({ email: ctx.string })),
			dependencies: { members: Members },
			errors: [NotFound],
			steps: [
				{ find: "members.findByCode", args: ["$input.code"], as: "found" },
				{ ensure: "exists", value: "$found", error: NotFound },
				{ return: { email: "$found.email" } },
			],
		}) {}
		const run = async (input: object) => {
			try {
				return await new WhoseCode(input as never).execute();
			} catch (error) {
				return (error as Error).name;
			}
		};
		expect(await run({ code: "code-bia" })).toEqual({
			email: "bia@example.com",
		});
		expect(await run({})).toBe("NotFound");
	});

	test("SEC-20: findBy<Key> still takes an entity or its id for a reference key", async () => {
		const Members = await seeded();
		const owner = await Members.create({
			name: "Caio",
			email: "caio@example.com",
		});
		const Tasks = repositoryOf({
			entity: Task,
			actions: ["findManyByOwner", "create"],
			relations: [Members],
		});
		await Tasks.create({ title: "Ship", owner });
		expect(await Tasks.findManyByOwner(owner)).toHaveLength(1);
		expect(await Tasks.findManyByOwner(owner.id)).toHaveLength(1);
		expect(await Tasks.findManyByOwner(undefined as never)).toEqual([]);
	});
});

describe("SEC-21: findBy<Key> and findManyBy<Key> take one value", () => {
	test("SEC-21: an { in } object is not read as a membership", async () => {
		const Members = await seeded();
		const many = { in: ["nope", "code-bia"] };
		await expect(Members.findByCode(many as never)).rejects.toBeInstanceOf(
			InvalidRepositoryQuery,
		);
		await expect(
			Members.findManyByTeam({ in: ["core"] } as never),
		).rejects.toBeInstanceOf(InvalidRepositoryQuery);
	});
});

describe("SEC-47: a write checks that the entities it references exist", () => {
	class Review extends entityOf(
		blueprintOf((ctx) => ({
			title: ctx.string,
			owner: Member,
			reviewers: ctx.listOf(Member),
			score: ctx.number,
		})),
		{ name: "Review", change: ["score", "owner"] },
	) {}

	async function setup() {
		const reads: string[] = [];
		const Members = repositoryOf({
			entity: Member,
			actions: ["create", "delete"],
		});
		const ana = await Members.create({ name: "Ana", email: "ana@example.com" });
		const bia = await Members.create({ name: "Bia", email: "bia@example.com" });
		const provider = (Members as unknown as { provider: IRepositoryProvider })
			.provider;
		const findMany = provider.findMany;
		provider.findMany = (...args) => {
			reads.push("findMany");
			return findMany.apply(provider, args);
		};
		const Tasks = repositoryOf({
			entity: Task,
			actions: ["create", "update", "findMany"],
			relations: [Members],
		});
		const Reviews = repositoryOf({
			entity: Review,
			actions: ["create", "update", "findMany", "increment"],
			relations: [Members],
		});
		return { Members, Tasks, Reviews, ana, bia, reads };
	}

	const unsaved = () => new Member({ name: "Caio", email: "caio@example.com" });

	test("SEC-47: create rejects a reference to an id that was never stored", async () => {
		const { Tasks, ana } = await setup();
		await Tasks.create({ title: "Ship", owner: ana });
		const error = await Tasks.create({ title: "Ghost", owner: unsaved() }).then(
			() => undefined,
			(caught: unknown) => caught,
		);
		expect((error as Error).name).toBe("RepositoryEntityNotFound");
		const titles = (await Tasks.findMany({})).map((task) => task.title);
		expect(titles).toEqual(["Ship"]);
	});

	test("SEC-47: update rejects a reference to an id that was never stored", async () => {
		const { Reviews, ana, bia } = await setup();
		const review = await Reviews.create({
			title: "Draft",
			owner: ana,
			reviewers: [bia],
			score: 1,
		});
		review.change.owner(unsaved());
		await expect(Reviews.update(review)).rejects.toMatchObject({
			name: "RepositoryEntityNotFound",
		});
		const [stored] = await Reviews.findMany({});
		expect(stored?.owner.name).toBe("Ana");
	});

	test("SEC-47: a reference in a list is checked too", async () => {
		const { Reviews, ana, bia } = await setup();
		await expect(
			Reviews.create({
				title: "Draft",
				owner: ana,
				reviewers: [bia, unsaved()],
				score: 1,
			}),
		).rejects.toMatchObject({ name: "RepositoryEntityNotFound" });
		expect(await Reviews.findMany({})).toEqual([]);
	});

	test("SEC-47: the entity increment creates is checked", async () => {
		const { Reviews, ana } = await setup();
		const id = new Review({
			title: "x",
			owner: ana,
			reviewers: [],
			score: 0,
		}).id;
		await expect(
			Reviews.increment(
				id,
				{ score: 1 },
				{ create: { title: "New", owner: unsaved(), reviewers: [] } },
			),
		).rejects.toMatchObject({ name: "RepositoryEntityNotFound" });
		expect(await Reviews.findMany({})).toEqual([]);
	});

	test("SEC-47: the references of a write are read in one batch per relation", async () => {
		const { Reviews, ana, bia, reads } = await setup();
		await Reviews.create({
			title: "Draft",
			owner: ana,
			reviewers: [ana, bia],
			score: 1,
		});
		expect(reads).toEqual(["findMany"]);
	});

	test("SEC-47: a soft-deleted entity can still be referenced", async () => {
		const Members = repositoryOf({
			entity: Member,
			actions: ["create", "delete"],
			deletion: "soft",
		});
		const Tasks = repositoryOf({
			entity: Task,
			actions: ["create", "findMany"],
			relations: [Members],
		});
		const ana = await Members.create({ name: "Ana", email: "ana@example.com" });
		await Members.delete(ana);
		await Tasks.create({ title: "Ship", owner: ana });
		expect((await Tasks.findMany({}))[0]?.owner.name).toBe("Ana");
	});

	test("SEC-47: a use case given a plain entity value of an unknown id stores nothing", async () => {
		const { Tasks } = await setup();
		class AddTask extends useCaseOf({
			name: "AddTask",
			blueprint: blueprintOf((ctx) => ({ title: ctx.string, owner: Member })),
			response: blueprintOf((ctx) => ({ title: ctx.string })),
			dependencies: { tasks: Tasks },
			steps: [
				{ create: "tasks", value: "$input", as: "task" },
				{ return: { title: "$task.title" } },
			],
		}) {}
		const owner = unsaved().toJSON();
		await expect(
			new AddTask({ title: "Ghost", owner } as never).execute(),
		).rejects.toMatchObject({ name: "RepositoryEntityNotFound" });
		expect(await Tasks.findMany({})).toEqual([]);
	});
});

describe("SEC-46: a query with a missing value in where", () => {
	async function invites() {
		const Members = repositoryOf({
			entity: Member,
			actions: [
				"create",
				"findMany",
				"exists",
				"count",
				"findPage",
				"findCursor",
			],
		});
		await Members.create({ name: "Ana", email: "ana@example.com" });
		await Members.create({
			name: "Bia",
			email: "bia@example.com",
			code: "code-bia",
			team: "core",
		});
		return Members;
	}

	test("SEC-46: findMany, exists, count, findPage and findCursor match no entity for undefined or null", async () => {
		const Members = await invites();
		for (const missing of [undefined, null]) {
			const where = { code: missing as never };
			expect(await Members.findMany({ where })).toEqual([]);
			expect(await Members.exists({ where })).toBe(false);
			expect(await Members.count({ where })).toBe(0);
			const page = await Members.findPage({ where });
			expect(page.items).toEqual([]);
			expect(page.total).toBe(0);
			const cursor = await Members.findCursor({ where });
			expect(cursor.items).toEqual([]);
			expect(cursor.next).toBeUndefined();
			expect(
				await Members.findMany({
					where: { name: "Ana", team: missing as never },
				}),
			).toEqual([]);
		}
		expect(
			(await Members.findMany({ where: { code: "code-bia" } })).map(
				(m) => m.name,
			),
		).toEqual(["Bia"]);
	});

	test("SEC-46: a missing value inside in matches no entity", async () => {
		const Members = await invites();
		expect(
			await Members.findMany({
				where: { code: { in: [undefined, null] as never } },
			}),
		).toEqual([]);
		expect(
			(
				await Members.findMany({
					where: { code: { in: [null, "code-bia"] as never } },
				})
			).map((m) => m.name),
		).toEqual(["Bia"]);
	});

	test("SEC-46: the provider is not asked for a missing value", async () => {
		const Members = await invites();
		const provider = (Members as unknown as { provider: IRepositoryProvider })
			.provider;
		const reads: string[] = [];
		for (const method of ["findOne", "findMany", "count"] as const) {
			const original = provider[method] as (...args: unknown[]) => unknown;
			(provider as unknown as Record<string, unknown>)[method] = (
				...args: unknown[]
			) => {
				reads.push(method);
				return original.apply(provider, args);
			};
		}
		const where = { code: undefined };
		await Members.findMany({ where });
		await Members.exists({ where });
		await Members.count({ where });
		await Members.findPage({ where });
		await Members.findCursor({ where });
		expect(reads).toEqual([]);
	});

	test("SEC-46: a declarative use case given no value finds nothing", async () => {
		const Members = await invites();
		const NotFound = exceptionOf({
			layer: ExceptionLayers.UseCase,
			name: "NotFound",
			message: "No member has this code.",
		});
		class WhoseCode extends useCaseOf({
			name: "WhoseCode",
			blueprint: blueprintOf((ctx) => ({ code: ctx.optional.string })),
			response: blueprintOf((ctx) => ({ email: ctx.string })),
			dependencies: { members: Members },
			errors: [NotFound],
			steps: [
				{
					find: "members.findMany",
					args: [{ where: { code: "$input.code" }, limit: 1 }],
					as: "found",
				},
				{ ensure: "exists", value: "$found.0", error: NotFound },
				{ return: { email: "$found.0.email" } },
			],
		}) {}
		class Known extends useCaseOf({
			name: "Known",
			blueprint: blueprintOf((ctx) => ({ code: ctx.optional.string })),
			response: blueprintOf((ctx) => ({ known: ctx.boolean })),
			dependencies: { members: Members },
			steps: [
				{
					find: "members.exists",
					args: [{ where: { code: "$input.code" } }],
					as: "known",
				},
				{ return: { known: "$known" } },
			],
		}) {}
		const run = async (UseCase: unknown, input: object) => {
			try {
				return await new (
					UseCase as new (
						input: object,
					) => {
						execute(): Promise<unknown>;
					}
				)(input).execute();
			} catch (error) {
				return (error as Error).name;
			}
		};
		expect(await run(WhoseCode, { code: "code-bia" })).toEqual({
			email: "bia@example.com",
		});
		expect(await run(WhoseCode, {})).toBe("NotFound");
		expect(await run(Known, {})).toEqual({ known: false });
	});
});

/** Whether `promise` fails with an exception of `kind`, or one caused by it. */
async function failsWith(
	promise: Promise<unknown>,
	kind: Parameters<Exception["is"]>[0],
): Promise<boolean> {
	let error = await promise.then(
		() => undefined,
		(thrown: unknown) => thrown,
	);
	while (error instanceof Exception && !error.is(kind)) error = error.cause;
	return error instanceof Exception;
}

describe("SEC-67: a repository given in place of a scoped one keeps every scope", () => {
	const scope = { key: "projectId", context: "projectId" } as const;
	class Secret extends entityOf(
		blueprintOf((ctx) => ({ projectId: ctx.string })),
		{ name: "Secret" },
	) {}
	class Left extends entityOf(
		blueprintOf(() => ({ secret: Secret })),
		{ name: "Left" },
	) {}
	class Right extends entityOf(
		blueprintOf(() => ({ secret: Secret })),
		{ name: "Right" },
	) {}
	class Root extends entityOf(
		blueprintOf(() => ({ left: Left, right: Right })),
		{ name: "Root" },
	) {}
	const provider = inMemoryProvider();
	const secrets = (scoped: boolean) =>
		repositoryOf({
			entity: Secret,
			actions: ["create"],
			provider,
			...(scoped ? { scope } : {}),
		} as never);
	/** A repository of Root that reaches Secret by two paths. */
	const rootsOf = (left: object, right: object) => {
		const Lefts = repositoryOf({
			entity: Left,
			actions: ["create"],
			provider,
			relations: [left as never],
		});
		const Rights = repositoryOf({
			entity: Right,
			actions: ["create"],
			provider,
			relations: [right as never],
		});
		return {
			Lefts,
			Rights,
			Roots: repositoryOf({
				entity: Root,
				actions: ["count"],
				provider,
				relations: [Lefts, Rights],
			}),
		};
	};
	const Secrets = secrets(true);
	const declared = rootsOf(Secrets, Secrets);
	class Count extends useCaseOf({
		name: "Count",
		blueprint: blueprintOf(() => ({})),
		response: blueprintOf((ctx) => ({ total: ctx.integer })),
		context: blueprintOf((ctx) => ({ projectId: ctx.string })),
		dependencies: { roots: declared.Roots },
	}) {
		override async execute({ roots } = this.dependencies) {
			return { total: await roots.count() };
		}
	}
	const app = applicationOf({
		name: "scopes",
		entities: { Root, Left, Right, Secret },
		repositories: { ...declared, Secrets },
		useCases: { Count },
	} as never) as unknown as {
		with(given: object): {
			run(UseCase: unknown, input: object, options: object): Promise<unknown>;
		};
	};
	const context = { projectId: "a" };
	const run = (options: object) =>
		Count.run({}, { context, ...options } as never);

	for (const [name, left, right] of [
		["first", false, true],
		["second", true, false],
		["both", false, false],
	] as const) {
		test(`SEC-67: refused when the ${name} of its paths loses it`, async () => {
			const { Roots } = rootsOf(secrets(left), secrets(right));
			const calls = [
				run({ dependencies: { roots: Roots } }),
				run({ replace: [[declared.Roots, Roots]] }),
			];
			for (const call of calls) {
				expect(await failsWith(call, InvalidUseCaseDependencies)).toBe(true);
			}
			const replaced = (async () =>
				app.with({ repositories: { Roots } }).run(Count, {}, { context }))();
			expect(await failsWith(replaced, InvalidApplicationDeclaration)).toBe(
				true,
			);
		});
	}

	test("SEC-67: taken when every path keeps it", async () => {
		const { Roots } = rootsOf(secrets(true), secrets(true));
		expect(await run({ dependencies: { roots: Roots } })).toEqual({
			total: 0,
		} as never);
	});
});

describe("SEC-68: a tenant is a text every database stores as it is", () => {
	class Note extends entityOf(
		blueprintOf((ctx) => ({ projectId: ctx.string, text: ctx.string })),
		{ name: "Note" },
	) {}
	const Notes = repositoryOf({
		entity: Note,
		actions: ["create", "count", "delete", "restore"],
		deletion: "soft",
		scope: { key: "projectId", context: "projectId" },
	});
	const within = async (
		projectId: string,
		work: (notes: typeof Notes) => Promise<unknown>,
	): Promise<unknown> => {
		let value: unknown;
		class Work extends useCaseOf({
			name: "Work",
			blueprint: blueprintOf(() => ({})),
			response: blueprintOf(() => ({})),
			context: blueprintOf((ctx) => ({ projectId: ctx.string })),
			dependencies: { notes: Notes },
		}) {
			override async execute() {
				value = await work(this.dependencies.notes);
				return {};
			}
		}
		await Work.run({}, { context: { projectId } });
		return value;
	};

	test("SEC-68: one that is not well-formed is refused in every call", async () => {
		for (const tenant of ["a\ud800", "\udc00a", "\udc00\ud800", "a\0", "\0"]) {
			for (const work of [
				(notes) => notes.count(),
				(notes) => notes.create({ text: "x" }),
				(notes) => notes.create({ text: "x", projectId: tenant }),
				(notes) => notes.delete("id"),
				(notes) => notes.restore("id"),
			] as ((notes: typeof Notes) => Promise<unknown>)[]) {
				expect(
					await failsWith(within(tenant, work), RepositoryScopeRequired),
				).toBe(true);
			}
		}
	});

	test("SEC-68: any other text is a tenant", async () => {
		for (const tenant of ["a", "é", "\ud83d\ude00", "\ufffd", "a b\n"]) {
			await within(tenant, (notes) => notes.create({ text: "x" }));
			expect(await within(tenant, (notes) => notes.count())).toBe(1);
		}
	});
});
