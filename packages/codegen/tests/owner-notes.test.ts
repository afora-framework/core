import { describe, expect, test } from "bun:test";
import type { ResolvedSpec, Spec } from "../src";
import { checkSpec, specWarnings } from "../src";

// biome-ignore lint/suspicious/noExplicitAny: a spec the tests change
type Draft = Record<string, any>;

/** Documents with an owner, served to signed-in callers by standard use cases. */
const base: Draft = {
	version: 1,
	name: "docs",
	provider: "inMemory",
	entities: {
		Doc: {
			fields: { title: "text" },
			plugins: ["ownable"],
			change: ["title"],
		},
		Topic: { fields: { title: "text" }, change: ["title"] },
	},
	repositories: {
		Docs: {
			entity: "Doc",
			actions: ["findById", "findPage", "create", "update", "delete"],
		},
		Topics: { entity: "Topic", actions: ["findById", "update"] },
	},
	exceptions: { NotFound: { layer: "use-case" } },
	useCases: {
		UpdateDoc: { generic: "update", repository: "Docs", access: {} },
	},
	commands: { Documents: { useCases: { update: "UpdateDoc" } } },
	outputs: {
		Api: { commands: ["Documents"], pipe: [{ transform: "select" }] },
	},
};
const CONTEXT = { fields: { userId: "string" } };
const FROM_CALLER = { context: { userId: "subject" } };

/** The base with one use case `Act` served in place of its own. */
const acting = (useCase: Draft, change: (spec: Draft) => void = () => {}) => {
	const spec = structuredClone(base);
	spec.useCases = { Act: useCase };
	spec.commands.Documents.useCases = { act: "Act" };
	change(spec);
	return spec;
};
const notes = (spec: Draft, extended?: Record<string, ResolvedSpec>) => {
	const { issues, notes } = checkSpec(spec, extended);
	expect(issues).toEqual([]);
	return notes.filter(({ code }) => code === "owner_not_declared");
};
const paths = (spec: Draft, extended?: Record<string, ResolvedSpec>) =>
	notes(spec, extended).map(({ path }) => path.join("."));
const generic = (name: string, more: Draft = {}): Draft => ({
	generic: name,
	repository: "Docs",
	access: {},
	...more,
});
/** Steps that find a document by the id of the input, then `checks`. */
const finding = (checks: unknown[] = [], more: Draft = {}): Draft => ({
	input: { fields: { id: "id" } },
	response: { fields: { title: "text" } },
	context: CONTEXT,
	access: FROM_CALLER,
	dependencies: { docs: "Docs" },
	errors: ["NotFound"],
	implementation: {
		steps: [
			{ find: "docs.findById", args: ["$input.id"], as: "doc" },
			{ ensure: "exists", value: "$doc", error: "NotFound" },
			...checks,
			{ return: { title: "$doc.title" } },
		],
	},
	...more,
});

describe("owner_not_declared", () => {
	test("a standard use case of an ownable entity with no owner has a note, which leaves the spec valid (#271)", () => {
		for (const name of ["get", "update", "delete", "list", "create"]) {
			expect(paths(acting(generic(name)))).toEqual(["useCases.Act"]);
		}
		expect(notes(base)[0]?.message).toBe(
			'"UpdateDoc" lets any signed-in caller reach a Doc of another owner ("ownerId"). Add "owner": {"context":"userId"} to its options, or, if that is meant, "scopes" to its access.',
		);
		expect(specWarnings(base)).toEqual([]);
	});

	test("an owner or a scope silences it (#271)", () => {
		const owner = { owner: { context: "userId" } };
		for (const useCase of [
			generic("update", { options: owner, access: FROM_CALLER }),
			generic("update", { access: { scopes: ["docs:admin"] } }),
			finding([], { access: { scopes: ["docs:admin"] } }),
			finding([], {
				input: { fields: { id: "id", userId: "string" } },
				context: undefined,
				access: { owner: { input: "userId" } },
			}),
		]) {
			expect(paths(acting(JSON.parse(JSON.stringify(useCase))))).toEqual([]);
		}
	});

	test("a public operation, one with no access and one that no output serves have none (#271)", () => {
		expect(paths(acting(generic("get", { access: { public: true } })))).toEqual(
			[],
		);
		const open = acting(generic("get"));
		delete open.useCases.Act.access;
		expect(paths(open)).toEqual([]);
		const hidden = acting(generic("get"), (spec) => {
			spec.outputs.Api.pipe[0].options = { exclude: ["Documents.act"] };
		});
		expect(paths(hidden)).toEqual([]);
	});

	test("an entity without an owner has none, until another use case declares it (#271)", () => {
		const get = { ...generic("get"), repository: "Topics" };
		expect(paths(acting(get))).toEqual([]);
		const spec = acting(get, (draft) => {
			draft.entities.Topic.fields.authorId = "id";
			draft.useCases.Edit = {
				generic: "update",
				repository: "Topics",
				options: { owner: { key: "authorId", context: "userId" } },
				access: FROM_CALLER,
			};
			draft.commands.Documents.useCases.edit = "Edit";
		});
		expect(paths(spec)).toEqual(["useCases.Act"]);
		expect(notes(spec)[0]?.message).toContain(
			'"owner": {"key":"authorId","context":"userId"} to its options',
		);
	});

	test("steps that find it by an id of the input have a note, unless they look at the caller (#271)", () => {
		expect(paths(acting(finding()))).toEqual(["useCases.Act"]);
		expect(notes(acting(finding()))[0]?.message).toContain(
			'an ensure that compares "$doc.ownerId" with the caller in "$context"',
		);
		const error = "NotFound";
		for (const check of [
			{
				ensure: "equals",
				value: "$doc.ownerId",
				other: "$context.userId",
				error,
			},
			{ ensure: { eq: ["$doc.ownerId", "$context.userId"] }, error },
		]) {
			expect(paths(acting(finding([check])))).toEqual([]);
		}
	});

	test("what is decided in code cannot be read, so it has none (#271)", () => {
		const { implementation: _steps, ...declared } = finding();
		expect(
			paths(
				acting({
					...declared,
					implementation: { import: "../handlers/act#Act" },
				}),
			),
		).toEqual([]);
		expect(
			paths(
				acting(
					generic("update", {
						options: { before: { import: "../rules#mayEdit" } },
					}),
				),
			),
		).toEqual([]);
	});

	test("a create that sets the owner, and a repository scoped by it, have none (#271)", () => {
		expect(
			paths(
				acting(
					generic("create", {
						options: { values: { ownerId: "$context.userId" } },
						access: FROM_CALLER,
					}),
				),
			),
		).toEqual([]);
		const scoped = acting(generic("get", { access: FROM_CALLER }), (spec) => {
			spec.repositories.Docs.scope = { key: "ownerId", context: "userId" };
		});
		expect(paths(scoped)).toEqual([]);
	});

	test("it is told on what the author wrote, commands derived or inherited (#271)", () => {
		const derived = acting(generic("get"), (spec) => {
			delete spec.commands;
			delete spec.outputs.Api.commands;
		});
		expect(paths(derived)).toEqual(["useCases.Act"]);
		const { outputs, ...library } = structuredClone(base);
		expect(
			paths(
				{ version: 1, name: "app", extends: ["../library"], outputs },
				{ "../library": { spec: library as Spec } },
			),
		).toEqual(["outputs.Api.commands.0"]);
	});

	test("a spec that cannot be read has none, and nothing throws (#271)", () => {
		for (const spec of [
			null,
			{ outputs: { Api: { commands: ["Documents"] } } },
			{ ...base, useCases: { UpdateDoc: { generic: "update", access: {} } } },
			{ ...base, repositories: { Docs: { entity: 1 } } },
		]) {
			expect(() => checkSpec(spec)).not.toThrow();
		}
	});
});
