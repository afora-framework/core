import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import type { ResolvedSpec, Spec } from "../src";
import { checkSpec, generate, specWarnings } from "../src";
import { makeProject, removeProject } from "./project";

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
		]) {
			expect(paths(acting(JSON.parse(JSON.stringify(useCase))))).toEqual([]);
		}
	});

	const ERROR = { error: "NotFound" };
	const act = (
		steps: unknown[],
		more: Draft = {},
		change?: (s: Draft) => void,
	) => paths(acting(finding(steps, more), change));
	const NOTED = ["useCases.Act"];

	test("SEC-83: a check of the owner a step before it set says nothing of the row", () => {
		const own = (value = "$doc.ownerId") => ({
			ensure: "equals",
			value,
			other: "$context.userId",
			...ERROR,
		});
		const change = (spec: Draft) => {
			spec.entities.Doc.change = ["title", "ownerId"];
			spec.repositories.Docs.actions.push("patch");
			spec.exceptions.NotFound.status = 404;
		};
		const set = (key: string, more: Draft = {}) => ({
			change: "$doc",
			key,
			value: "$context.userId",
			...more,
		});
		const found = (as: string) => ({
			find: "docs.findById",
			args: ["$input.id"],
			as,
		});
		const from = { ownerId: "$context.userId" };
		for (const steps of [
			[set("ownerId"), own()],
			[{ change: "$doc", keys: ["ownerId"], from }, own()],
			[
				set("title", { as: "same" }),
				{ ...set("ownerId"), change: "$same" },
				own(),
			],
			[
				{ patch: "docs", id: "$input.id", set: from },
				found("again"),
				own("$again.ownerId"),
			],
			[
				set("ownerId"),
				{ update: "docs", value: "$doc" },
				found("again"),
				own("$again.ownerId"),
			],
		]) {
			expect(act(steps, {}, change)).toEqual(NOTED);
		}
		for (const steps of [
			[own()],
			[own(), set("ownerId")],
			[set("title"), own()],
		]) {
			expect(act(steps, {}, change)).toEqual([]);
		}
	});

	test("SEC-102: nor does one of an owner a build or a called use case set", () => {
		const own = (value: string, other = "$context.userId") => ({
			ensure: "equals",
			value,
			other,
			...ERROR,
		});
		const again = { find: "docs.findById", args: ["$input.id"], as: "again" };
		const values = { id: "$input.id", title: "$doc.title" };
		const build = (ownerId: string) => ({
			build: "Doc",
			values: { ...values, ownerId },
			as: "made",
		});
		const update = { update: "docs", value: "$made" };
		const patch = (id: string) => ({
			patch: "docs",
			id,
			set: { ownerId: "$context.userId" },
		});
		const change = (spec: Draft) => {
			spec.entities.Doc.change = ["title", "ownerId"];
			spec.repositories.Docs.actions.push("patch");
			const called = (steps: unknown[]) => ({
				...finding(),
				access: undefined,
				implementation: { steps: [...steps, { return: { title: "x" } }] },
			});
			spec.useCases.Take = called([patch("$input.id")]);
			spec.useCases.Safe = called([again, own("$again.ownerId")]);
			Object.assign(spec.useCases.Act.dependencies, {
				take: "Take",
				safe: "Safe",
			});
			for (const name of ["Take", "Safe"]) delete spec.useCases[name].access;
		};
		const call = (name: string) => ({ call: name, input: { id: "$input.id" } });
		for (const steps of [
			[build("$context.userId"), update, again, own("$again.ownerId")],
			[call("take"), again, own("$again.ownerId")],
			[build("$context.userId"), own("$made.ownerId")],
			[patch("$input.id"), call("safe")],
			[call("take"), call("safe")],
		]) {
			expect(act(steps, {}, change)).toEqual(NOTED);
		}
		for (const steps of [
			[build("$doc.ownerId"), own("$made.ownerId")],
			[build("$context.userId"), own("$doc.ownerId", "$made.ownerId")],
			[call("safe")],
			[own("$doc.ownerId"), call("take")],
		]) {
			expect(act(steps, {}, change)).toEqual([]);
		}
	});

	test.each([10, 65])(
		"a check of a row a call set %i keys of is no check of the row found",
		(count) => {
			const keys = Array.from({ length: count - 1 }, (_, index) => `k${index}`);
			const given = (steps: object[]) => ({
				input: { fields: { doc: "Doc" } },
				response: { fields: { title: "text" } },
				context: CONTEXT,
				errors: ["NotFound"],
				implementation: {
					steps: [...steps, { return: { title: "$input.doc.title" } }],
				},
			});
			const spec = (called: string[]) =>
				acting(
					finding(called.map((call) => ({ call, input: { doc: "$doc" } }))),
					(draft) => {
						for (const key of keys) {
							draft.entities.Doc.fields[key] = "string?";
							draft.entities.Doc.change.push(key);
						}
						draft.useCases.Act.dependencies.set = "Set";
						draft.useCases.Act.dependencies.safe = "Safe";
						draft.entities.Doc.change.push("ownerId");
						draft.useCases.Set = given(
							[...keys, "ownerId"].map((key) => ({
								change: "$input.doc",
								key,
								value: key === "ownerId" ? "$context.userId" : "x",
							})),
						);
						draft.useCases.Safe = given([
							{
								ensure: "equals",
								value: "$input.doc.ownerId",
								other: "$context.userId",
								error: "NotFound",
							},
						]);
					},
				);
			expect(paths(spec(["safe"]))).toEqual([]);
			expect(paths(spec(["set", "safe"]))).toEqual(NOTED);
		},
	);

	test("the notes of use cases that call each other around writes take little time", () => {
		const depth = 30;
		const call = { call: "next", input: { id: "$input.id" } };
		const level = (at: number) =>
			finding([
				...(at === 0
					? []
					: [
							call,
							{ patch: "docs", id: "$input.id", set: { [`k${at}`]: "x" } },
							call,
						]),
			]);
		const spec = acting(level(depth), (draft) => {
			draft.repositories.Docs.actions.push("patch");
			for (let at = 1; at <= depth; at++) {
				draft.entities.Doc.fields[`k${at}`] = "text";
				draft.entities.Doc.change.push(`k${at}`);
			}
			for (let at = 0; at <= depth; at++) {
				const useCase = level(at);
				if (at > 0) {
					useCase.dependencies.next = at === 1 ? "Level0" : `Level${at - 1}`;
				}
				if (at === depth) draft.useCases.Act = useCase;
				else {
					delete useCase.access;
					draft.useCases[`Level${at}`] = useCase;
				}
			}
		});
		expect(paths(spec)).toEqual(NOTED);
	}, 20_000);

	test("access.owner silences steps only when they use its input with the row (#271)", () => {
		const owned = {
			input: { fields: { id: "id", userId: "string" } },
			context: undefined,
			access: { owner: { input: "userId" } },
		};
		const plain = (more: Draft) => JSON.parse(JSON.stringify(more));
		const equals = {
			ensure: "equals",
			value: "$doc.ownerId",
			other: "$input.userId",
			...ERROR,
		};
		expect(act([], plain(owned))).toEqual(NOTED);
		expect(notes(acting(finding([], plain(owned))))[0]?.message).toContain(
			'compares "$doc.ownerId" with "$input.userId"',
		);
		expect(
			act(
				[{ ensure: "exists", value: "$input.userId", ...ERROR }],
				plain(owned),
			),
		).toEqual(NOTED);
		expect(act([equals], plain(owned))).toEqual([]);
		expect(
			act(
				[{ ensure: { eq: ["$doc.ownerId", "$input.userId"] }, ...ERROR }],
				plain(owned),
			),
		).toEqual([]);
		expect(
			act(
				[
					{
						when: { ne: ["$doc.ownerId", "$input.userId"] },
						return: { title: "" },
					},
				],
				plain(owned),
			),
		).toEqual([]);
		// The standard ones keep their rule.
		expect(
			paths(acting(generic("delete", { access: { owner: { input: "id" } } }))),
		).toEqual([]);
	});

	/** Memberships of a user in what the input or a document names. */
	const withMembers = (spec: Draft) => {
		spec.entities.Member = { fields: { docId: "id", userId: "string" } };
		spec.repositories.Members = { entity: "Member", actions: ["findMany"] };
		spec.useCases.Act.dependencies.members = "Members";
	};
	const members = (where: Draft) => ({
		find: "members.findMany",
		args: [{ where }],
		as: "members",
	});
	const some = { ensure: "exists", value: "$members.0", ...ERROR };

	test("a context value on its own, and a find nothing checks, silence nothing (#271)", () => {
		expect(
			act([{ ensure: "exists", value: "$context.userId", ...ERROR }]),
		).toEqual(NOTED);
		// Two checks in one condition are two checks.
		expect(
			act([
				{
					ensure: {
						and: [{ exists: "$context.userId" }, { exists: "$doc.title" }],
					},
					...ERROR,
				},
			]),
		).toEqual(NOTED);
		const mine = { userId: "$context.userId" };
		expect(act([members(mine)], {}, withMembers)).toEqual(NOTED);
		expect(act([members(mine), some], {}, withMembers)).toEqual(NOTED);
		const inDoc = { ...mine, docId: "$doc.id" };
		expect(act([members(inDoc)], {}, withMembers)).toEqual(NOTED);
		expect(act([members(inDoc), some], {}, withMembers)).toEqual([]);
		const inInput = { ...mine, docId: "$input.id" };
		expect(act([members(inInput), some], {}, withMembers)).toEqual([]);
	});

	test("a comparison of the tenant alone silences nothing (#271)", () => {
		const more = {
			context: { fields: { userId: "string", teamId: "string" } },
			access: { context: { userId: "subject", teamId: "claims.teamId" } },
		};
		const withTeam = (spec: Draft) => {
			spec.entities.Doc.fields.teamId = "string";
		};
		const sameTeam = {
			ensure: "equals",
			value: "$doc.teamId",
			other: "$context.teamId",
			...ERROR,
		};
		expect(act([sameTeam], more, withTeam)).toEqual(NOTED);
		expect(
			act(
				[
					sameTeam,
					members({ docId: "$context.teamId", userId: "$context.userId" }),
					some,
				],
				more,
				(spec) => {
					withTeam(spec);
					withMembers(spec);
				},
			),
		).toEqual([]);
	});

	test("a use case that is called counts when it is given the row and checks it (#271)", () => {
		const guard = (steps: unknown[]) => (spec: Draft) => {
			spec.useCases.Guard = {
				input: { fields: { ownerId: "id" } },
				response: { fields: {} },
				context: CONTEXT,
				errors: ["NotFound"],
				implementation: { steps: [...steps, { return: {} }] },
			};
			spec.useCases.Act.dependencies.guard = "Guard";
		};
		const call = { call: "guard", input: { ownerId: "$doc.ownerId" } };
		const equals = {
			ensure: "equals",
			value: "$input.ownerId",
			other: "$context.userId",
			...ERROR,
		};
		expect(act([call], {}, guard([equals]))).toEqual([]);
		expect(act([call], {}, guard([]))).toEqual(NOTED);
	});

	test("a write by an id of the input, with no find before, has a note (#271)", () => {
		const increment = (id: string) => ({
			...finding(),
			implementation: {
				steps: [
					{ increment: "docs", id, by: { views: 1 }, as: "doc" },
					{ return: { title: "$doc.title" } },
				],
			},
		});
		const told = (id: string) =>
			checkSpec(acting(increment(id)))
				.notes.filter(({ code }) => code === "owner_not_declared")
				.map(({ message }) => message);
		expect(told("$input.id")).toEqual([
			expect.stringContaining(
				'Add a find and an ensure before the write that compare its "ownerId" with the caller',
			),
		]);
		expect(told("$context.userId")).toEqual([]);
	});

	test("a delete and a restore by an id of the input have a note, unless the owner was compared (#271)", () => {
		const soft = (spec: Draft) => {
			spec.repositories.Docs.deletion = "soft";
			spec.repositories.Docs.actions.push("restore");
		};
		const only = (step: Draft) => ({
			...finding(),
			response: { fields: {} },
			implementation: { steps: [step, { return: {} }] },
		});
		const own = {
			ensure: "equals",
			value: "$doc.ownerId",
			other: "$context.userId",
			...ERROR,
		};
		for (const kind of ["delete", "restore"]) {
			expect(
				notes(acting(only({ [kind]: "docs", value: "$input.id" }), soft)).map(
					({ message }) => message,
				),
			).toEqual([
				expect.stringContaining(
					kind === "restore"
						? 'Add a findMany with "where": { "id": "$input.id" } and "withDeleted": true, since the row is deleted, and an ensure before the write that compare the "ownerId" of its first item with the caller'
						: 'Add a find and an ensure before the write that compare its "ownerId" with the caller',
				),
			]);
			// An id the input does not give.
			expect(
				paths(acting(only({ [kind]: "docs", value: "$context.userId" }), soft)),
			).toEqual([]);
			for (const value of ["$input.id", "$doc", "$doc.id"]) {
				const write = { [kind]: "docs", value };
				expect(act([own, write], {}, soft)).toEqual([]);
				expect(act([write], {}, soft)).toEqual(NOTED);
			}
		}
	});

	test("the steps the note of a restore asks for let only the owner restore (#271)", async () => {
		const useCase = finding();
		useCase.response = { fields: {} };
		useCase.implementation.steps = [
			{
				find: "docs.findMany",
				args: [{ where: { id: "$input.id" }, withDeleted: true }],
				as: "docs",
			},
			{
				ensure: "equals",
				value: "$docs.0.ownerId",
				other: "$context.userId",
				...ERROR,
			},
			{ restore: "docs", value: "$input.id" },
			{ return: {} },
		];
		const spec = acting(useCase, (draft) => {
			draft.output = { dir: "src/domain" };
			draft.outputs = undefined;
			draft.repositories.Docs.deletion = "soft";
			draft.repositories.Docs.actions.push("restore", "findMany");
			draft.commands.Documents.context = CONTEXT;
		});
		const written = JSON.parse(JSON.stringify(spec));
		const served = { ...written, outputs: base.outputs };
		expect(paths(served)).toEqual([]);
		const dir = await makeProject(generate(written));
		try {
			const { App } = await import(join(dir, "src/domain/index.ts"));
			const { Docs } = App.repositories;
			const doc = await Docs.create({ title: "A", ownerId: "owner" });
			await Docs.delete(doc);
			const restore = (id: string, userId: string) =>
				App.commands.Documents.run("act", { id }, { context: { userId } });
			await expect(restore(doc.id, "other")).rejects.toThrow();
			await expect(restore("none", "owner")).rejects.toThrow();
			expect(await Docs.findById(doc.id)).toBeUndefined();
			await restore(doc.id, "owner");
			expect(await Docs.findById(doc.id)).toBeDefined();
		} finally {
			await removeProject(dir);
		}
	});

	test("a patch by an id of the input has a note, unless its where asks for the caller (#608)", () => {
		const told = (where: Draft, id = "$input.id") =>
			notes(
				acting(
					{
						...finding(),
						implementation: {
							steps: [
								{ patch: "docs", id, set: { title: "new" }, where, as: "doc" },
								{ ensure: "exists", value: "$doc", error: "NotFound" },
								{ return: { title: "$doc.title" } },
							],
						},
					},
					(spec) => {
						spec.repositories.Docs.actions.push("patch");
					},
				),
			).map(({ message }) => message);
		expect(told({ title: "old" })).toEqual([
			expect.stringContaining(
				'Add "ownerId": the caller to the "where" of its patch',
			),
		]);
		expect(told({ ownerId: "$context.userId" })).toEqual([]);
		expect(told({ title: "old" }, "$context.userId")).toEqual([]);
	});

	test("a find with include has its row in entity (#271, #355)", () => {
		const told = (checks: unknown[], tried = false) => {
			const useCase = finding(checks);
			useCase.dependencies.topics = "Topics";
			const { steps } = useCase.implementation;
			steps[0].include = { topics: { limit: 5 } };
			steps[steps.length - 1] = { return: { title: "$doc.entity.title" } };
			if (tried) {
				useCase.implementation.steps = [
					{
						try: steps,
						catch: [{ steps: [{ return: { title: "none" } }] }],
					},
				];
			}
			return notes(
				acting(useCase, (spec) => {
					spec.entities.Topic.fields.docId = "id";
					spec.repositories.Topics.parents = {
						docId: { repository: "Docs", onDelete: "restrict" },
					};
					spec.repositories.Topics.actions.push("findMany");
				}),
			).map(({ message }) => message);
		};
		expect(told([])).toEqual([
			expect.stringContaining('compares "$doc.entity.ownerId" with'),
		]);
		const compared = [
			{
				ensure: "equals",
				value: "$doc.entity.ownerId",
				other: "$context.userId",
				error: "NotFound",
			},
		];
		expect(told(compared)).toEqual([]);
		// The same in a try (#607).
		expect(told([], true)).toEqual([
			expect.stringContaining('compares "$doc.entity.ownerId" with'),
		]);
		expect(told(compared, true)).toEqual([]);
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

	test("a service counts when it is given the row and the caller, as code does (#356)", () => {
		const asking = (...args: unknown[]) =>
			acting(finding([{ service: "guard.allow", args }]), (spec) => {
				spec.services = { guard: { import: "../services.ts#guard" } };
			});
		expect(paths(asking("$doc"))).toEqual(["useCases.Act"]);
		expect(paths(asking("$doc", "$context.userId"))).toEqual([]);
	});

	test("the steps of a try are read as the others (#607)", () => {
		const trying = (checks: unknown[]) => {
			const useCase = finding(checks);
			useCase.implementation.steps = [
				{
					try: useCase.implementation.steps,
					catch: [{ on: ["NotFound"], steps: [{ return: { title: "none" } }] }],
				},
			];
			return acting(useCase);
		};
		expect(paths(trying([]))).toEqual(["useCases.Act"]);
		const owned = { eq: ["$doc.ownerId", "$context.userId"] };
		expect(paths(trying([{ ensure: owned, error: "NotFound" }]))).toEqual([]);
	});

	test("a check a catch goes on after guards only what is in its try (#607)", () => {
		const owned = {
			ensure: { eq: ["$doc.ownerId", "$context.userId"] },
			error: "NotFound",
		};
		const attempt = (list: unknown[], ...handlers: object[]) => ({
			try: list,
			catch: handlers,
		});
		const checked = (...handlers: object[]) =>
			paths(acting(finding([attempt([owned], ...handlers)])));
		const none = { return: { title: "none" } };
		const noted = ["useCases.Act"];
		expect(checked({ steps: [] })).toEqual(noted);
		expect(checked({ on: ["NotFound"], steps: [] })).toEqual(noted);
		expect(
			checked({ steps: [{ when: { exists: "$input.id" }, ...none }] }),
		).toEqual(noted);
		expect(checked({ steps: [none] })).toEqual([]);
		expect(checked({ on: ["TypeError"], steps: [] })).toEqual([]);
		// The first entry for the error is the one that runs.
		expect(checked({ on: ["NotFound"], steps: [none] }, { steps: [] })).toEqual(
			[],
		);
		// An inner entry that ends the use case leaves the outer one nothing.
		const inner = attempt([owned], { steps: [none] });
		expect(paths(acting(finding([attempt([inner], { steps: [] })])))).toEqual(
			[],
		);
		// The find is in the list too, which ends with the check.
		const useCase = finding([owned]);
		const [found, exists, check] = useCase.implementation.steps;
		useCase.implementation.steps = [
			attempt([found, exists, check], { steps: [] }),
			none,
		];
		expect(paths(acting(useCase))).toEqual([]);
	});

	test("a write over many rows needs the owner in every way its where can hold (SEC-125)", () => {
		/** Writes the pages of a document, which the caller is checked to own. */
		const writing = (step: Draft, where: unknown) =>
			paths(
				acting(
					{
						...finding(),
						input: { fields: { id: "id", other: "id", title: "text" } },
						response: { fields: { count: "integer" } },
						dependencies: { docs: "Docs", pages: "Pages" },
						implementation: {
							steps: [
								{ find: "docs.findById", args: ["$input.id"], as: "doc" },
								{ ensure: "exists", value: "$doc", error: "NotFound" },
								{
									ensure: "equals",
									value: "$doc.ownerId",
									other: "$context.userId",
									error: "NotFound",
								},
								{ ...step, where, limit: 9, as: "w" },
								{ return: { count: "$w.count" } },
							],
						},
					},
					(spec) => {
						spec.entities.Page = {
							fields: { docId: "id", title: "text", rank: "integer" },
							plugins: ["ownable"],
							change: ["title", "rank"],
						};
						spec.repositories.Pages = {
							entity: "Page",
							actions: ["patchMany", "incrementMany", "deleteMany"],
						};
					},
				),
			);
		const doc = { docId: "$input.id" };
		const mine = { ownerId: "$context.userId" };
		const title = { title: "$input.title" };
		for (const step of [
			{ patchMany: "pages", set: { title: "x" } },
			{ incrementMany: "pages", by: { rank: 1 } },
			{ deleteMany: "pages" },
		]) {
			for (const where of [
				doc,
				mine,
				{ ...doc, ...title },
				{ ...doc, or: [title, { rank: 1 }] },
				{ ...mine, or: [title, { rank: 1 }] },
				{ or: [doc, { ...doc, ...title }] },
				{ or: [doc, mine] },
				{ docId: { in: ["$input.id"] } },
				{ ...title, ownerId: { in: ["$context.userId"] } },
			]) {
				expect([where, writing(step, where)]).toEqual([where, []]);
			}
			for (const where of [
				title,
				{ or: [doc, title] },
				{ or: [mine, title] },
				{ ...title, or: [doc, { rank: 1 }] },
				{ docId: { not: "$input.id" } },
				{ ownerId: { not: "$context.userId" } },
				{ or: [doc, { docId: { not: "$input.id" } }] },
				{ docId: { in: ["$input.id", "$input.other"] } },
				{ docId: { gte: "$input.id" } },
			]) {
				expect([where, writing(step, where)]).toEqual([where, NOTED]);
			}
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
					// Without it the application is refused: no option gives the key.
					(spec) => {
						spec.commands.Documents.context = CONTEXT;
					},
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
