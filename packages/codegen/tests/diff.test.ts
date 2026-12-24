import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	applicationOf,
	blueprintOf,
	commandOf,
	entityOf,
	outputOf,
	repositoryOf,
} from "@afora/core";
import { apiDiffFails, apiDiffText, diffApi } from "../src/diff";

type Data = Record<string, unknown>;

/** A spec with one repository, one operation per use case, served by one output. */
function spec(useCases: Data, extra: Data = {}): Data {
	return {
		version: 1,
		name: "shop",
		entities: {
			Post: {
				fields: {
					title: "string",
					ownerId: "string",
					secret: "string",
				},
				sensitive: ["secret"],
			},
		},
		repositories: {
			Posts: { entity: "Post", scope: { key: "ownerId", context: "teamId" } },
		},
		useCases,
		commands: {
			PostCommands: {
				useCases: Object.fromEntries(
					Object.keys(useCases).map((name) => [name.toLowerCase(), name]),
				),
			},
		},
		outputs: {
			Api: {
				commands: ["PostCommands"],
				pipe: [{ sink: "openapi", options: { title: "shop", version: "1" } }],
			},
		},
		...extra,
	};
}

const get = (more: Data = {}): Data => ({
	generic: "get",
	repository: "Posts",
	access: {
		scopes: ["posts:read", "posts:own"],
		owner: { input: "id" },
		context: { userId: "subject" },
		tenant: { context: "teamId" },
	},
	limits: [{ max: 10, per: "subject", window: { minutes: 1 } }],
	options: { owner: { context: "userId" } },
	...more,
});

const diff = (before: Data, after: Data) =>
	diffApi({ value: before }, { value: after });

const effects = (before: Data, after: Data, name = "PostCommands.get") =>
	diff(before, after)
		.changes.filter((change) => change.name === name)
		.map(({ effect, detail }) => `${effect}: ${detail}`);

describe("diffApi", () => {
	const before = spec({ Get: get() });

	test("finds nothing between two equal specs, in any key order (#273)", () => {
		const reordered = spec({
			Get: Object.fromEntries(Object.entries(get()).reverse()),
		});
		expect(diff(before, reordered).changes).toEqual([]);
		expect(apiDiffText(diff(before, reordered))).toContain("No change");
	});

	test("lists operations added and removed; a rename is both (#273)", () => {
		const after = spec({ Read: get() });
		expect(
			diff(before, after)
				.changes.filter(
					(change) =>
						change.subject === "operation" && change.type !== "changed",
				)
				.map(({ type, name }) => `${type} ${name}`)
				.sort(),
		).toEqual(["added PostCommands.read", "removed PostCommands.get"]);
	});

	test.each([
		["declared to public", { access: { public: true } }, "weaker: access:"],
		["declared to none", { access: undefined }, "weaker: access:"],
		[
			"a lost scope",
			{ access: { ...(get().access as Data), scopes: ["posts:read"] } },
			'weaker: access lost the scope "posts:own"',
		],
		[
			"a lost owner",
			{ access: { ...(get().access as Data), owner: undefined } },
			"weaker: lost the owner requirement",
		],
		[
			"a lost context requirement",
			{ access: { ...(get().access as Data), context: undefined } },
			'weaker: lost the context key "userId"',
		],
		[
			"a lost tenant",
			{ access: { ...(get().access as Data), tenant: undefined } },
			"weaker: access lost its tenant",
		],
		["a lost limit", { limits: undefined }, "weaker: lost the limit"],
		[
			"a looser limit",
			{ limits: [{ max: 20, per: "subject", window: { minutes: 1 } }] },
			"weaker: limit per",
		],
		[
			"a limit that cannot be ranked",
			{ limits: [{ max: 20, per: "subject", window: { hours: 1 } }] },
			"unknown: limit per",
		],
		["a lost owner option", { options: {} }, 'weaker: lost the option "owner"'],
		[
			"an option nothing ranks",
			{ options: { owner: { context: "userId" }, omit: ["title"] } },
			'unknown: option "omit"',
		],
	])("marks %s (#273)", (_, change, expected) => {
		const found = effects(before, spec({ Get: get(change) }));
		expect(found.join("\n")).toContain(expected);
		expect(
			apiDiffFails(diff(before, spec({ Get: get(change) })), "weaker"),
		).toBe(true);
	});

	test("a stronger or a plain change passes the weaker gate (#273)", () => {
		const after = spec({
			Get: get({
				description: "Reads a post.",
				limits: [{ max: 5, per: "subject", window: { minutes: 1 } }],
			}),
		});
		const found = diff(before, after);
		expect(found.changes.map((change) => change.effect).sort()).toEqual([
			"neutral",
			"stronger",
		]);
		expect(apiDiffFails(found, "weaker")).toBe(false);
		expect(apiDiffFails(found, "any")).toBe(true);
	});

	test("an operation added with no access is weaker (#273)", () => {
		const after = spec({
			Get: get(),
			List: { generic: "list", repository: "Posts" },
		});
		expect(effects(before, after, "PostCommands.list")[0]).toStartWith(
			"weaker: added, access undeclared",
		);
	});

	test("marks a lost repository scope, output requirement and sensitive field (#273)", () => {
		const strict = spec(
			{ Get: get() },
			{
				outputs: {
					Api: {
						commands: ["PostCommands"],
						access: { required: true },
						pipe: [
							{ sink: "openapi", options: { title: "shop", version: "1" } },
						],
					},
				},
			},
		);
		const after = spec(
			{ Get: get() },
			{
				repositories: { Posts: { entity: "Post" } },
				entities: {
					Post: {
						fields: { title: "string", ownerId: "string", secret: "string" },
					},
				},
			},
		);
		expect(
			diff(strict, after)
				.changes.filter((change) => change.effect === "weaker")
				.map((change) => change.subject)
				.sort(),
			// The response of get shows what is no longer masked.
		).toEqual(["field", "operation", "output", "repository"]);
	});

	test("a removed or changed check is unknown, other steps are not (#273)", () => {
		const written = (steps: unknown[]): Data => ({
			input: { fields: { id: "string" } },
			response: { fields: { id: "string" } },
			implementation: { steps },
		});
		const find = { find: "posts.findById", args: ["$input.id"] };
		const check = {
			ensure: "$post.ownerId == $context.userId",
			else: "NotYours",
		};
		const old = spec({ Get: written([find, check]) });
		expect(effects(old, spec({ Get: written([find]) }))[0]).toStartWith(
			"unknown:",
		);
		expect(
			effects(
				old,
				spec({
					Get: written([find, check, { build: "Post", values: {}, as: "x" }]),
				}),
			)[0],
		).toStartWith("neutral:");
		expect(
			effects(old, spec({ Get: written([find, { log: "x" }, check]) }))[0],
		).toStartWith("unknown:");
	});

	test("lists a declaration that changed, never passing over it (#273)", () => {
		const after = spec(
			{ Get: get() },
			{ exceptions: { Gone: { layer: "application", message: "gone" } } },
		);
		expect(diff(before, after).changes).toContainEqual({
			effect: "neutral",
			type: "added",
			subject: "declaration",
			name: "exceptions.Gone",
			detail: "added",
		});
	});

	test("compares two describe() outputs and notes the code it cannot see (#273)", () => {
		const description = (access: unknown): Data => ({
			name: "shop",
			useCases: {
				Get: {
					from: "shop",
					name: "Get",
					access,
					implementation: { kind: "opaque" },
				},
			},
			commands: { PostCommands: { operations: { get: { ref: "Get" } } } },
			outputs: { Api: { commands: ["PostCommands"], pipe: [] } },
		});
		const found = diff(
			description({ scopes: ["a"] }),
			description({ public: true }),
		);
		expect(found.changes.map((change) => change.effect)).toEqual(["weaker"]);
		expect(found.notes[0]).toContain("PostCommands.get");
	});

	test("says once what describe() of a standard use case repeats (#273)", () => {
		class Post extends entityOf(
			blueprintOf((ctx) => ({ title: ctx.string })),
			{},
		) {}
		const Posts = repositoryOf({ entity: Post, actions: ["findById"] });
		const described = (access: { public: true } | { scopes: string[] }) => {
			const PostCommands = commandOf({
				name: "PostCommands",
				useCases: (ctx) => ({ get: ctx.get(Posts, { access }) }),
			});
			return applicationOf({
				name: "a",
				entities: { Post },
				repositories: { Posts },
				commands: { PostCommands },
				outputs: {
					Api: outputOf({ name: "Api", commands: [PostCommands] }),
				},
			}).describe() as unknown as Data;
		};
		const found = diff(
			described({ scopes: ["x"] }),
			described({ public: true }),
		);
		expect(found.changes.map((change) => change.detail)).toEqual([
			'access: restricted {"scopes":["x"]} -> public',
		]);
	});

	test("refuses a mix of kinds and what is neither (#273)", () => {
		expect(() => diff(before, { useCases: {}, commands: {} })).toThrow(
			TypeError,
		);
		expect(() => diff({}, {})).toThrow(TypeError);
	});
});

describe("afora-codegen diff", () => {
	const main = new URL("../src/cli.ts", import.meta.url).pathname;
	const run = async (old: Data, next: Data, ...flags: string[]) => {
		const directory = mkdtempSync(join(tmpdir(), "afora-p-diff-"));
		try {
			writeFileSync(join(directory, "old.json"), JSON.stringify(old));
			writeFileSync(join(directory, "new.json"), JSON.stringify(next));
			const child = Bun.spawn(
				[process.execPath, main, "diff", "old.json", "new.json", ...flags],
				{ cwd: directory, stdout: "pipe", stderr: "pipe" },
			);
			const [code, out, err] = await Promise.all([
				child.exited,
				new Response(child.stdout).text(),
				new Response(child.stderr).text(),
			]);
			return { code, out, err };
		} finally {
			rmSync(directory, { recursive: true, force: true });
		}
	};
	const open = spec({
		Get: get({ access: { public: true }, options: {}, limits: undefined }),
	});
	const closed = spec({ Get: get({ options: {} }) });

	test("exits 0, 1 with --fail-on and 2 when it cannot compare (#273)", async () => {
		expect((await run(closed, open)).code).toBe(0);
		const failed = await run(closed, open, "--fail-on", "weaker");
		expect(failed.out).toContain(
			"weaker   ~ operation PostCommands.get: access:",
		);
		expect(failed.code).toBe(1);
		expect((await run(open, closed, "--fail-on", "weaker")).code).toBe(0);
		expect((await run(closed, open, "--fail-on", "nothing")).code).toBe(2);
		expect((await run(closed, { version: 1, useCases: 3 })).code).toBe(2);
		const json = await run(closed, open, "--format", "json");
		expect(JSON.parse(json.out).changes[0].effect).toBe("weaker");
	}, 120_000);
});
