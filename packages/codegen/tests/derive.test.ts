import { describe, expect, test } from "bun:test";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import * as core from "@afora/core";
import { statusOf } from "../../../src/core/output/status";
import type {
	CodegenOptions,
	ProviderCatalogEntry,
	ResolvedSpec,
	Spec,
} from "../src";
import {
	checkSpec,
	deriveSpec,
	generate,
	normalizeSpec,
	specWarnings,
	validateSpec,
} from "../src";
import { KIND_OF } from "../src/spec/types";
import { blogSpec, quickstartSpec, ticketSalesSpec } from "./fixtures";
import { makeProject, removeProject } from "./project";

// biome-ignore lint/suspicious/noExplicitAny: specs the tests change, and fields no type has yet
type Draft = Record<string, any>;

const root = join(import.meta.dir, "../../..");
const readSpec = (path: string): Draft =>
	JSON.parse(readFileSync(join(root, path), "utf8"));

const options: CodegenOptions = {
	stages: [
		{ name: "hono", module: "@afora/hono", export: "hono", kind: "sink" },
	],
};

/**
 * The one recorded run whose spec is refused since 27.1.0-rc.2: a field where a
 * query option goes, which answered 500 to every ticket (#459).
 */
const REFUSED = "2026-12-15T18-49-58-claude-sonnet-5-5-b2-memory-10";

/** The specs agents wrote in the recorded runs of the evaluation. */
const runs: [string, Draft][] = readdirSync(
	join(root, "examples/agent-built/runs"),
)
	.sort()
	.filter((run) => run !== REFUSED)
	.map((run) => `examples/agent-built/runs/${run}/afora.json`)
	.filter((path) => existsSync(join(root, path)))
	.map((path) => [path, readSpec(path)]);

const examples: [string, Draft][] = [
	"examples/agent-built/afora.json",
	"examples/blog/afora.json",
	"examples/interop/quickstart.afora.json",
].map((path) => [path, readSpec(path)]);

const derive = (spec: Draft, extended?: Record<string, ResolvedSpec>) =>
	deriveSpec(spec as Spec, extended, options);
const derivedOf = (spec: Draft): Draft => derive(spec).spec as Draft;
const valueAt = (spec: Draft, path: readonly (string | number)[]): unknown =>
	path.reduce<unknown>(
		(value, key) => (value as Draft | undefined)?.[key],
		spec,
	);
const listed = (spec: Draft, extended?: Record<string, ResolvedSpec>) =>
	Object.fromEntries(
		derive(spec, extended).derived.map(({ path, value }) => [
			path.join("."),
			value,
		]),
	);

/** Posts and their authors, with nothing derivable written. */
const bare = (change: (spec: Draft) => void = () => {}): Draft => {
	const spec: Draft = {
		version: 1,
		provider: "inMemory",
		entities: {
			Author: { fields: { name: "text" }, change: ["name"] },
			Post: {
				fields: {
					title: "text",
					slug: "slug",
					seats: "integer",
					author: "Author",
				},
				change: ["title"],
			},
		},
		repositories: {
			Authors: { entity: "Author" },
			Posts: { entity: "Post" },
		},
		exceptions: {
			PostNotFound: { layer: "use-case", status: 404 },
			PostFull: { layer: "use-case", status: 409 },
		},
		useCases: {
			CreatePost: { generic: "create", repository: "Posts" },
			ReadPost: {
				input: { fields: { slug: "slug" } },
				response: { fields: { post: "Post" } },
				dependencies: { posts: "Posts" },
				errors: ["PostNotFound"],
				implementation: {
					steps: [
						{ find: "posts.findBySlug", args: ["$input.slug"], as: "post" },
						{ ensure: "exists", value: "$post", error: "PostNotFound" },
						{ return: { post: "$post" } },
					],
				},
			},
		},
		outputs: { Api: { pipe: [] } },
	};
	change(spec);
	return spec;
};

/** A use case that counts, checks and then writes. */
const limited = {
	input: { fields: { name: "text" } },
	response: { fields: { author: "Author" } },
	dependencies: { posts: "Posts", authors: "Authors" },
	errors: ["PostFull"],
	implementation: {
		steps: [
			{ find: "posts.count", as: "count" },
			{ ensure: "lessThan", value: "$count", other: 10, error: "PostFull" },
			{ create: "authors", value: { name: "$input.name" }, as: "author" },
			{ return: { author: "$author" } },
		],
	},
};

const withoutStatus = (spec: Draft): Draft => {
	const copy = structuredClone(spec);
	for (const exception of Object.values<Draft>(copy.exceptions ?? {})) {
		delete exception.status;
	}
	return copy;
};

describe("deriveSpec", () => {
	test("fills in actions, relations, commands and statuses, and the result is valid (#466)", () => {
		const { spec } = derive(bare());
		expect(listed(bare())).toEqual({
			"repositories.Posts.relations": ["Authors"],
			"repositories.Authors.actions": ["findById"],
			"repositories.Posts.actions": ["findBySlug", "create"],
			"commands.PostCommands": {
				useCases: { createPost: "CreatePost", readPost: "ReadPost" },
			},
			"outputs.Api.commands": ["PostCommands"],
			"outputs.Api.statuses.PostFull": 409,
			"outputs.Api.statuses.PostNotFound": 404,
		});
		expect(validateSpec(withoutStatus(spec as Draft) as Spec)).toEqual([]);
	});

	test("each derived value says where it came from, and is at its path (#466)", () => {
		const input = bare((spec) => {
			spec.useCases.AddAuthor = limited;
		});
		const { spec, derived } = derive(input);
		for (const { path, from } of derived) {
			expect(valueAt(spec as Draft, path)).toBeDefined();
			expect(from.length).toBeGreaterThan(0);
			for (const source of from) {
				expect(valueAt(spec as Draft, source)).toBeDefined();
			}
		}
		const from = Object.fromEntries(
			derived.map((value) => [value.path.join("."), value.from]),
		);
		expect(from["repositories.Posts.relations"]).toEqual([
			["entities", "Post", "fields", "author"],
			["repositories", "Authors"],
		]);
		expect(from["repositories.Posts.actions"]).toEqual([
			["useCases", "CreatePost"],
			["useCases", "ReadPost", "implementation", "steps", 0],
			["useCases", "AddAuthor", "implementation", "steps", 0],
		]);
		expect(from["commands.AuthorCommands.transaction"]).toEqual([
			["useCases", "AddAuthor", "implementation", "steps"],
		]);
		expect(from["outputs.Api.statuses.PostFull"]).toEqual([
			["exceptions", "PostFull", "status"],
		]);
	});

	test("an explicit value always wins (#466)", () => {
		const spec = bare((spec) => {
			spec.repositories.Posts.actions = ["create"];
			spec.repositories.Posts.relations = [];
			spec.repositories.Authors.actions = [];
			spec.outputs.Api.statuses = { PostNotFound: 410 };
			spec.commands = {
				Writing: { useCases: { write: "CreatePost" }, transaction: false },
			};
		});
		const out = derivedOf(spec);
		expect(out.repositories).toEqual(spec.repositories);
		expect(out.commands.Writing).toEqual(spec.commands.Writing);
		expect(out.commands.PostCommands).toEqual({
			useCases: { readPost: "ReadPost" },
		});
		expect(out.outputs.Api).toEqual({
			pipe: [],
			commands: ["PostCommands"],
			statuses: { PostNotFound: 410, PostFull: 409 },
		});
	});

	test("a findBy stays limited to unique keys: the validator refuses a derived one (#466)", () => {
		const spec = bare((spec) => {
			spec.useCases.ReadPost.implementation.steps[0].find = "posts.findByTitle";
		});
		expect(
			validateSpec(withoutStatus(derivedOf(spec)) as Spec).map(
				({ code, path }) => `${code}@${path.join(".")}`,
			),
		).toEqual(["action_not_unique@repositories.Posts.actions.0"]);
	});
});

describe("derived actions", () => {
	const actionsOf = (change: (spec: Draft) => void) => {
		const out = derivedOf(bare(change)).repositories;
		return { posts: out.Posts.actions, authors: out.Authors.actions };
	};

	test("the options of a standard use case add theirs (#466)", () => {
		const { posts, authors } = actionsOf((spec) => {
			spec.useCases = {
				Back: {
					generic: "restore",
					repository: "Posts",
					options: { owner: { key: "title", context: "userId" } },
				},
				Out: {
					generic: "logout",
					repository: "Posts",
					options: { sessions: "Authors", token: { versionFrom: "seats" } },
				},
			};
		});
		expect(posts).toEqual(
			expect.arrayContaining(["restore", "increment", "exists"]),
		);
		expect(authors).toEqual(["findById", "create", "delete", "increment"]);
	});

	test("a repository given to code is left for the author to list (#466)", () => {
		const code = { import: "../handlers/post#post" };
		const cases: ((spec: Draft) => void)[] = [
			(spec) => {
				spec.useCases.ReadPost.implementation = code;
			},
			(spec) => {
				spec.useCases.ReadPost.implementation.steps.unshift({
					run: "check",
					fn: code,
				});
			},
			(spec) => {
				spec.useCases.CreatePost.options = {
					before: code,
					dependencies: { posts: "Posts" },
				};
			},
		];
		for (const change of cases) {
			const { posts, authors } = actionsOf(change);
			expect(posts).toBeUndefined();
			expect(authors).toEqual(["findById"]);
		}
	});

	test("a repository nothing uses gets none, which the validator reports (#466)", () => {
		const spec = bare((spec) => {
			spec.entities.Tag = { fields: { name: "text" } };
			spec.repositories.Tags = { entity: "Tag" };
		});
		expect(derivedOf(spec).repositories.Tags).toEqual({ entity: "Tag" });
	});

	test("a parent is read by id (#466)", () => {
		const { authors } = actionsOf((spec) => {
			spec.entities.Post.fields = {
				title: "text",
				slug: "slug",
				authorId: "id",
			};
			spec.repositories.Posts.parents = {
				authorId: { repository: "Authors", onDelete: "cascade" },
			};
		});
		expect(authors).toEqual(["findById"]);
	});

	test("relations with two repositories to choose from are left for the author (#466)", () => {
		const spec = bare((spec) => {
			spec.repositories.OldAuthors = {
				entity: "Author",
				actions: ["findById"],
			};
		});
		expect(derivedOf(spec).repositories.Posts.relations).toBeUndefined();
	});
});

describe("derived commands", () => {
	const commandsOf = (change: (spec: Draft) => void): Draft =>
		derivedOf(bare(change)).commands;

	test("without an output that leaves commands out, none is derived (#466)", () => {
		for (const outputs of [
			undefined,
			{},
			{ Api: { commands: [], pipe: [] } },
		]) {
			const spec = bare((spec) => {
				if (outputs === undefined) delete spec.outputs;
				else spec.outputs = outputs;
			});
			expect(derivedOf(spec).commands).toBeUndefined();
		}
	});

	test("the names do not depend on the order of the keys (#466)", () => {
		const reversed = (value: unknown): unknown =>
			typeof value === "object" && value !== null && !Array.isArray(value)
				? Object.fromEntries(
						Object.entries(value)
							.reverse()
							.map(([key, inner]) => [key, reversed(inner)]),
					)
				: value;
		const spec = bare((spec) => {
			spec.useCases.AddAuthor = limited;
		});
		const other = derivedOf(reversed(spec) as Draft);
		const out = derivedOf(spec);
		expect(other).toEqual(out);
		expect(JSON.stringify(other.commands)).toBe(JSON.stringify(out.commands));
	});

	test("a name already taken is reported, and no other is made up (#466)", () => {
		const takers: ((spec: Draft) => void)[] = [
			(spec) => {
				spec.blueprints = { PostCommands: { fields: { a: "text" } } };
			},
			(spec) => {
				spec.services = { PostCommands: { import: "./s.ts#s" } };
			},
			(spec) => {
				spec.commands = { PostCommands: { useCases: { x: "CreatePost" } } };
			},
		];
		for (const take of takers) {
			const spec = bare(take);
			const { spec: out, notes } = derive(spec);
			expect((out as Draft).commands).toEqual(spec.commands);
			expect(out.outputs?.Api?.commands).toBeUndefined();
			expect(
				notes.map(({ code, path }) => `${code}@${path.join(".")}`),
			).toContain("derived_name_taken@useCases.ReadPost");
		}
	});

	test("a use case in code goes by the repositories it declares (#466)", () => {
		const code = { import: "../handlers/x#X" };
		const commands = commandsOf((spec) => {
			spec.useCases.ReadPost.implementation = code;
			spec.useCases.Merge = {
				...limited,
				implementation: code,
			};
			spec.useCases.Ping = {
				input: { fields: {} },
				response: { fields: {} },
				implementation: code,
			};
		});
		expect(commands).toEqual({
			AppCommands: { useCases: { merge: "Merge", ping: "Ping" } },
			PostCommands: {
				useCases: { createPost: "CreatePost", readPost: "ReadPost" },
			},
		});
	});

	test("a contract and a use case only others call are not served (#466)", () => {
		const change = (route?: Draft) => (spec: Draft) => {
			spec.useCases.Contract = {
				input: { fields: {} },
				response: { fields: {} },
			};
			spec.useCases.CreatePost.route = route;
			spec.useCases.ReadPost.dependencies.create = "CreatePost";
		};
		expect(commandsOf(change()).PostCommands.useCases).toEqual({
			readPost: "ReadPost",
		});
		expect(
			commandsOf(change({ method: "post" })).PostCommands.useCases,
		).toEqual({ createPost: "CreatePost", readPost: "ReadPost" });
	});

	test("an open output serves derived commands only, and the notes say what it leaves out (#466)", () => {
		const spec = bare((spec) => {
			spec.useCases.AddAuthor = { ...limited, access: { public: true } };
			spec.useCases.Purge = { generic: "delete", repository: "Posts" };
			spec.useCases.Audit = { generic: "list", repository: "Posts" };
			spec.useCases.ReadPost.dependencies.create = "CreatePost";
			spec.commands = {
				Maintenance: { useCases: { purge: "Purge" } },
				Admin: { useCases: { audit: "Audit" } },
			};
			spec.outputs.Internal = { commands: ["Admin"], pipe: [] };
		});
		const { spec: out, notes } = derive(spec);
		expect(out.outputs?.Api?.commands).toEqual([
			"AuthorCommands",
			"PostCommands",
		]);
		expect(out.outputs?.Internal?.commands).toEqual(["Admin"]);
		expect(notes.map(({ code, path }) => `${code}@${path.join(".")}`)).toEqual([
			"command_not_served@commands.Maintenance",
			"internal_use_case@useCases.CreatePost",
			"served_without_access@useCases.ReadPost",
		]);
	});

	describe("use_case_not_served: what would be derived, when every output lists its commands (#466)", () => {
		const unserved = (spec: Draft, extended?: Record<string, ResolvedSpec>) =>
			derive(spec, extended)
				.notes.filter(({ code }) => code === "use_case_not_served")
				.map(({ path }) => path.join("."));
		const route = { method: "post", path: "/posts" };
		/** A command written for one use case, and the output that lists only it: no use case has a route, as the guide teaches. */
		const sales = (change: (spec: Draft) => void = () => {}) =>
			bare((spec) => {
				spec.useCases.AddAuthor = limited;
				spec.commands = {
					Sales: { transaction: true, useCases: { add: "AddAuthor" } },
				};
				spec.outputs.Api.commands = ["Sales"];
				change(spec);
			});

		test("is told at the use case, and nothing is derived for it (#466)", () => {
			const { spec, notes } = derive(sales());
			expect(unserved(sales())).toEqual([
				"useCases.CreatePost",
				"useCases.ReadPost",
			]);
			expect(notes[0]?.message).toContain(
				"an output that lists commands serves only those",
			);
			expect(Object.keys(spec.commands ?? {})).toEqual(["Sales"]);
			expect(validateSpec(sales() as Spec, {}, options)).toEqual([]);
		});

		test("tells the events, posts and tickets that a command written for the sale leaves out (#466)", () => {
			const spec: Draft = {
				version: 1,
				provider: { import: "../provider.ts#provider" },
				entities: {
					Event: { fields: { name: "text", capacity: "integer" } },
					Post: { fields: { title: "text" } },
					Ticket: { fields: { eventId: "id" } },
				},
				repositories: {
					Events: { entity: "Event" },
					Posts: { entity: "Post" },
					Tickets: { entity: "Ticket" },
				},
				exceptions: { SoldOut: { layer: "use-case", status: 409 } },
				useCases: {
					CreateEvent: { generic: "create", repository: "Events" },
					ListEvents: { generic: "list", repository: "Events" },
					CreatePost: { generic: "create", repository: "Posts" },
					BuyTicket: {
						input: { fields: { eventId: "id" } },
						response: { fields: { ticket: "Ticket" } },
						dependencies: { events: "Events", tickets: "Tickets" },
						errors: ["SoldOut"],
						implementation: {
							steps: [
								{
									find: "events.findById",
									args: ["$input.eventId"],
									as: "event",
								},
								{ ensure: "exists", value: "$event", error: "SoldOut" },
								{ find: "tickets.count", as: "sold" },
								{
									ensure: "lessThan",
									value: "$sold",
									other: "$event.capacity",
									error: "SoldOut",
								},
								{
									create: "tickets",
									value: { eventId: "$input.eventId" },
									as: "ticket",
								},
								{ return: { ticket: "$ticket" } },
							],
						},
					},
				},
				commands: {
					Sales: { transaction: true, useCases: { buy: "BuyTicket" } },
				},
				outputs: { Api: { commands: ["Sales"], pipe: [{ sink: "openapi" }] } },
			};
			expect(validateSpec(spec as Spec, {}, options)).toEqual([]);
			const left = [
				"useCases.CreateEvent",
				"useCases.ListEvents",
				"useCases.CreatePost",
			];
			expect(unserved(spec)).toEqual(left);
			// With the name the derived command would have, too.
			spec.commands = { EventCommands: spec.commands.Sales };
			spec.outputs.Api.commands = ["EventCommands"];
			expect(unserved(spec)).toEqual(left);
		});

		test("one that others call is told only when its route says it is served (#466)", () => {
			const called = (change: (spec: Draft) => void = () => {}) =>
				unserved(
					sales((spec) => {
						spec.useCases.ReadPost.dependencies.create = "CreatePost";
						change(spec);
					}),
				);
			expect(called()).toEqual(["useCases.ReadPost"]);
			expect(
				called((spec) => {
					spec.useCases.CreatePost.route = route;
				}),
			).toEqual(["useCases.CreatePost", "useCases.ReadPost"]);
		});

		test("is not told in a command, of a contract, with no output or where one derives (#466)", () => {
			const quiet: ((spec: Draft) => void)[] = [
				(spec) => {
					spec.commands.Writing = {
						useCases: { create: "CreatePost", read: "ReadPost" },
					};
				},
				(spec) => {
					const { dependencies, implementation, ...contract } =
						spec.useCases.ReadPost;
					spec.useCases.ReadPost = { ...contract, route };
					delete spec.useCases.CreatePost;
				},
				(spec) => {
					delete spec.outputs;
				},
				(spec) => {
					spec.outputs.Public = { pipe: [] };
				},
			];
			for (const change of quiet) expect(unserved(sales(change))).toEqual([]);
		});

		test("is not told of any recorded run or example (#466)", () => {
			for (const [path, spec] of [...runs, ...examples]) {
				expect([path, unserved(spec)]).toEqual([path, []]);
			}
		});
	});

	test("two open outputs serve the same commands, which the notes say (#466)", () => {
		const { spec, notes } = derive(
			bare((spec) => {
				spec.outputs.Public = { pipe: [] };
			}),
		);
		expect(spec.outputs?.Api?.commands).toEqual(["PostCommands"]);
		expect(spec.outputs?.Public?.commands).toEqual(["PostCommands"]);
		expect(
			notes
				.filter(({ code }) => code === "derived_commands_shared")
				.map(({ path }) => path),
		).toEqual([
			["outputs", "Api"],
			["outputs", "Public"],
		]);
	});
});

describe("derived transactions", () => {
	const spec = (change: (spec: Draft) => void = () => {}) =>
		bare((spec) => {
			spec.useCases.AddAuthor = limited;
			change(spec);
		});

	test("a derived command gets transaction: true where the warning fires (#466)", () => {
		const out = derivedOf(spec());
		expect(out.commands.AuthorCommands.transaction).toBe(true);
		expect(out.commands.PostCommands.transaction).toBeUndefined();
		expect(specWarnings(out as unknown as Spec)).toEqual([]);
	});

	const through = (spec: Draft) => {
		spec.useCases.Outer = {
			input: limited.input,
			response: limited.response,
			dependencies: { add: "AddAuthor" },
			errors: ["PostFull"],
			implementation: {
				steps: [
					{ call: "add", input: { name: "$input.name" }, as: "added" },
					{ return: { author: "$added.author" } },
				],
			},
		};
	};

	test("a check and a write reached through a call get it too (#466)", () => {
		const out = derivedOf(spec(through));
		expect(out.commands.AuthorCommands).toEqual({
			useCases: { outer: "Outer" },
			transaction: true,
		});
		const unknown = spec((spec) => {
			through(spec);
			spec.provider = { import: "./db.ts#provider" };
		});
		expect(
			specWarnings(unknown as unknown as Spec).map(
				({ code, path }) => `${code}@${path.join(".")}`,
			),
		).toEqual(["read_then_write_without_transaction@useCases.Outer"]);
	});

	test("a declared command keeps the warning (#466)", () => {
		const out = derivedOf(
			spec((spec) => {
				spec.commands = { Joining: { useCases: { join: "AddAuthor" } } };
			}),
		);
		expect(out.commands.Joining).toEqual({ useCases: { join: "AddAuthor" } });
		expect(specWarnings(out as unknown as Spec)).toHaveLength(1);
	});

	test("where the provider is not known to isolate, the warning stays (#466)", () => {
		const entry = { name: "db", module: "db", export: "db" };
		const derivedWith = (
			change: (spec: Draft) => void,
			provider: ProviderCatalogEntry = entry,
		) => {
			const out = deriveSpec(
				spec(change) as Spec,
				{},
				{ providers: [provider] },
			).spec;
			const transaction = out.commands?.AuthorCommands?.transaction === true;
			expect(specWarnings(out)).toHaveLength(transaction ? 0 : 1);
			return transaction;
		};
		const use = (provider: unknown) => (spec: Draft) => {
			spec.provider = provider;
		};
		expect(derivedWith(use({ use: "db" }))).toBe(false);
		expect(derivedWith(use({ import: "./db.ts#db" }))).toBe(false);
		expect(derivedWith(use(undefined))).toBe(false);
		const isolated = { ...entry, isolatesTransactions: true };
		expect(derivedWith(use({ use: "db" }), isolated)).toBe(true);
		expect(
			derivedWith((spec) => {
				spec.providers = { main: { use: "db" } };
				spec.provider = "main";
				spec.repositories.Authors.provider = "main";
			}, isolated),
		).toBe(true);
	});

	/** Where each repository gets its provider, and whether the command gets a transaction. */
	const setups: [string, boolean, (spec: Draft) => void][] = [
		["the default", true, () => {}],
		[
			"one in place",
			false,
			(spec) => {
				spec.repositories.Authors.provider = "inMemory";
			},
		],
		[
			"one in place each",
			false,
			(spec) => {
				spec.repositories.Authors.provider = { use: "inMemory" };
				spec.repositories.Posts.provider = { use: "inMemory" };
			},
		],
		[
			"one key",
			true,
			(spec) => {
				spec.providers = { main: "inMemory" };
				spec.repositories.Authors.provider = "main";
				spec.repositories.Posts.provider = "main";
			},
		],
		[
			"two keys",
			false,
			(spec) => {
				spec.providers = { main: "inMemory", other: "inMemory" };
				spec.provider = "main";
				spec.repositories.Authors.provider = "other";
			},
		],
		[
			"an import",
			false,
			(spec) => {
				spec.provider = { import: "../provider#provider" };
			},
		],
	];
	for (const [name, transaction, change] of setups) {
		test(`the code of a stripped spec loads and runs, with ${name} (#466)`, async () => {
			const out = derivedOf(
				spec((spec) => {
					// Apart, so that a provider of its own breaks only a transaction.
					spec.entities.Post.fields.author = "text";
					change(spec);
				}),
			);
			expect(out.commands.AuthorCommands.transaction === true).toBe(
				transaction,
			);
			const files = generate(withoutStatus(out) as Spec);
			const dir = await makeProject(files, {
				"src/provider.ts":
					'import { inMemoryProvider } from "@afora/core";\nexport const provider = inMemoryProvider();\n',
			});
			try {
				const { App } = await import(join(dir, "src/domain/index.ts"));
				const result = await App.commands.AuthorCommands.execute("addAuthor", {
					name: "Ada",
				});
				expect(result.value.author.name).toBe("Ada");
			} finally {
				await removeProject(dir);
			}
		});
	}
});

describe("a spec that extends another", () => {
	test("uses what it inherits and changes none of it (#466)", () => {
		const base = {
			version: 1,
			name: "base",
			entities: { Author: { fields: { name: "text" } } },
			repositories: { Authors: { entity: "Author", actions: ["findById"] } },
			exceptions: { Gone: { layer: "use-case", status: 410 } },
		} as unknown as Spec;
		const extended = { "./base": { spec: base } };
		const before = JSON.stringify(base);
		const spec = bare((spec) => {
			spec.extends = ["./base"];
			delete spec.entities.Author;
			delete spec.repositories.Authors;
		});
		const { derived } = derive(spec, extended);
		expect(listed(spec, extended)).toMatchObject({
			"repositories.Posts.relations": ["Authors"],
			"outputs.Api.statuses.Gone": 410,
		});
		expect(derived[0]?.from).toContainEqual(["extends", 0]);
		expect(derived.some(({ path }) => path.includes("Authors"))).toBe(false);
		expect(JSON.stringify(base)).toBe(before);
	});
});

describe("a spec made to be slow to read", () => {
	/** `depth` layers of two, each given both of the next: 2^depth paths. */
	const layers = (depth: number, made: (next: string[]) => Draft): Draft =>
		Object.fromEntries(
			Array.from({ length: depth + 1 }, (_, i) =>
				["A", "B"].map((side) => [
					`L${i}${side}`,
					made(i < depth ? [`L${i + 1}A`, `L${i + 1}B`] : []),
				]),
			).flat(),
		);
	const code = { import: "../x.ts#X" };
	const ids = { fields: { id: "id" } };
	const called = (next: string[]): Draft =>
		Object.fromEntries(next.map((name, i) => [`d${i}`, name]));
	/** Counts the reads of `key` in each declaration, and stops a walk that repeats them. */
	const counted = (decls: Draft, key: string, limit: number) => {
		const count = { reads: 0 };
		for (const decl of Object.values<Draft>(decls)) {
			const value = decl[key];
			Object.defineProperty(decl, key, {
				enumerable: true,
				get() {
					if (++count.reads > limit) throw new Error("too many reads");
					return value;
				},
			});
		}
		return count;
	};

	test("the entity of each use case in code is found once, however many paths lead to it (#466)", () => {
		const useCases = layers(40, (next) => ({
			input: ids,
			response: ids,
			dependencies: next.length > 0 ? called(next) : { posts: "Posts" },
			implementation: code,
		}));
		for (const useCase of Object.values(useCases)) {
			useCase.route = { method: "post", path: "/x" };
		}
		const count = counted(useCases, "dependencies", 5_000);
		const { spec } = derive(
			bare((spec) => {
				spec.useCases = useCases;
			}),
		);
		expect(count.reads).toBeLessThan(5_000);
		expect(Object.keys(spec.commands ?? {})).toEqual(["PostCommands"]);
		expect(
			Object.keys(spec.commands?.PostCommands?.useCases ?? {}),
		).toHaveLength(82);
	});

	test("the calls of the steps are followed once each, and a loop ends (#466)", () => {
		const useCases = layers(40, (next) => ({
			input: ids,
			response: ids,
			dependencies: next.length > 0 ? called(next) : { posts: "Posts" },
			implementation: {
				steps:
					next.length > 0
						? next.map((_, i) => ({ call: `d${i}`, input: {} }))
						: [{ delete: "posts", id: "$input.id" }],
			},
		}));
		const count = counted(useCases, "implementation", 20_000);
		specWarnings({
			version: 1,
			useCases,
			commands: {
				All: {
					useCases: Object.fromEntries(
						Object.keys(useCases).map((name) => [name.toLowerCase(), name]),
					),
				},
			},
		});
		expect(count.reads).toBeLessThan(20_000);
		const loop = {
			input: ids,
			response: ids,
			dependencies: { me: "Loop" },
			implementation: { steps: [{ call: "me", input: {} }] },
		};
		expect(
			specWarnings({
				version: 1,
				useCases: { Loop: loop },
				commands: { C: { useCases: { loop: "Loop" } } },
			}),
		).toEqual([]);
	});

	test("use cases that call each other get the entity they share, in any order (#466)", () => {
		const useCase = (dependencies: Draft) => ({
			input: ids,
			response: ids,
			route: { method: "post", path: "/x" },
			dependencies,
			implementation: code,
		});
		const loop: [string, Draft][] = [
			["One", useCase({ a: "Two" })],
			["Two", useCase({ a: "Three" })],
			["Three", useCase({ a: "One", b: "Ends" })],
			["Ends", useCase({ posts: "Posts" })],
			["Alone", useCase({ a: "Alone" })],
		];
		for (const order of [loop, loop.toReversed()]) {
			const { spec } = derive(
				bare((spec) => {
					spec.useCases = Object.fromEntries(order);
				}),
			);
			expect(spec.commands).toEqual({
				AppCommands: { useCases: { alone: "Alone" } },
				PostCommands: {
					useCases: { ends: "Ends", one: "One", three: "Three", two: "Two" },
				},
			});
		}
	});

	test("the children a delete reaches are read once for each tenant known (#466)", () => {
		const repositories = layers(40, (next) => ({
			actions: ["findById", "delete", "findManyByUp", "findManyByOther"],
			scope: { key: "tenant", context: "tenantId" },
			...(next.length > 0
				? {
						parents: {
							up: { repository: next[0], onDelete: "cascade" },
							other: { repository: next[1], onDelete: "cascade" },
						},
					}
				: {}),
		}));
		const entities: Draft = {};
		for (const [name, repository] of Object.entries(repositories)) {
			repository.entity = `${name}Node`;
			entities[repository.entity] = {
				fields: { up: "id", other: "id", tenant: "string" },
			};
		}
		const count = counted(repositories, "parents", 200_000);
		const issues = validateSpec({
			version: 1,
			provider: "inMemory",
			entities,
			repositories,
			useCases: { Remove: { generic: "delete", repository: "L40A" } },
		} as unknown as Spec);
		expect(count.reads).toBeLessThan(200_000);
		expect(issues).toEqual([]);
	});
});

describe("served_without_access", () => {
	const open = (access: boolean) =>
		bare((spec) => {
			spec.useCases = {
				Purge: {
					generic: "delete",
					repository: "Posts",
					route: { method: "post", path: "/purge/{id}" },
				},
				Clean: {
					input: { fields: { id: "id" } },
					response: { fields: { id: "id" } },
					...(access ? { access: { scopes: ["admin"] } } : {}),
					route: { method: "post", path: "/clean" },
					dependencies: { purge: "Purge" },
					implementation: { import: "../c.ts#C" },
				},
			};
		});
	const noted = (spec: Draft, extended?: Record<string, ResolvedSpec>) =>
		derive(spec, extended).notes.map(
			({ code, path }) => `${code}@${path.join(".")}`,
		);

	test("an output that requires an access with a pipe that is code is told it is decided there (#270)", () => {
		const spec = open(true);
		spec.outputs.Api.access = { required: true };
		spec.outputs.Api.pipe = [{ import: "../s#keep" }];
		expect(noted(spec)).toEqual(["access_decided_in_code@outputs.Api"]);
	});

	test("the note of a pipe that is code leaves out what a select before it removed (#270)", () => {
		const spec = open(true);
		spec.outputs.Api.access = { required: true };
		spec.outputs.Api.pipe = [
			{ transform: "select", options: { exclude: ["PurgeCommands.purge"] } },
			{ import: "../s#keep" },
		];
		const all = derive(spec).notes.filter(
			({ code }) => code === "access_decided_in_code",
		);
		const text = all.map(({ message }) => message).join(" ");
		expect(text).not.toContain("Purge");
	});

	test("an output that requires an access refuses a derived use case at the use case (#270)", () => {
		const spec = open(true);
		spec.outputs.Api.access = { required: true };
		const found = validateSpec(spec as never).filter(
			({ code }) => code === "access_required",
		);
		expect(found.map(({ path }) => path.join("."))).toEqual(["useCases.Purge"]);
	});

	test("is not told by an output that requires an access: it is an error there (#270)", () => {
		const spec = open(true);
		spec.outputs.Api.access = { required: true };
		expect(noted(spec)).toEqual([]);
	});

	test("is told of a use case with a route when another says its access (#466)", () => {
		expect(noted(open(true))).toEqual(["served_without_access@useCases.Purge"]);
	});

	test("is told of each when a sink has auth, though no use case says its access (#466)", () => {
		const spec = open(false);
		spec.outputs.Api.pipe = [
			{ sink: "hono", options: { auth: { jwt: { secret: { env: "S" } } } } },
		];
		expect(noted(spec)).toEqual([
			"served_without_access@useCases.Clean",
			"served_without_access@useCases.Purge",
		]);
	});

	test("is told once, on the output, when nothing speaks of access nor auth (#466)", () => {
		const { notes } = derive(open(false));
		expect(noted(open(false))).toEqual(["served_without_access@outputs.Api"]);
		expect(notes[0]?.message).toContain("PostCommands.clean");
		expect(notes[0]?.message).toContain("PostCommands.purge");
	});

	test("is silenced by a public access, use case by use case (#466)", () => {
		const spec = open(false);
		spec.useCases.Purge.access = { public: true };
		expect(noted(spec)).toEqual(["served_without_access@useCases.Clean"]);
		spec.useCases.Clean.access = { public: true };
		expect(noted(spec)).toEqual([]);
	});

	test("is told of the derived commands of an extended spec that an output lists (#466)", () => {
		const lib = open(true);
		lib.name = "lib";
		lib.outputs = { LibApi: { pipe: [] } };
		const app = {
			version: 1,
			name: "app",
			extends: ["./lib"],
			outputs: { Api: { commands: ["PostCommands"], pipe: [] } },
		} as unknown as Spec;
		const extended = { "./lib": { spec: lib as Spec } };
		const { notes, extended: complete } = checkSpec(app, extended, options);
		expect(notes.map(({ code, path }) => `${code}@${path.join(".")}`)).toEqual([
			"served_without_access@outputs.Api.commands.0",
		]);
		expect(notes[0]?.message).toContain('"PostCommands.purge"');
		// The same from the specs a loader gives, which are complete.
		expect(checkSpec(app, complete, options).notes).toEqual([...notes]);
		// A command the extended spec declares is its author's, as in 27.1.
		lib.commands = { Posts: { useCases: { purge: "Purge" } } };
		lib.outputs.LibApi.commands = ["Posts"];
		const declared = {
			...app,
			outputs: { Api: { commands: ["Posts"], pipe: [] } },
		} as unknown as Spec;
		expect(checkSpec(declared, extended, options).notes).toEqual([]);
	});

	test("counts the access of a spec it extends (#466)", () => {
		const spec = open(false);
		spec.extends = ["./base"];
		const base = {
			version: 1,
			name: "base",
			useCases: {
				Ping: {
					input: { fields: {} },
					response: { fields: {} },
					access: {},
					implementation: { import: "./p.ts#P" },
				},
			},
		} as unknown as Spec;
		expect(noted(spec, { "./base": { spec: base } })).toEqual([
			"served_without_access@useCases.Clean",
			"served_without_access@useCases.Purge",
		]);
	});
});

const all = [
	...examples,
	...runs,
	["blog fixture", blogSpec as Draft],
	["quickstart fixture", quickstartSpec as Draft],
	["ticket fixture", ticketSalesSpec as Draft],
] as [string, Draft][];

describe("a spec valid in 27.1", () => {
	test("derives nothing and stays the same object (#466)", () => {
		expect(runs.length).toBeGreaterThan(100);
		for (const [path, spec] of all) {
			const result = derive(spec);
			expect([path, result.derived]).toEqual([path, []]);
			expect(result.spec).toBe(spec as Spec);
		}
	});

	test("generates identical code, for the runs and the examples (#466)", () => {
		let generated = 0;
		for (const [path, spec] of [...examples, ...runs]) {
			if (validateSpec(spec as Spec, {}, options).length > 0) {
				expect(path).not.toContain("/runs/");
				continue;
			}
			generated++;
			expect(generate(derive(spec).spec, {}, options)).toEqual(
				generate(spec as Spec, {}, options),
			);
		}
		expect(generated).toBeGreaterThanOrEqual(runs.length);
	}, 120_000);
});

/** What the runtime gives a core exception when no output names it. */
const coreStatusOf = (name: string): number => {
	const Core = (core as Draft)[name];
	return statusOf(new Core({ source: "test", details: {} }));
};

const sameSet = (a: unknown, b: unknown) =>
	Array.isArray(a) &&
	Array.isArray(b) &&
	JSON.stringify([...a].sort()) === JSON.stringify([...b].sort());

/** `spec` with every derivable field out: what an agent would write. */
const strip = (spec: Draft): Draft => {
	const out = structuredClone(spec);
	for (const repository of Object.values<Draft>(out.repositories ?? {})) {
		delete repository.actions;
		delete repository.relations;
	}
	for (const output of Object.values<Draft>(out.outputs ?? {})) {
		for (const [name, status] of Object.entries(output.statuses ?? {})) {
			if (out.exceptions?.[name]) out.exceptions[name].status = status;
		}
		delete output.statuses;
	}
	return out;
};

/**
 * `spec` without what `deriveSpec` gives back exactly. It keeps:
 * - the `actions` of a repository that declares one nothing in the spec uses,
 *   or that code is given;
 * - the commands, whose names the author chose, and the `commands` of an
 *   output, which serves a declared command only when it lists it;
 * - the statuses of core exceptions, which the runtime gives anyway and
 *   `deriveSpec` does not write.
 * The order of `actions` and `relations` is not kept: a set of them means the
 * same in any order, so `canonical` sorts both sides.
 */
const minimize = (spec: Draft): Draft => {
	const out = strip(spec);
	const given = derivedOf(out);
	for (const [name, repository] of Object.entries<Draft>(
		spec.repositories ?? {},
	)) {
		if (!sameSet(repository.actions, given.repositories[name].actions)) {
			out.repositories[name].actions = repository.actions;
		}
	}
	for (const [name, output] of Object.entries<Draft>(spec.outputs ?? {})) {
		const core = Object.entries(output.statuses ?? {}).filter(
			([exception]) => spec.exceptions?.[exception] === undefined,
		);
		if (core.length > 0) {
			out.outputs[name].statuses = Object.fromEntries(core);
		}
	}
	return out;
};

const canonical = (spec: Draft): Draft => {
	const out = normalizeSpec(spec as Spec) as Draft;
	for (const repository of Object.values<Draft>(out.repositories ?? {})) {
		repository.actions.sort();
		repository.relations?.sort();
	}
	return out;
};

/** What the recorded calls of a run leave in `afora.json`, for one that kept no copy of it. */
function writtenBy(run: string): Draft | undefined {
	const calls: Draft[] = readSpec(`${run}/tool-calls.json`) as Draft[];
	let spec: Draft | undefined;
	for (const { tool, arguments: args } of calls) {
		if (tool === "afora_spec_write") spec = structuredClone(args.spec);
		if (!spec || !/^afora_spec_(?:upsert|remove)$/.test(tool)) continue;
		const collection = Object.entries(KIND_OF).find(
			([, kind]) => kind === args.kind,
		)?.[0] as string;
		spec[collection] = { ...spec[collection], [args.name]: args.declaration };
		if (tool === "afora_spec_remove") delete spec[collection][args.name];
	}
	return spec;
}

describe("the recorded runs", () => {
	test("the run left out is refused, and only for its query (#459)", () => {
		const spec = JSON.parse(
			readFileSync(
				join(root, `examples/agent-built/runs/${REFUSED}/afora.json`),
				"utf8",
			),
		);
		const codes = validateSpec(spec, {}, options).map((i) => i.code);
		expect(codes.length).toBeGreaterThan(0);
		expect(new Set(codes)).toEqual(new Set(["unknown_query_option"]));
	});

	test("derive(minimize(spec)) equals normalize(spec) for every run (#466)", () => {
		const folder = "examples/agent-built/runs";
		const kept = new Map(runs);
		const unwritten: string[] = [];
		let smaller = 0;
		for (const run of readdirSync(join(root, folder)).sort()) {
			if (run === REFUSED) continue;
			const path = `${folder}/${run}`;
			const spec = kept.get(`${path}/afora.json`) ?? writtenBy(path);
			if (spec === undefined) {
				unwritten.push(run);
				continue;
			}
			expect([run, validateSpec(spec as Spec, {}, options)]).toEqual([run, []]);
			const minimal = minimize(spec);
			expect([run, canonical(derivedOf(minimal))]).toEqual([
				run,
				canonical(spec),
			]);
			if (JSON.stringify(minimal).length < JSON.stringify(spec).length) {
				smaller++;
			}
		}
		// Two runs stopped before they wrote a spec: there is nothing to check.
		expect(unwritten).toEqual([
			"2026-12-15T03-30-32-claude-sonnet-5-5-b3-memory-5",
			"2026-12-15T03-31-23-claude-sonnet-5-5-b2-memory-4",
		]);
		// The others list actions nothing in their spec uses, which are theirs to keep.
		expect(smaller).toBeGreaterThan(runs.length / 2);
	});

	test("every derived value is in the spec and comes from a part of it, for every run (#466)", () => {
		for (const [path, spec] of runs) {
			const { spec: complete, derived } = derive(strip(spec));
			expect([path, derived.length > 0]).toEqual([path, true]);
			for (const { path: at, value, from } of derived) {
				expect([path, at, valueAt(complete as Draft, at)]).toEqual([
					path,
					at,
					value,
				]);
				expect([path, at, from.length > 0]).toEqual([path, at, true]);
				for (const origin of from) {
					const there = valueAt(complete as Draft, origin) !== undefined;
					expect([path, at, origin, there]).toEqual([path, at, origin, true]);
				}
			}
		}
	});

	test("the actions derived are never more than a valid spec declares (#466)", () => {
		for (const [path, spec] of runs) {
			const given = derivedOf(strip(spec));
			for (const [name, { actions, relations }] of Object.entries<Draft>(
				spec.repositories,
			)) {
				const derived = given.repositories[name];
				expect([path, name, derived.relations]).toEqual([
					path,
					name,
					relations,
				]);
				for (const action of derived.actions ?? []) {
					expect([path, name, actions]).toEqual([
						path,
						name,
						expect.arrayContaining([action]),
					]);
				}
			}
		}
	});

	test("what they give core exceptions is what the runtime gives them (#466)", () => {
		for (const [path, spec] of runs) {
			for (const output of Object.values<Draft>(spec.outputs)) {
				for (const [name, status] of Object.entries(output.statuses ?? {})) {
					if (spec.exceptions[name]) continue;
					expect([path, name, status]).toEqual([
						path,
						name,
						coreStatusOf(name),
					]);
				}
			}
		}
	});

	test("with no command written, the derived spec is valid, serves every use case and has no warning (#466)", () => {
		for (const [path, spec] of runs) {
			const open = strip(spec);
			delete open.commands;
			for (const output of Object.values<Draft>(open.outputs)) {
				delete output.commands;
				// Their options name operations of the commands left out.
				output.pipe = [];
			}
			const out = derivedOf(open);
			const hidden = Object.values<Draft>(out.repositories).some(
				({ actions }) => actions === undefined,
			);
			const issues = validateSpec(withoutStatus(out) as Spec, {}, options);
			expect([path, issues.filter((i) => i.path.at(-1) !== "actions")]).toEqual(
				[path, []],
			);
			expect([path, issues.length > 0]).toEqual([path, hidden]);
			expect(
				Object.values<Draft>(out.commands)
					.flatMap(({ useCases }) => Object.values(useCases))
					.sort(),
			).toEqual(Object.keys(spec.useCases).sort() as never[]);
			expect(specWarnings(out as unknown as Spec)).toEqual([]);
		}
	});
});

describe("deriveSpec on any input", () => {
	const inputs: [string, Draft][] = [
		...runs.map(([path, spec]): [string, Draft] => [path, strip(spec)]),
		[
			"bare",
			bare((spec) => {
				spec.useCases.AddAuthor = limited;
			}),
		],
	];

	test("is idempotent and changes nothing of its input (#466)", () => {
		for (const [, spec] of inputs) {
			const before = JSON.stringify(spec);
			const once = derive(spec);
			expect(JSON.stringify(spec)).toBe(before);
			const twice = derive(once.spec as Draft);
			expect(twice.derived).toEqual([]);
			expect(twice.spec).toBe(once.spec);
		}
	});

	test("never throws for an invalid one (#466)", () => {
		const junk = [null, 1, "x", "$", true, [], [null], {}, { a: null }];
		for (const value of junk) {
			expect(() => deriveSpec(value as never)).not.toThrow();
			expect(() => deriveSpec(bare() as Spec, value as never)).not.toThrow();
		}
		const visit = (value: unknown, path: (string | number)[]): void => {
			for (const other of junk) {
				const copy = structuredClone(source);
				const parent = valueAt(copy, path.slice(0, -1)) as Draft;
				if (path.length > 0) parent[path.at(-1) as string] = other;
				expect(() => derive(copy)).not.toThrow();
			}
			if (typeof value !== "object" || value === null) return;
			for (const [key, inner] of Object.entries(value)) {
				visit(inner, [...path, key]);
			}
		};
		const source = bare((spec) => {
			spec.useCases.AddAuthor = limited;
			spec.repositories.Posts.parents = {
				title: { repository: "Authors", onDelete: "cascade" },
			};
		});
		visit(source, []);
		const proto = JSON.parse(
			'{"version":1,"repositories":{"__proto__":{"entity":"X"}},"exceptions":{"__proto__":{"status":404}},"outputs":{"__proto__":{"pipe":[]}}}',
		);
		expect(derive(proto).derived).toEqual([]);
		expect(({} as Draft).entity).toBeUndefined();
	});
});
