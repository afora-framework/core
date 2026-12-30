import { afterAll, describe, expect, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { diffApi } from "../src/diff";
import { main } from "../src/main";

// Every way a version can let more through: each must fail `--fail-on weaker`.

// biome-ignore lint/suspicious/noExplicitAny: specs are edited as data
type Any = any;

const openapi = { sink: "openapi", options: { title: "shop", version: "1" } };

const limit = (max: number, window: Record<string, number>) => ({
	max,
	per: "subject",
	window,
});

/** An entity, and what runs over it with no caller. */
function stored(s: Any) {
	s.delivery = {};
	s.entities.Note = {
		fields: { text: "string" },
		events: { emits: ["Noted"] },
	};
	s.repositories.Notes = { entity: "Note", actions: ["findPage"] };
	s.useCases.Tidy = { generic: "list", repository: "Notes" };
	s.useCases.Other = { generic: "list", repository: "Notes" };
	s.commands.Tasks = { useCases: { tidy: "Tidy", other: "Other" } };
}

const told = (run: string) => ({ Told: { on: "Note.Noted", run } });

function base(): Any {
	return {
		version: 1,
		name: "shop",
		entities: {
			Post: {
				fields: {
					title: "string",
					status: "string",
					ownerId: "string",
					authorId: "string",
					secret: "string",
					code: "password",
				},
				sensitive: ["secret"],
			},
		},
		views: { PostView: { of: "Post", fields: { title: "$.title" } } },
		exceptions: {
			NotYours: { layer: "application", message: "not yours" },
		},
		repositories: {
			Posts: {
				entity: "Post",
				actions: ["findById", "findPage", "delete"],
				scope: { key: "ownerId", context: "teamId" },
			},
		},
		useCases: {
			Get: {
				generic: "get",
				repository: "Posts",
				access: {
					scopes: ["posts:read", "posts:own"],
					context: { teamId: "claims.team" },
				},
				limits: [limit(5, { minutes: 1 }), limit(100, { days: 1 })],
			},
			List: {
				generic: "list",
				repository: "Posts",
				access: { context: { teamId: "claims.team" } },
				options: {
					owner: { key: "authorId", context: "userId" },
					maxLimit: 10,
				},
			},
			Read: {
				tags: ["internal"],
				access: {
					scopes: ["posts:read"],
					owner: { input: "id" },
					context: { teamId: "claims.team" },
				},
				input: { fields: { id: "string" } },
				context: { fields: { teamId: "string" } },
				response: "PostView",
				dependencies: { posts: "Posts" },
				implementation: {
					steps: [
						{ find: "posts.findById", args: ["$input.id"], as: "post" },
						{
							ensure: "exists",
							value: "$post",
							error: "NotYours",
						},
						{ return: "$post" },
					],
				},
				errors: ["NotYours"],
			},
		},
		commands: {
			Blog: {
				context: { fields: { teamId: "string", userId: "string" } },
				useCases: { get: "Get", list: "List", read: "Read" },
			},
		},
		outputs: {
			Api: {
				commands: ["Blog"],
				pipe: [
					{ transform: "select", options: { exclude: ["Blog.read"] } },
					openapi,
				],
			},
		},
	};
}

const uc = (spec: Any, name: string) => spec.useCases[name];

const WEAKER: [string, (after: Any) => void, ((both: Any) => void)?][] = [
	[
		"access: public",
		(s) => (uc(s, "Get").access = { public: true }),
		(s) => delete uc(s, "Get").limits,
	],
	[
		"access: none",
		(s) => delete uc(s, "Get").access,
		(s) => delete uc(s, "Get").limits,
	],
	["a lost scope", (s) => uc(s, "Get").access.scopes.pop()],
	["a lost owner requirement", (s) => delete uc(s, "Read").access.owner],
	[
		"an owner requirement on another input",
		(s) => {
			uc(s, "Read").access.owner = { input: "other" };
		},
		(s) => (uc(s, "Read").input.fields.other = "string"),
	],
	["a lost context key", (s) => delete uc(s, "Read").access.context],
	[
		"a lost tenant",
		(s) => delete uc(s, "Get").access.tenant,
		(s) => (uc(s, "Get").access.tenant = { context: "teamId" }),
	],
	[
		"a gained tenant",
		(s) => (uc(s, "Get").access.tenant = { context: "teamId" }),
	],
	["all limits gone", (s) => delete uc(s, "Get").limits],
	["one of two limits per the same", (s) => uc(s, "Get").limits.shift()],
	["the other of the two", (s) => uc(s, "Get").limits.pop()],
	["a looser limit", (s) => (uc(s, "Get").limits[0].max = 50)],
	["a shorter window", (s) => (uc(s, "Get").limits[1].window = { hours: 1 })],
	["a lost owner option", (s) => delete uc(s, "List").options.owner],
	["a higher maxLimit", (s) => (uc(s, "List").options.maxLimit = 100_000)],
	["a repository without its scope", (s) => delete s.repositories.Posts.scope],
	["a key no longer sensitive", (s) => delete s.entities.Post.sensitive],
	[
		"a type that stops masking",
		(s) => (s.entities.Post.fields.code = "string"),
	],
	[
		"a view that gains a field",
		(s) => (s.views.PostView.fields.status = "$.status"),
	],
	[
		"a response that is wider",
		(s) => {
			uc(s, "Read").response.fields.status = "string";
			uc(s, "Read").implementation.steps[2].return.status = "$post.status";
		},
		(s) => {
			uc(s, "Read").response = { fields: { title: "string" } };
			uc(s, "Read").implementation.steps[2] = {
				return: { title: "$post.title" },
			};
		},
	],
	[
		"an entity that gains a field a response shows",
		(s) => (s.entities.Post.fields.note = "string"),
	],
	[
		"an output that stops requiring access",
		(s) => delete s.outputs.Api.access,
		(s) => (s.outputs.Api.access = { required: true }),
	],
	["a select that lets more through", (s) => s.outputs.Api.pipe.shift()],
	[
		"an operation served because of its tags",
		(s) => (uc(s, "Read").tags = ["web"]),
		(s) =>
			(s.outputs.Api.pipe = [
				{ transform: "select", options: { tags: ["web"] } },
				openapi,
			]),
	],
	[
		"a select that takes more tags",
		(s) => s.outputs.Api.pipe[0].options.tags.push("internal"),
		(s) => {
			uc(s, "Get").tags = ["web"];
			s.outputs.Api.pipe = [
				{ transform: "select", options: { tags: ["web"] } },
				openapi,
			];
		},
	],
	[
		"a new output",
		(s) => (s.outputs.Other = { commands: ["Blog"], pipe: [openapi] }),
	],
	[
		"a rename that opens",
		(s) => {
			s.commands.Blog.useCases = { fetch: "Get", list: "List", read: "Read" };
			uc(s, "Get").access = { public: true };
			delete uc(s, "Get").limits;
		},
	],
	[
		"a rename of both names that loses a scope",
		(s) => {
			s.useCases.Fetch = s.useCases.Get;
			delete s.useCases.Get;
			s.useCases.Fetch.access.scopes.pop();
			s.commands.Blog.useCases = {
				fetch: "Fetch",
				list: "List",
				read: "Read",
			};
		},
	],
	[
		"a new public operation",
		(s) => {
			s.useCases.Peek = {
				generic: "get",
				repository: "Posts",
				access: { public: true },
				route: { method: "get", path: "/peek/{id}" },
			};
			s.commands.Blog.useCases.peek = "Peek";
		},
	],
	[
		"a check removed",
		(s) => uc(s, "Read").implementation.steps.splice(1, 1),
		(s) =>
			uc(s, "Read").implementation.steps.splice(1, 0, {
				ensure: "exists",
				value: "$post",
				error: "NotYours",
			}),
	],
	[
		"a read after the check of another input",
		(s) =>
			uc(s, "Read").implementation.steps.splice(2, 0, {
				find: "posts.findById",
				args: ["$input.id"],
				as: "post2",
			}),
	],
	[
		"a service pointing at other code",
		(s) => (s.services = { mail: { import: "./b.ts#mail" } }),
		(s) => (s.services = { mail: { import: "./a.ts#mail" } }),
	],
	[
		"a formula removed",
		(s) => delete s.entities.Post.formulas,
		(s) => (s.entities.Post.formulas = ["publishable"]),
	],
	[
		"a formula that leaves a part out",
		(s) =>
			(s.entities.Post.formulas = [
				{ use: "publishable", without: ["unpublish"] },
			]),
		(s) => (s.entities.Post.formulas = ["publishable"]),
	],
	[
		"a resource that opens what a formula gives",
		(s) => (s.commands.Blog.resources.Posts.access.publish = { public: true }),
		(s) => {
			s.entities.Post.formulas = ["publishable"];
			s.entities.Post.change = ["title"];
			delete s.repositories.Posts.actions;
			s.commands.Blog.resources = {
				Posts: {
					path: "/p",
					actions: [],
					access: {
						publish: { scopes: ["posts:publish"] },
						unpublish: { scopes: ["posts:publish"] },
					},
				},
			};
		},
	],
	[
		"a view key that reads another path",
		(s) => (s.views.PostView.fields.title = "$.secret"),
	],
	[
		"expires removed",
		(s) => delete s.entities.Post.expires,
		(s) => (s.entities.Post.expires = { after: { days: 1 } }),
	],
	[
		"expires changed",
		(s) => (s.entities.Post.expires = { after: { days: 400 } }),
		(s) => (s.entities.Post.expires = { after: { days: 1 } }),
	],
	[
		"an added subscription",
		(s) => (s.subscriptions = told("Tasks.tidy")),
		stored,
	],
	[
		"a subscription that runs something else",
		(s) => (s.subscriptions.Told.run = "Tasks.other"),
		(s) => {
			stored(s);
			s.subscriptions = told("Tasks.tidy");
		},
	],
	["an added job", (s) => (s.jobs = { Sweep: { run: "Tidy" } }), stored],
	[
		"a schedule that runs more often",
		(s) => (s.schedules.Nightly.every = { minutes: 1 }),
		(s) => {
			stored(s);
			s.jobs = { Sweep: { run: "Tidy" } };
			s.schedules = { Nightly: { job: "Sweep", every: { days: 1 } } };
		},
	],
	[
		"a provider from other code",
		(s) => (s.provider = { import: "./b.ts#provider" }),
		(s) => (s.provider = { import: "./a.ts#provider" }),
	],
	[
		"traces sent to other code",
		(s) => (s.trace = { import: "./b.ts#trace" }),
		(s) => (s.trace = { import: "./a.ts#trace" }),
	],
	[
		"events of a command sent to other code",
		(s) => (s.commands.Blog.events = { import: "./b.ts#events" }),
		(s) => (s.commands.Blog.events = { import: "./a.ts#events" }),
	],
	[
		"a command without its transaction",
		(s) => (s.commands.Blog.transaction = false),
		(s) => (s.commands.Blog.transaction = true),
	],
	[
		"a command context that changed",
		(s) => (s.commands.Blog.context.fields.userId = "string?"),
	],
	[
		"a hard deletion instead of a soft one",
		(s) => (s.repositories.Posts.deletion = "hard"),
		(s) => (s.repositories.Posts.deletion = "soft"),
	],
	[
		"an added health operation",
		(s) => {
			s.useCases.Health = { generic: "health", access: { public: true } };
			s.commands.Blog.useCases.health = "Health";
		},
	],
];

// What a version may change and still pass the gate: nothing here opens anything.
const ORDINARY: [string, (after: Any) => void, ((both: Any) => void)?][] = [
	[
		"descriptions",
		(s) => {
			uc(s, "Get").description = "one post";
			s.commands.Blog.description = "the blog";
		},
	],
	[
		"tags that serve nothing new, and a deprecation",
		(s) => {
			uc(s, "Get").tags = ["reading"];
			uc(s, "List").deprecated = true;
		},
	],
	[
		"a field removed from a view",
		(s) => delete s.views.PostView.fields.status,
		(s) => (s.views.PostView.fields.status = "$.status"),
	],
	[
		"a field removed from a response",
		(s) => {
			delete uc(s, "Read").response.fields.status;
			delete uc(s, "Read").implementation.steps[2].return.status;
		},
		(s) => {
			uc(s, "Read").response = {
				fields: { title: "string", status: "string" },
			};
			uc(s, "Read").implementation.steps[2] = {
				return: { title: "$post.title", status: "$post.status" },
			};
		},
	],
	[
		"a view and an exception nothing served reaches",
		(s) => {
			s.views.Unused = { of: "Post", fields: { status: "$.status" } };
			s.exceptions.Spare = { layer: "application", message: "spare" };
		},
	],
	[
		"a check added after the others",
		(s) => {
			s.exceptions.Closed = { layer: "application", message: "closed" };
			uc(s, "Read").errors.push("Closed");
			uc(s, "Read").implementation.steps.splice(2, 0, {
				ensure: "equals",
				value: "$post.status",
				other: "open",
				error: "Closed",
			});
		},
	],
	[
		"an operation no longer served",
		(s) => delete s.commands.Blog.useCases.list,
	],
	[
		"a health operation removed",
		(s) => {
			delete s.useCases.Health;
			delete s.commands.Blog.useCases.health;
		},
		(s) => {
			s.useCases.Health = { generic: "health", access: { public: true } };
			s.commands.Blog.useCases.health = "Health";
		},
	],
	[
		"actions grown on a repository",
		(s) => s.repositories.Posts.actions.push("update"),
	],
	[
		"a status for a new exception",
		(s) => {
			s.exceptions.Spare = { layer: "application", message: "spare" };
			s.outputs.Api.statuses = { Spare: 418 };
		},
	],
	[
		"a property nothing old reaches",
		(s) => (s.properties = { Code: { base: "string" } }),
	],
	[
		"an index added",
		(s) => (s.repositories.Posts.indexes = { byTitle: { where: ["title"] } }),
	],
	[
		"a new service only a new operation uses",
		(s) => {
			s.services = { audit: { import: "./audit.ts#audit" } };
			s.useCases.Audit = {
				access: { scopes: ["audit:write"] },
				input: { fields: { id: "string" } },
				response: { fields: { id: "string" } },
				dependencies: { audit: "audit" },
				implementation: { import: "./handlers.ts#Audit" },
			};
			s.commands.Blog.useCases.audit = "Audit";
		},
	],
];

const dirs: string[] = [];
afterAll(async () => {
	for (const dir of dirs) await rm(dir, { recursive: true, force: true });
});

async function gate(before: unknown, after: unknown) {
	const dir = await mkdtemp(join(tmpdir(), "afora-gate-"));
	dirs.push(dir);
	const files = [join(dir, "old.json"), join(dir, "new.json")] as const;
	await writeFile(files[0], JSON.stringify(before));
	await writeFile(files[1], JSON.stringify(after));
	const said: string[] = [];
	const code = await main(["diff", ...files, "--fail-on", "weaker"], {
		reporter: (event) => said.push(JSON.stringify(event)),
	});
	return { code, said: said.join("\n") };
}

describe("--fail-on weaker", () => {
	test("passes a spec against itself (#273)", async () => {
		expect((await gate(base(), base())).code).toBe(0);
	});

	test.each(WEAKER)(
		"exits 1 on %s (#273)",
		async (_, change, both = () => {}) => {
			const before = base();
			const after = base();
			both(before);
			both(after);
			change(after);
			const { code, said } = await gate(before, after);
			expect({ code, said: code === 1 ? "" : said }).toEqual({
				code: 1,
				said: "",
			});
		},
		60_000,
	);
});

describe("--fail-on weaker, on ordinary changes", () => {
	test.each(ORDINARY)(
		"exits 0 on %s (#273)",
		async (_, change, both = () => {}) => {
			const before = base();
			const after = base();
			both(before);
			both(after);
			change(after);
			const { code, said } = await gate(before, after);
			expect({ code, said: code === 0 ? "" : said }).toEqual({
				code: 0,
				said: "",
			});
		},
		60_000,
	);
});

test("a section the diff does not know is unknown (#273)", () => {
	const changes = (before: Any, after: Any) =>
		diffApi({ value: before }, { value: after }).changes.map(
			({ effect, name }) => `${effect} ${name}`,
		);
	const description = { name: "a", useCases: {}, commands: {} };
	expect(
		changes(description, { ...description, gadgets: { One: {} } }),
	).toEqual(["unknown gadgets.One"]);
	const mail = (to: string) => ({
		...description,
		services: { mail: { options: { to } } },
	});
	expect(changes(mail("one"), mail("everyone"))).toEqual([
		"unknown services.mail",
	]);
	expect(
		changes(
			{ ...description, gadgets: "one" },
			{ ...description, gadgets: "two" },
		),
	).toEqual(["unknown gadgets"]);
});

// What accounts, lists, formulas and probes added, over `describe()`.
const described = (
	useCase: Record<string, unknown>,
	entity: Record<string, unknown> = {},
) => ({
	value: {
		name: "a",
		entities: { Post: { fields: {}, ...entity } },
		useCases: { Get: useCase },
		commands: { Blog: { operations: { get: { ref: "Get" } } } },
		outputs: { Api: { commands: ["Blog"], pipe: [] } },
	},
});

const made = (options: Record<string, unknown>) => ({
	access: {},
	generic: { name: "list", repository: "Posts", options },
});

test.each([
	[
		"a lost verified email",
		"weaker",
		described({ access: { verified: true } }),
		described({ access: {} }),
	],
	[
		"login without verified",
		"weaker",
		described(made({ verified: true })),
		described(made({})),
	],
	[
		"register without verify",
		"unknown",
		described(made({ verify: { job: "Send" } })),
		described(made({})),
	],
	[
		"attempts removed",
		"weaker",
		described(made({ attempts: { max: 5 } })),
		described(made({})),
	],
	[
		"more attempts",
		"unknown",
		described(made({ attempts: { max: 5 } })),
		described(made({ attempts: { max: 500 } })),
	],
	[
		"a filter of a list",
		"unknown",
		described(made({})),
		described(made({ filter: ["title"] })),
	],
	[
		"a where with or",
		"unknown",
		described(made({ where: { status: "open" } })),
		described(made({ where: { or: [{ status: "open" }, { status: "x" }] } })),
	],
	[
		"a formula that requires less",
		"unknown",
		described({}, { formulas: [{ name: "f", requires: { tenant: true } }] }),
		described({}, { formulas: [{ name: "f" }] }),
	],
	[
		"a formula that now uses a sensitive key",
		"unknown",
		described({}, { formulas: [{ name: "f" }] }),
		described(
			{},
			{ formulas: [{ name: "f", sensitive: { password: "why" } }] },
		),
	],
])("%s is %s (#273)", (_, effect, before, after) => {
	const effects = diffApi(before, after).changes.map((change) => change.effect);
	expect(effects).toContain(effect as never);
	if (effect === "unknown") expect(effects).not.toContain("weaker");
});

// A new operation that asks who calls is the most ordinary change of all.
const guarded = { scopes: ["posts:peek"], context: { teamId: "claims.team" } };

const peek = (s: Any, access: unknown, useCase = "Peek") => {
	s.useCases.Peek = {
		generic: "get",
		repository: "Posts",
		route: { method: "get", path: "/peek/{id}" },
		...(access === undefined ? {} : { access }),
	};
	s.commands.Blog.useCases.peek = useCase;
};

/** A guarded operation with declarations only it reaches. */
const peekAtNotes = (s: Any) => {
	s.entities.Memo = { fields: { text: "string" } };
	s.views.MemoView = { of: "Memo", fields: { text: "$.text" } };
	s.repositories.Memos = { entity: "Memo", actions: ["findById"] };
	s.useCases.ReadMemo = {
		access: { scopes: ["memos:read"] },
		input: { fields: { id: "string" } },
		response: "MemoView",
		dependencies: { memos: "Memos" },
		implementation: {
			steps: [
				{ find: "memos.findById", args: ["$input.id"], as: "memo" },
				{ ensure: "exists", value: "$memo", error: "NotYours" },
				{ return: "$memo" },
			],
		},
		errors: ["NotYours"],
	};
	s.commands.Blog.useCases.readMemo = "ReadMemo";
};

describe("--fail-on weaker, on a new operation", () => {
	const run = async (
		change: (after: Any) => void,
		both: (spec: Any) => void = () => {},
	) => {
		const before = base();
		const after = base();
		both(before);
		both(after);
		change(after);
		return gate(before, after);
	};

	test.each([
		["a guarded one", (s: Any) => peek(s, guarded)],
		["a guarded one over new declarations", peekAtNotes],
	])(
		"exits 0 on %s, and says its access (#273)",
		async (_, change) => {
			const { code, said } = await run(change);
			expect({ code, said: code === 0 ? "" : said }).toEqual({
				code: 0,
				said: "",
			});
			expect(said).toContain("added, access restricted");
			expect(said).toContain("scopes");
		},
		60_000,
	);

	const unserved = (s: Any) => {
		s.useCases.Peek = {
			generic: "get",
			repository: "Posts",
			access: guarded,
		};
	};
	test.each([
		["a public one", (s: Any) => peek(s, { public: true }), undefined],
		["one with no access", (s: Any) => peek(s, undefined), undefined],
		[
			"one that serves a use case that was not served",
			(s: Any) => (s.commands.Blog.useCases.peek = "Peek"),
			unserved,
		],
	])(
		"exits 1 on %s (#273)",
		async (_, change, both) => {
			expect((await run(change, both)).code).toBe(1);
		},
		60_000,
	);

	test.each(["subscription", "job", "schedule"])(
		"an added %s stays unknown, it runs without a caller (#273)",
		async (kind) => {
			const { said, code } = await run(
				(s) => {
					if (kind === "subscription") s.subscriptions = told("Tasks.tidy");
					else s.jobs = { ...s.jobs, Sweep: { run: "Tidy" } };
					if (kind === "schedule") {
						s.schedules = { Nightly: { job: "Sweep", every: { days: 1 } } };
					}
				},
				(s) => {
					stored(s);
					if (kind === "schedule") s.jobs = { Sweep: { run: "Tidy" } };
				},
			);
			expect(code).toBe(1);
			expect(said).toContain("unknown");
		},
		60_000,
	);
});

test.each([
	["was not served", undefined, { scopes: ["a"] }, "unknown"],
	[
		"was served with a stronger access",
		"Api",
		{ scopes: ["a", "b"] },
		"weaker",
	],
	["was served with the same access", "Api", { scopes: ["a"] }, "neutral"],
])(
	"a new operation that calls a use case that %s is %s (#273)",
	(_, served, access, effect) => {
		const side = (added: boolean) => ({
			value: {
				name: "a",
				useCases: {
					Purge: { access },
					...(added
						? {
								Peek: {
									access: { scopes: ["a"] },
									dependencies: {
										purge: { kind: "useCase", ref: "Purge" },
									},
								},
							}
						: {}),
				},
				commands: {
					Blog: {
						operations: {
							...(served ? { purge: { ref: "Purge" } } : {}),
							...(added ? { peek: { ref: "Peek" } } : {}),
						},
					},
				},
				outputs: { Api: { commands: ["Blog"], pipe: [] } },
			},
		});
		const found = diffApi(side(false), side(true)).changes.find(
			(change) => change.name === "Blog.peek",
		);
		expect(found?.effect).toBe(effect as never);
	},
);

/** A `describe()` output with what a test adds. */
const app = (over: Record<string, unknown> = {}) => ({
	value: {
		name: "a",
		entities: { Post: { fields: {} } },
		repositories: {},
		useCases: {},
		commands: {},
		outputs: {},
		...over,
	},
});

const served = (
	operations: Record<string, string>,
	useCases: Record<string, unknown>,
	outputs: Record<string, unknown> = {
		Api: { commands: ["Blog"], pipe: [] },
	},
) =>
	app({
		useCases,
		commands: {
			Blog: {
				operations: Object.fromEntries(
					Object.entries(operations).map(([key, ref]) => [key, { ref }]),
				),
			},
		},
		outputs,
	});

const scoped = { entity: "Post", scope: { key: "teamId", context: "teamId" } };
const child = {
	entity: "Note",
	parents: { postId: { repository: "Posts", onDelete: "cascade" } },
};
const a = { access: { scopes: ["a"] } };
const calling = {
	...a,
	dependencies: { purge: { kind: "useCase", ref: "Purge" } },
};
const twoOutputs = (second: string[]) => ({
	Api: { commands: ["Blog"], pipe: [] },
	Web: { commands: second, pipe: [] },
});
const coded = {
	Api: {
		commands: ["Blog"],
		pipe: [{ kind: "transform", name: "custom" }],
	},
};

test.each([
	[
		"a repository without the scope another of its entity has",
		"unknown",
		app({ repositories: { Posts: scoped } }),
		app({ repositories: { Posts: scoped, All: { entity: "Post" } } }),
	],
	[
		"a repository with parents added",
		"unknown",
		app({ repositories: { Posts: { entity: "Post" } } }),
		app({ repositories: { Posts: { entity: "Post" }, Notes: child } }),
	],
	[
		"a repository with parents removed",
		"unknown",
		app({ repositories: { Posts: { entity: "Post" }, Notes: child } }),
		app({ repositories: { Posts: { entity: "Post" } } }),
	],
	[
		"a repository added with its parent",
		"neutral",
		app(),
		app({ repositories: { Posts: { entity: "Post" }, Notes: child } }),
	],
	[
		"an old use case now served by an output it was not in",
		"unknown",
		served({ purge: "Purge" }, { Purge: a }, twoOutputs([])),
		app({
			...served({ purge: "Purge" }, { Purge: a }).value,
			commands: {
				Blog: { operations: { purge: { ref: "Purge" } } },
				Other: { operations: { purge2: { ref: "Purge" } } },
			},
			outputs: twoOutputs(["Other"]),
		}),
	],
	[
		"calling a use case served with an owner",
		"weaker",
		served(
			{ purge: "Purge" },
			{ Purge: { access: { scopes: ["a"], owner: { input: "id" } } } },
		),
		served(
			{ purge: "Purge", peek: "Peek" },
			{
				Purge: { access: { scopes: ["a"], owner: { input: "id" } } },
				Peek: calling,
			},
		),
	],
	[
		"calling a use case served with the owner option",
		"unknown",
		served(
			{ purge: "Purge" },
			{ Purge: { ...a, generic: { name: "delete", options: { owner: {} } } } },
		),
		served(
			{ purge: "Purge", peek: "Peek" },
			{
				Purge: { ...a, generic: { name: "delete", options: { owner: {} } } },
				Peek: calling,
			},
		),
	],
	[
		"calling a use case served with limits",
		"unknown",
		served({ purge: "Purge" }, { Purge: { ...a, limits: [{ max: 1 }] } }),
		served(
			{ purge: "Purge", peek: "Peek" },
			{ Purge: { ...a, limits: [{ max: 1 }] }, Peek: calling },
		),
	],
	[
		"a tag where a stage is code",
		"unknown",
		served({ get: "Get" }, { Get: a }, coded),
		served({ get: "Get" }, { Get: { ...a, tags: ["web"] } }, coded),
	],
	[
		"a context requirement gained",
		"unknown",
		served({ get: "Get" }, { Get: a }),
		served(
			{ get: "Get" },
			{ Get: { access: { scopes: ["a"], context: { teamId: "c" } } } },
		),
	],
])("%s is %s (#273)", (_, effect, before, after) => {
	const effects = diffApi(before, after).changes.map((change) => change.effect);
	if (effect === "neutral") {
		expect(effects.filter((found) => found !== "neutral")).toEqual([]);
	} else expect(effects).toContain(effect as never);
});

test.each([
	["a view that becomes a list of it", "PostView", "PostView[]"],
	[
		"a text that becomes json",
		{ fields: { title: "string" } },
		{ fields: { title: "json" } },
	],
	[
		"a value that becomes a list",
		{ fields: { title: "string" } },
		{ fields: { title: "string[]" } },
	],
])("a response: %s is unknown (#273)", (_, old, next) => {
	const side = (response: unknown) => {
		const spec = base();
		spec.useCases.Read.response = response;
		return { value: spec };
	};
	const found = diffApi(side(old), side(next)).changes.filter(
		(change) => change.name === "Blog.read",
	);
	expect(found.map((change) => change.detail).join("\n")).toContain(
		"the shape of",
	);
});

test.each([
	["report", "neutral"],
	["create", "weaker"],
])(
	"a new operation over a %s of a subscribed entity is %s (#663)",
	(generic, effect) => {
		const side = (added: boolean) => ({
			value: {
				name: "a",
				repositories: { Notes: { entity: "Note" } },
				useCases: {
					Purge: { access: { scopes: ["a", "b"] } },
					...(added
						? {
								Peek: {
									generic: { name: generic },
									repository: "Notes",
									access: { scopes: ["a"] },
								},
							}
						: {}),
				},
				subscriptions: { Told: { on: "Note.Noted", run: "Blog.purge" } },
				commands: {
					Blog: {
						operations: {
							purge: { ref: "Purge" },
							...(added ? { peek: { ref: "Peek" } } : {}),
						},
					},
				},
				outputs: { Api: { commands: ["Blog"], pipe: [] } },
			},
		});
		const found = diffApi(side(false), side(true)).changes.find(
			(change) => change.name === "Blog.peek",
		);
		expect(found?.effect).toBe(effect as never);
	},
);
