import { describe, expect, test } from "bun:test";
import { statusOf } from "../../adapters";
import {
	blueprintOf,
	commandOf,
	type EventDefinition,
	entityOf,
	eventOf,
	Id,
	InvalidRepositoryDeclaration,
	InvalidRepositoryPatch,
	InvalidRepositoryQuery,
	inMemoryProvider,
	providersOf,
	RepositoryConcurrencyConflict,
	RepositoryUniqueViolation,
	recordOf,
	recordPluginOf,
	repositoryOf,
	useCaseOf,
} from "../../index";

class Key extends entityOf(
	blueprintOf((ctx) => ({
		name: ctx.string({ min: 2 }),
		status: ctx.enumOf(["queued", "running", "done"]),
		lastUsedAt: ctx.optional.dateTime,
		revokedAt: ctx.optional.dateTime,
		secret: ctx.optional.string({ min: 4 }),
		code: ctx.string,
	})),
	{
		name: "Key",
		versioned: true,
		unique: ["name"],
		sensitive: ["secret"],
		change: ["name", "status", "lastUsedAt", "revokedAt", "secret"],
	},
) {}

const NOW = "2026-12-22T10:00:00.000Z";
const make = () =>
	repositoryOf({
		entity: Key,
		actions: ["create", "findById", "update", "patch", "delete"],
		deletion: "soft",
	});
const given = { name: "one", status: "queued", code: "c" } as const;
const failure = (promise: Promise<unknown>) =>
	promise.then(
		() => undefined,
		(error: unknown) => error,
	);

describe("patch of a repository", () => {
	test("stores the change keys given and gives the entity as stored (#608)", async () => {
		const Keys = make();
		const key = await Keys.create(given);
		const patched = await Keys.patch(key.id, { lastUsedAt: NOW });
		expect(patched).toBeInstanceOf(Key);
		expect(patched?.lastUsedAt).toBe(NOW);
		expect(patched?.name).toBe("one");
		expect(patched?.version).toBe(2);
		expect(patched?.updatedAt).toBeDefined();
		// The entity itself in place of its id, and null to clear.
		const cleared = await Keys.patch(key, { lastUsedAt: null });
		expect(cleared?.lastUsedAt).toBeUndefined();
		expect((await Keys.findById(key.id))?.version).toBe(3);
		// A stale update still conflicts.
		expect(await failure(Keys.update(key.change.name("two")))).toBeInstanceOf(
			RepositoryConcurrencyConflict,
		);
	});

	test("a key given undefined keeps its value (#608)", async () => {
		const Keys = make();
		const key = await Keys.create({ ...given, revokedAt: NOW });
		const patched = await Keys.patch(key.id, {
			revokedAt: undefined,
			status: "running",
		});
		expect(patched?.revokedAt).toBe(NOW);
	});

	test("where takes what findMany takes, and undefined or null for a key with no value (#608)", async () => {
		const Keys = make();
		const { id } = await Keys.create(given);
		const use = (where: object) =>
			Keys.patch(id, { lastUsedAt: NOW }, { where } as never);
		expect(await use({ status: "running" })).toBeUndefined();
		expect(await use({ status: { in: ["running", "done"] } })).toBeUndefined();
		expect(await use({ status: { in: ["queued", undefined] } })).toBeDefined();
		expect(await use({ revokedAt: undefined })).toBeDefined();
		expect(await use({ revokedAt: null })).toBeDefined();
		await Keys.patch(id, { revokedAt: NOW });
		expect(await use({ revokedAt: undefined })).toBeUndefined();
		expect(await failure(use({ nope: 1 }))).toBeInstanceOf(
			InvalidRepositoryQuery,
		);
		expect(
			await failure(Keys.patch(id, { status: "done" }, { limit: 1 } as never)),
		).toBeInstanceOf(InvalidRepositoryQuery);
	});

	test("concurrent patches of different keys keep both, and one of N takes a queued row (#608)", async () => {
		const Keys = make();
		const { id } = await Keys.create(given);
		await Promise.all([
			Keys.patch(id, { lastUsedAt: NOW }),
			Keys.patch(id, { revokedAt: NOW }),
		]);
		const both = await Keys.findById(id);
		expect([both?.lastUsedAt, both?.revokedAt]).toEqual([NOW, NOW]);
		const taken = await Promise.all(
			Array.from({ length: 20 }, () =>
				Keys.patch(id, { status: "running" }, { where: { status: "queued" } }),
			),
		);
		expect(taken.filter((key) => key !== undefined)).toHaveLength(1);
	});

	test("no row, a deleted one or an unknown id is undefined (#608)", async () => {
		const Keys = make();
		expect(
			await Keys.patch(Id.generate().value, { lastUsedAt: NOW }),
		).toBeUndefined();
		const key = await Keys.create(given);
		await Keys.delete(key.id);
		expect(await Keys.patch(key.id, { lastUsedAt: NOW })).toBeUndefined();
	});

	test("each key of set is checked by its property, all issues at once (#608)", async () => {
		const Keys = make();
		const { id } = await Keys.create(given);
		const error = (await failure(
			Keys.patch(id, {
				name: "x",
				status: null,
				secret: "abc",
				code: "d",
				id: "other",
				lastUsedAt: NOW,
			} as never),
		)) as InstanceType<typeof InvalidRepositoryPatch>;
		expect(error).toBeInstanceOf(InvalidRepositoryPatch);
		expect(statusOf(error)).toBe(400);
		const { issues } = error.details;
		expect(issues.map(({ path }) => path[0])).toEqual([
			"name",
			"status",
			"secret",
			"code",
			"id",
		]);
		expect(JSON.stringify(issues)).not.toContain("abc");
		expect((await Keys.findById(id))?.version).toBe(1);
		for (const nothing of [{}, { name: undefined }, undefined, []]) {
			expect(await failure(Keys.patch(id, nothing as never))).toBeInstanceOf(
				InvalidRepositoryPatch,
			);
		}
		// @ts-expect-error not in the change list
		void (() => Keys.patch(id, { code: "x" }));
		// @ts-expect-error a required key is not cleared
		void (() => Keys.patch(id, { name: null }));
		// @ts-expect-error not a value of the key
		void (() => Keys.patch(id, {}, { where: { status: "gone" } }));
	});

	test("a sensitive key follows change, and is masked as ever (#608)", async () => {
		const Keys = make();
		const { id } = await Keys.create(given);
		const patched = await Keys.patch(id, { secret: "hunter22" });
		expect(patched?.secret).toBe("hunter22");
		expect(JSON.stringify(patched)).not.toContain("hunter22");
	});

	test("a unique value another row holds is a RepositoryUniqueViolation (#608)", async () => {
		const Keys = make();
		await Keys.create(given);
		const { id } = await Keys.create({ ...given, name: "two" });
		expect(await failure(Keys.patch(id, { name: "one" }))).toBeInstanceOf(
			RepositoryUniqueViolation,
		);
	});
});

describe("the events of a patch", () => {
	class Watched extends entityOf(
		blueprintOf((ctx) => ({ name: ctx.string })),
		{ name: "Watched", change: ["name"], onUpdate: () => Changed },
	) {}
	const Changed: EventDefinition = eventOf("changed", Watched);

	test("onUpdate is raised once with the stored row, only when one matched, through the use case (#608)", async () => {
		const All = repositoryOf({ entity: Watched, actions: ["create", "patch"] });
		class Rename extends useCaseOf({
			name: "Rename",
			blueprint: blueprintOf((ctx) => ({ id: ctx.id, from: ctx.string })),
			response: blueprintOf((ctx) => ({ done: ctx.boolean })),
			dependencies: { All },
		}) {
			override async execute(deps = this.dependencies) {
				const patched = await deps.All.patch(
					this.input.id,
					{ name: "new" },
					{ where: { name: this.input.from } },
				);
				return { done: patched !== undefined };
			}
		}
		const { id } = await All.create({ name: "old" });
		const first = new Rename({ id, from: "old" });
		expect(await first.execute()).toEqual({ done: true });
		expect(
			first
				.pullEvents()
				.map(({ name, entity }) => [name, (entity as Watched).name]),
		).toEqual([["changed", "new"]]);
		const second = new Rename({ id, from: "old" });
		expect(await second.execute()).toEqual({ done: false });
		expect(second.pullEvents()).toEqual([]);
	});
});

describe("the tenant of a patch", () => {
	class Entry extends entityOf(
		blueprintOf((ctx) => ({ projectId: ctx.string, title: ctx.string })),
		{ name: "Entry", change: ["projectId", "title"] },
	) {}
	const Entries = () =>
		repositoryOf({
			entity: Entry,
			actions: ["create", "patch", "findById"],
			scope: { key: "projectId", context: "projectId" },
		});
	const Run = (repository: ReturnType<typeof Entries>) => {
		class Create extends useCaseOf({
			name: "Create",
			blueprint: blueprintOf((ctx) => ({ title: ctx.string })),
			response: blueprintOf((ctx) => ({ id: ctx.string })),
			context: blueprintOf((ctx) => ({ projectId: ctx.string })),
			dependencies: { repository },
		}) {
			override async execute(deps = this.dependencies) {
				const { id } = await deps.repository.create(this.input);
				return { id };
			}
		}
		class Patch extends useCaseOf({
			name: "Patch",
			blueprint: blueprintOf((ctx) => ({
				id: ctx.string,
				set: ctx.json,
				where: ctx.optional.json,
			})),
			response: blueprintOf((ctx) => ({ title: ctx.optional.string })),
			context: blueprintOf((ctx) => ({ projectId: ctx.string })),
			dependencies: { repository },
		}) {
			override async execute(deps = this.dependencies) {
				const { id, set, where } = this.input;
				const patched = await deps.repository.patch(id, set as never, {
					...(where === undefined ? {} : { where: where as never }),
				});
				return { title: patched?.title };
			}
		}
		return commandOf({
			name: "Entries",
			context: blueprintOf((ctx) => ({ projectId: ctx.string })),
			useCases: { create: Create, patch: Patch },
		});
	};

	test("the row of another tenant is never written, and the tenant never changes (#608)", async () => {
		const command = Run(Entries());
		const as = (projectId: string) => ({ context: { projectId } });
		const { id } = await command.run("create", { title: "a" }, as("one"));
		const patch = (projectId: string, input: object) =>
			command.run("patch", { id, ...input } as never, as(projectId));
		const set = { title: "b" };
		expect(await patch("two", { set })).toEqual({});
		expect(await patch("two", { set, where: { projectId: "one" } })).toEqual(
			{},
		);
		expect(await patch("two", { set, where: { projectId: null } })).toEqual({});
		expect(await patch("one", { set, where: { projectId: "one" } })).toEqual({
			title: "b",
		});
		const moved = await failure(patch("one", { set: { projectId: "two" } }));
		expect(JSON.stringify((moved as { details: unknown }).details)).toContain(
			"projectId",
		);
	});
});

describe("a repository that cannot have patch", () => {
	const fields = blueprintOf((ctx) => ({
		start: ctx.integer,
		end: ctx.integer,
	}));
	const options = { name: "Range", change: ["start", "end"] } as const;
	const refusal = (entity: unknown, provider?: unknown): string => {
		try {
			repositoryOf({
				entity: entity as typeof Key,
				actions: ["patch"],
				...(provider === undefined ? {} : { provider: provider as never }),
			});
		} catch (error) {
			expect(error).toBeInstanceOf(InvalidRepositoryDeclaration);
			return (error as Error).message;
		}
		return "";
	};

	test("is refused when the entity checks or does something on a change (#608)", () => {
		const Base = entityOf(fields, options);
		expect(refusal(class extends Base {})).toBe("");
		expect(refusal(Base)).toBe("");
		class Hook extends Base {
			protected override onSet() {
				return {};
			}
		}
		class HookAll extends Base {
			protected override onSetAll() {}
		}
		class Setter extends Base {
			protected override set(key: never, value: never) {
				return super.set(key, value);
			}
		}
		class Checked extends Base {
			constructor(value: ConstructorParameters<typeof Base>[0]) {
				super(value);
				if (this.start > this.end) throw new Error("range");
			}
		}
		class Below extends Hook {}
		for (const Entity of [Hook, HookAll, Setter, Checked, Below]) {
			expect(refusal(Entity)).toContain("findById, change and update");
		}
	});

	test("a constructor whose arguments do not count is found, one that hands them on is none (#608)", () => {
		const Base = entityOf(fields, options);
		type Args = ConstructorParameters<typeof Base>;
		class Rest extends Base {
			constructor(...args: Args) {
				super(...args);
				if (this.start > this.end) throw new Error("range");
			}
		}
		class Defaulted extends Base {
			constructor(value = {} as Args[0]) {
				super(value);
			}
		}
		class Quoted extends Base {
			constructor(...args: Args) {
				super(...args);
				Object.freeze(this);
			}
		}
		class Below extends Rest {}
		for (const Entity of [Rest, Defaulted, Quoted, Below]) {
			expect(refusal(Entity)).toContain("declares a constructor");
		}
		class HandsOn extends Base {
			constructor(...args: Args) {
				super(...args);
			}
		}
		class Method extends Base {
			get kind() {
				return this.constructor.name;
			}
		}
		for (const Entity of [HandsOn, Method]) expect(refusal(Entity)).toBe("");
	});

	test("a comment or a string that holds a constructor is none, and hides none (#608)", () => {
		const Base = entityOf(fields, options);
		/** `body` as the source of a class: a transpiler would take its comments out. */
		const classOf = (body: string) =>
			new Function("Base", `return class Entity extends Base {${body}\n}`)(
				Base,
			) as typeof Base;
		for (const body of [
			"/* no constructor () here */",
			"// a constructor (value) {}\n",
			'get note() { return "its constructor (value) {}"; }',
			"get note() { return 'it\\'s a constructor ()'; }",
			`get note() { return \`a constructor () \${{ a: \`constructor (\${1})\` }.a} constructor ()\`; }`,
			'get note() { return /[/"] constructor (x)/.source; }',
			"constructor(...args) { /* as constructor () */ super(...args); }",
		]) {
			expect([body, refusal(classOf(body))]).toEqual([body, ""]);
		}
		const own = "constructor(...args) { super(...args); this.check(); }";
		for (const body of [
			own,
			"constructor /* ( */ (...args) { super(...args); this.check(); }",
			'"constructor"(...args) { super(...args); this.check(); }',
			`/* it's */ ${own}`,
			`// it's\n${own}`,
			`get a() { return "/*"; } ${own} get b() { return "*/"; }`,
			`get a() { return /["'\`]/.source; } ${own}`,
			`get a() { return 4 / 2; } ${own} get b() { return 4 / 2; }`,
			`get a() { return \`\${{ a: "}" }.a}\`; } ${own} get b() { return \`\`; }`,
		]) {
			expect([body, refusal(classOf(body))]).toEqual([
				body,
				expect.stringContaining("declares a constructor"),
			]);
		}
	});

	test("is refused for a plugin with a hook, upgrade steps, and no change key (#608)", () => {
		const plugin = recordPluginOf(
			"counted",
			class extends recordOf(
				blueprintOf((ctx) => ({ count: ctx.integer })),
				{ change: ["count"] },
			) {
				protected override onSet() {
					return {};
				}
			},
		);
		expect(
			refusal(entityOf(fields, { ...options, plugins: [plugin] })),
		).toContain("plugin");
		expect(
			refusal(
				entityOf(fields, {
					...options,
					schemaVersion: 2,
					upgrade: { 2: (data) => ({ ...data }) },
				}),
			),
		).toContain("upgrade");
		expect(refusal(entityOf(fields, { name: "Fixed" }))).toContain(
			"change key",
		);
	});

	test("is refused by a provider that does not advertise it, at declaration or on the write (#608)", async () => {
		const { patch: _patch, capabilities, ...rest } = inMemoryProvider();
		const without = {
			...rest,
			capabilities: { ...capabilities, patch: false },
		};
		expect(refusal(Key, without)).toContain("capabilities.patch");
		expect(refusal(Key, { ...without, patch: _patch })).toContain(
			"capabilities.patch",
		);
		const Slots = providersOf({ main: { ...without, patch: _patch } as never });
		const Keys = repositoryOf({
			entity: Key,
			actions: ["patch"],
			provider: Slots.main,
		});
		expect(
			await failure(Keys.patch(Id.generate().value, { status: "done" })),
		).toBeInstanceOf(InvalidRepositoryDeclaration);
	});
});

test("a renamed key still stored under its old name is brought up first (#608)", async () => {
	const provider = inMemoryProvider();
	const Before = repositoryOf({
		entity: entityOf(
			blueprintOf((ctx) => ({ note: ctx.optional.string, state: ctx.string })),
			{ name: "Doc", change: ["note"] },
		),
		actions: ["create"],
		provider,
	});
	const { id } = await Before.create({ note: "old", state: "queued" });
	const After = repositoryOf({
		entity: entityOf(
			blueprintOf((ctx) => ({
				text: ctx.optional.string({ renamedFrom: "note" }),
				state: ctx.string,
			})),
			{ name: "Doc", change: ["text"] },
		),
		actions: ["patch"],
		provider,
	});
	const patched = await After.patch(
		id,
		{ text: null },
		{ where: { text: "old" } },
	);
	expect(patched).toBeDefined();
	expect(patched?.text).toBeUndefined();
});
