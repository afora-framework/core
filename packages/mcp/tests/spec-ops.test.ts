import { afterEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import {
	AGENT_STEPS,
	deriveSpec,
	type Spec,
	validateSpec,
} from "@afora/codegen";
import { guaranteesOf } from "../src/guarantees";
import { type Connected, connect, makeProject, removeProject } from "./project";

const EXAMPLE = resolve(
	import.meta.dir,
	"../../../examples/agent-built/afora.json",
);
const HONO = {
	stages: [
		{ name: "hono", module: "@afora/hono", export: "hono", kind: "sink" },
	],
} as const;
const opened: { dir: string; client: Connected }[] = [];
async function project(spec?: unknown) {
	const text =
		spec === undefined ? await readFile(EXAMPLE, "utf8") : JSON.stringify(spec);
	const dir = await makeProject({ "afora.json": text });
	const client = await connect({ project: dir, ...HONO });
	opened.push({ dir, client });
	const onDisk = () =>
		JSON.parse(readFileSync(join(dir, "afora.json"), "utf8"));
	return { client, onDisk };
}
afterEach(async () => {
	for (const { dir, client } of opened.splice(0)) {
		await client.close();
		await removeProject(dir);
	}
});

const RENAME = [
	{
		op: "move",
		from: "/entities/Event/fields/capacity",
		path: "/entities/Event/fields/seats",
	},
	{ op: "replace", path: "/entities/Event/change/1", value: "seats" },
	{
		op: "replace",
		path: "/useCases/BuyTicket/implementation/steps/4/args/0/offset",
		value: "$event.seats",
	},
];

describe("afora_spec_upsert with ops", () => {
	test("a JSON Patch changes the spec, and the spec is not echoed (#468)", async () => {
		const { client, onDisk } = await project();
		const { data } = await client.call("afora_spec_upsert", { ops: RENAME });
		expect(data).toMatchObject({
			written: true,
			action: "patched",
			valid: true,
			guarantees: { lost: [], added: [] },
		});
		expect(data.spec).toBeUndefined();
		expect(onDisk().entities.Event.fields.seats).toBe("Capacity");
		expect(JSON.stringify(data).length / 4).toBeLessThan(200);
	});

	test("a merge patch does too, as an object or as its JSON (#468)", async () => {
		const { client, onDisk } = await project();
		const patch = (text: string) => ({
			exceptions: { SoldOut: { message: text } },
		});
		await client.call("afora_spec_upsert", { ops: patch("Full.") });
		expect(onDisk().exceptions.SoldOut.message).toBe("Full.");
		await client.call("afora_spec_upsert", {
			ops: JSON.stringify(patch("No seats.")),
		});
		expect(onDisk().exceptions.SoldOut).toEqual({
			layer: "use-case",
			message: "No seats.",
		});
	});

	test("the whole spec is validated: an invalid one is not written (#468)", async () => {
		const { client, onDisk } = await project();
		const before = onDisk();
		const { data } = await client.call("afora_spec_upsert", {
			ops: [{ op: "remove", path: "/entities/Event" }],
			generate: true,
		});
		expect(data.written).toBe(false);
		expect(data.issues.length).toBeGreaterThan(0);
		expect(onDisk()).toEqual(before);
	});

	test("a path to a prototype, or what is no patch, is an error and writes nothing (#468)", async () => {
		const { client, onDisk } = await project();
		const before = onDisk();
		for (const args of [
			{ ops: [{ op: "add", path: "/__proto__/x", value: 1 }] },
			{ ops: [{ op: "copy", from: "/constructor", path: "/name" }] },
			{ ops: JSON.parse('{ "entities": { "__proto__": { "x": 1 } } }') },
			{ ops: "text" },
			{ ops: 1 },
			{ ops: [], kind: "entity" },
			{ ops: [], draft: "x" },
			{ ops: [], accept: "all" },
			{ accept: [], kind: "entity", name: "X", declaration: {} },
		]) {
			const { isError } = await client.call("afora_spec_upsert", args);
			expect({ args, isError }).toEqual({ args, isError: true });
		}
		expect(onDisk()).toEqual(before);
	});
});

/**
 * The example with the context of `BoxOffice` declared: an edit that takes an
 * `owner` away leaves the key its `access.context` fills declared.
 */
const declared = async () => {
	const spec = JSON.parse(await readFile(EXAMPLE, "utf8"));
	spec.commands.BoxOffice.context = { fields: { organizerId: "id" } };
	return spec;
};

describe("guarantees", () => {
	const DROPS: [what: string, ops: unknown[], lost: string[]][] = [
		[
			"the owner",
			[{ op: "remove", path: "/useCases/GetEvent/options/owner" }],
			["owner: GetEvent by organizer = organizerId"],
		],
		[
			"the transaction",
			[{ op: "remove", path: "/commands/Accounts/transaction" }],
			["transaction: Accounts.register", "transaction: Accounts.login"],
		],
		[
			"a 409",
			[{ op: "remove", path: "/outputs/Api/statuses/EmailTaken" }],
			[
				"409: EmailTaken in Api",
				'409: RegisterOrganizer answers one for "conflict"',
			],
		],
		[
			"a unique key",
			[{ op: "replace", path: "/entities/Event/fields/slug", value: "text" }],
			["409: Event.slug is unique"],
		],
		[
			"the need of a caller",
			[
				{ op: "remove", path: "/useCases/GetEvent/options/owner" },
				{
					op: "replace",
					path: "/useCases/GetEvent/access",
					value: { public: true },
				},
			],
			[
				"access: GetEvent needs a caller",
				"access: GetEvent takes organizerId from subject",
				"owner: GetEvent by organizer = organizerId",
			],
		],
	];
	for (const [what, ops, lost] of DROPS) {
		test(`ops that drop ${what} are refused without accept (#468)`, async () => {
			const { client, onDisk } = await project(await declared());
			const before = onDisk();
			const refused = await client.call("afora_spec_upsert", {
				ops,
				generate: true,
			});
			expect(refused.data).toMatchObject({ written: false, valid: true });
			expect([...refused.data.guarantees.lost].sort()).toEqual(
				[...lost].sort(),
			);
			expect(refused.data.hint).toContain("accept");
			expect(onDisk()).toEqual(before);
			// Another line is not the one lost.
			const other = await client.call("afora_spec_upsert", {
				ops,
				accept: ["owner"],
			});
			expect(other.data.written).toBe(false);
			const accepted = await client.call("afora_spec_upsert", {
				ops,
				accept: refused.data.guarantees.lost,
			});
			expect(accepted.data.written).toBe(true);
			expect(accepted.data.guarantees.lost.length).toBe(lost.length);
		});
	}

	test("a masked field that is dropped is lost (#468)", async () => {
		const spec = {
			version: 1,
			entities: {
				User: { fields: { name: "text", pin: "text" }, sensitive: ["pin"] },
			},
		};
		const { client } = await project(spec);
		const { data } = await client.call("afora_spec_upsert", {
			ops: [{ op: "remove", path: "/entities/User/sensitive" }],
		});
		expect(data.written).toBe(false);
		expect(data.guarantees.lost).toEqual(["masked: User.pin"]);
	});

	test("a write without ops reports the loss and goes through, as in 27.1 (#468)", async () => {
		const { client, onDisk } = await project(await declared());
		const { owner: _, ...options } = onDisk().useCases.GetEvent.options;
		const declaration = { ...onDisk().useCases.GetEvent, options };
		const { data } = await client.call("afora_spec_upsert", {
			kind: "useCase",
			name: "GetEvent",
			declaration,
		});
		expect(data.written).toBe(true);
		expect(data.guarantees.lost).toEqual([
			"owner: GetEvent by organizer = organizerId",
		]);
		const spec = onDisk();
		delete spec.commands.Accounts.transaction;
		const whole = await client.call("afora_spec_write", { spec });
		expect(whole.data.written).toBe(true);
		expect(whole.data.guarantees.lost).toEqual([
			"transaction: Accounts.register",
			"transaction: Accounts.login",
		]);
		const back = await client.call("afora_spec_upsert", {
			ops: { commands: { Accounts: { transaction: true } } },
		});
		expect(back.data.guarantees).toEqual({
			lost: [],
			added: ["transaction: Accounts.register", "transaction: Accounts.login"],
		});
	});

	test("afora_spec_remove reports what goes with the declaration (#468)", async () => {
		const { client } = await project({
			version: 1,
			records: { Card: { fields: { code: "text" }, sensitive: ["code"] } },
		});
		const { data } = await client.call("afora_spec_remove", {
			kind: "record",
			name: "Card",
		});
		expect(data.written).toBe(true);
		expect(data.guarantees.lost).toEqual(["masked: Card.code"]);
	});

	test("a spec in the file that is nested deeper than the stack can be replaced (#468)", () => {
		let field: unknown = "text";
		for (let level = 0; level < 50_000; level++)
			field = { fields: { a: field } };
		const of = (blueprints: object) => ({
			spec: { version: 1, blueprints } as unknown as Spec,
			extended: {},
		});
		expect(guaranteesOf(of({ B: { fields: { a: field } } }), of({}))).toEqual({
			lost: [],
			added: [],
		});
	});

	test("the checks a use case makes in its steps are guarantees (#468)", () => {
		const lines = (steps: unknown[], more: object = {}) =>
			guaranteesOf(undefined, {
				spec: {
					version: 1,
					exceptions: { Full: { layer: "use-case", status: 409 } },
					useCases: { Buy: { implementation: { steps } } },
					...more,
				} as unknown as Spec,
				extended: {},
			}).added;
		const owned = {
			ensure: "equals",
			value: "$event.organizerId",
			other: "$context.userId",
			error: "NotFound",
		};
		const guard = { ensure: "lessThan", value: 1, other: 2, error: "Full" };
		expect(lines([owned, guard])).toEqual([
			"409: Full",
			"owner: Buy ensures equals $event.organizerId, $context.userId",
			"409: Buy ensures lessThan 1, 2, Full",
		]);
		// A step inside another, whatever holds it.
		expect(lines([{ when: true, steps: [guard] }])).toContain(
			"409: Buy ensures lessThan 1, 2, Full (when true; inside a step)",
		);
		expect(
			lines([
				{
					find: "events.findPage",
					args: [{ where: { by: "$context.userId" } }],
				},
				{ ensure: "holds", value: "admin", error: "Forbidden" },
			]),
		).toEqual([
			"409: Full",
			"owner: Buy finds events.findPage with 0.where.by = $context.userId",
			'access: Buy ensures holds "admin"',
		]);
	});

	test("an increment tells what it takes of the caller, and is no create (#605)", () => {
		const { added } = guaranteesOf(undefined, {
			spec: {
				version: 1,
				exceptions: { Full: { layer: "use-case", status: 409 } },
				useCases: {
					Buy: {
						implementation: {
							steps: [
								{
									increment: "seats",
									id: "$context.userId",
									by: { used: 1 },
									create: { tags: ["$context.team"] },
									catch: { RepositoryUniqueViolation: "Full" },
								},
							],
						},
					},
				},
			} as unknown as Spec,
			extended: {},
		});
		expect(added).toEqual([
			"409: Full",
			"409: Buy catches RepositoryUniqueViolation, Full",
			"owner: Buy increments seats with id = $context.userId",
			"owner: Buy increments seats with create.tags.0 = $context.team",
		]);
	});

	test("a patch tells what it takes of the caller, and what it catches (#608)", () => {
		const { added } = guaranteesOf(undefined, {
			spec: {
				version: 1,
				exceptions: { Taken: { layer: "use-case", status: 409 } },
				useCases: {
					Take: {
						implementation: {
							steps: [
								{
									patch: "jobs",
									id: "$input.id",
									set: { status: "running" },
									where: { worker: "$context.userId" },
									catch: { RepositoryUniqueViolation: "Taken" },
								},
							],
						},
					},
				},
			} as unknown as Spec,
			extended: {},
		});
		expect(added).toEqual([
			"409: Taken",
			"409: Take catches RepositoryUniqueViolation, Taken",
			"owner: Take patches jobs with where.worker = $context.userId",
		]);
	});

	test("a write over many rows tells what it takes of the caller (#664)", () => {
		const of = (where: object, kind = "deleteMany", more: object = {}) => ({
			spec: {
				version: 1,
				exceptions: { TooMany: { layer: "use-case", status: 409 } },
				useCases: {
					Clear: {
						implementation: {
							steps: [
								{
									[kind]: "jobs",
									where,
									limit: 100,
									catch: { RepositoryLimitExceeded: "TooMany" },
									...more,
								},
							],
						},
					},
				},
			} as unknown as Spec,
			extended: {},
		});
		const mine = { worker: "$context.userId", list: "$input.list" };
		for (const [kind, more] of [
			["deleteMany", {}],
			["patchMany", { set: { status: "done" } }],
			["incrementMany", { by: { tries: 1 } }],
		] as const) {
			const line = `owner: Clear runs ${kind} on jobs with where.worker = $context.userId`;
			expect(guaranteesOf(undefined, of(mine, kind, more)).added).toEqual([
				"409: TooMany",
				"409: Clear catches RepositoryLimitExceeded, TooMany",
				line,
			]);
			// Without the caller it reaches the rows of everyone.
			expect(
				guaranteesOf(
					of(mine, kind, more),
					of({ list: "$input.list" }, kind, more),
				).lost,
			).toEqual([line]);
			expect(
				guaranteesOf(
					of(mine, kind, more),
					of({ or: [mine, { list: "$input.list" }] }, kind, more),
				).lost,
			).toEqual([line]);
		}
	});

	/** What a spec of one use case loses when `before` becomes `after`. */
	const lost = (before: object, after: object, more: object = {}) => {
		const of = (useCase: object) => ({
			spec: {
				version: 1,
				useCases: { Edit: useCase },
				...more,
			} as unknown as Spec,
			extended: {},
		});
		return guaranteesOf(of(before), of(after)).lost;
	};
	const steps = (...list: unknown[]) => ({ implementation: { steps: list } });
	const ME = {
		find: "users.findById",
		args: ["$context.userId"],
		as: "me",
	};
	const POST = {
		find: "posts.findById",
		args: ["$input.postId"],
		as: "post",
	};
	const OWNED = {
		ensure: "equals",
		value: "$post.ownerId",
		other: "$context.userId",
		error: "NotFound",
	};
	const CHECKED = {
		run: "isOwner",
		fn: { import: "../handlers/ok#isOwner" },
		args: ["$post.ownerId", "$context.userId"],
		as: "ok",
	};
	const INVOKED = {
		invoke: "members",
		method: "isOwner",
		args: ["$post.id", "$context.userId"],
		as: "ok",
	};
	const ALLOWED = { ensure: "true", value: "$ok", error: "NotFound" };
	const WEAKER: [what: string, before: unknown[], after: unknown[]][] = [
		[
			"compares the caller with itself",
			[POST, OWNED],
			[POST, { ...OWNED, value: "$context.userId" }],
		],
		[
			"compares the caller with the input",
			[POST, OWNED],
			[POST, { ...OWNED, value: "$input.postId" }],
		],
		[
			"compares what another row holds",
			[POST, OWNED],
			[{ ...POST, args: ["$input.otherId"] }, OWNED],
		],
		["is one of two equal ones", [POST, OWNED, OWNED], [POST, OWNED]],
		[
			"filters by another key",
			[
				{
					find: "posts.findPage",
					args: [{ where: { ownerId: "$context.userId" } }],
				},
			],
			[
				{
					find: "posts.findPage",
					args: [{ where: { title: "$context.userId" } }],
				},
			],
		],
		[
			"compares a name the caller was loaded in",
			[ME, POST, { ...OWNED, other: "$me.id" }],
			[ME, POST],
		],
		[
			"compares a name that is no longer the caller",
			[ME, POST, { ...OWNED, other: "$me.id" }],
			[{ ...ME, args: ["$input.userId"] }, POST, { ...OWNED, other: "$me.id" }],
		],
		[
			"is an expression that gains an alternative",
			[
				POST,
				{ ensure: { eq: ["$post.ownerId", "$context.userId"] }, error: "No" },
			],
			[
				POST,
				{
					ensure: {
						or: [{ eq: ["$post.ownerId", "$context.userId"] }, "$input.force"],
					},
					error: "No",
				},
			],
		],
		[
			"runs only when a condition holds",
			[POST, OWNED],
			[POST, { ...OWNED, when: { exists: "$input.strict" } }],
		],
		[
			"runs in one of the cases",
			[POST, OWNED],
			[POST, { cases: "$input.kind", of: { draft: [OWNED] }, default: [] }],
		],
		[
			"runs once per item",
			[POST, OWNED],
			[POST, { each: "$input.ids", item: "id", steps: [OWNED] }],
		],
		[
			"comes after an early return",
			[POST, OWNED],
			[POST, { when: "$input.quick", return: { post: "$post" } }, OWNED],
		],
		[
			"is dropped inside a list of a list",
			[
				{
					each: "$input.ids",
					steps: [{ cases: "$input.kind", present: [POST, OWNED] }],
				},
			],
			[
				{
					each: "$input.ids",
					steps: [{ cases: "$input.kind", present: [POST] }],
				},
			],
		],
		[
			"no longer sets the owner",
			[{ build: "Post", values: { ownerId: "$context.userId" }, as: "made" }],
			[{ build: "Post", values: { ownerId: "$input.userId" }, as: "made" }],
		],
		...(
			[
				["a mapping", { ownerId: "$context.userId" }, { ownerId: "$input.id" }],
				["an object", "$context", "$input"],
			] as const
		).map(([what, from, other]): (typeof WEAKER)[number] => [
			`no longer sets the owner in a change of the keys of ${what}`,
			[POST, { change: "$post", from, keys: ["ownerId"] }],
			[POST, { change: "$post", from: other, keys: ["ownerId"] }],
		]),
		...(
			[
				["that is gone", [CHECKED]],
				["of nothing", [CHECKED, { ensure: "true", value: true, error: "No" }]],
				["that runs less", [CHECKED, { ...ALLOWED, when: "$input.strict" }]],
				[
					"of another function",
					[{ ...CHECKED, fn: { import: "../handlers/ok#always" } }, ALLOWED],
				],
				[
					"of other args",
					[
						{ ...CHECKED, args: ["$context.userId", "$context.userId"] },
						ALLOWED,
					],
				],
			] as const
		).map(([what, after]): (typeof WEAKER)[number] => [
			`reads the result of a run, ${what},`,
			[POST, CHECKED, ALLOWED],
			[POST, ...after],
		]),
		[
			"reads the result of an invoke that is gone",
			[POST, INVOKED, ALLOWED],
			[POST, INVOKED],
		],
		[
			"reads the result of another method",
			[POST, INVOKED, ALLOWED],
			[POST, { ...INVOKED, method: "exists" }, ALLOWED],
		],
		[
			"is by default, when a value gains an empty case",
			[POST, { cases: "$context.role", of: { admin: [] }, default: [OWNED] }],
			[
				POST,
				{
					cases: "$context.role",
					of: { admin: [], viewer: [] },
					default: [OWNED],
				},
			],
		],
		[
			"compares a row found from another row",
			[
				{ find: "users.findById", args: ["$post.ownerId"], as: "own" },
				{ find: "teams.findById", args: ["$own.teamId"], as: "team" },
				{ ...OWNED, value: "$team.ownerId" },
			],
			[
				{ find: "users.findById", args: ["$context.userId"], as: "own" },
				{ find: "teams.findById", args: ["$own.teamId"], as: "team" },
				{ ...OWNED, value: "$team.ownerId" },
			],
		],
		[
			"runs per item of a list found another way",
			[
				{ find: "posts.findMany", args: ["$input.ids"], as: "posts" },
				{ each: "$posts", item: "post", steps: [OWNED] },
			],
			[
				{ find: "posts.findMany", args: ["$input.mine"], as: "posts" },
				{ each: "$posts", item: "post", steps: [OWNED] },
			],
		],
	];
	for (const [what, before, after] of WEAKER) {
		test(`a check of the caller that ${what} is lost (#468)`, () => {
			const lines = lost(steps(...before), steps(...after));
			expect(lines.length).toBeGreaterThan(0);
			expect(lines.every((line) => line.startsWith("owner: Edit"))).toBe(true);
			expect(lost(steps(...before), steps(...before))).toEqual([]);
		});
	}

	test("a 409 by default is lost when a value gains an empty case (#468)", () => {
		const cases = (of: object) =>
			steps({
				cases: "$input.kind",
				of,
				default: [
					{
						ensure: "true",
						value: "$input.free",
						error: { core: "UseCaseEntityConflict" },
					},
				],
			});
		expect(lost(cases({ a: [] }), cases({ b: [], a: [] }))).toEqual([
			'409: Edit ensures true $input.free, UseCaseEntityConflict (case of $input.kind: default other than "a")',
		]);
	});

	const cases = (of: object, more: object = {}) => ({
		cases: "$input.kind",
		of,
		default: [OWNED],
		...more,
	});
	const RETURN = { return: { post: "$post" } };
	test("an error a step catches as a 409 is a guarantee (#468)", () => {
		const caught = { UseCaseServiceFailed: { core: "UseCaseEntityConflict" } };
		expect(
			lost(steps({ ...POST, catch: caught }), steps({ ...POST, retry: {} })),
		).toEqual([
			"409: Edit catches UseCaseServiceFailed, UseCaseEntityConflict",
		]);
	});

	test("a check in a try, or in the steps of its catch, is told with where it is (#607)", () => {
		const attempt = (tried: readonly object[], after: readonly object[]) =>
			steps(POST, {
				try: [{ find: "posts.count" }, ...tried],
				catch: [{ on: ["TypeError", "NotFound"], steps: after }],
			});
		const none = attempt([], []);
		expect(lost(attempt([OWNED], []), none)).toEqual([
			expect.stringMatching(
				/^owner: Edit ensures .*\(in a try that goes on without it\)$/,
			),
		]);
		expect(lost(attempt([], [OWNED]), none)).toEqual([
			expect.stringMatching(
				/^owner: Edit ensures .*\(after TypeError or NotFound in a try\)$/,
			),
		]);
		expect(lost(attempt([], [away]), attempt([], [away]))).toEqual([]);
	});

	describe("SEC-83: a check of a key an earlier step set", () => {
		const find = (as = "post") => ({
			find: "posts.findById",
			args: ["$input.id"],
			as,
		});
		const own = (reference = "$post.ownerId") => ({
			ensure: "equals",
			value: reference,
			other: "$context.userId",
			error: "NotFound",
		});
		const set = (target = "$post", key = "ownerId", more: object = {}) => ({
			change: target,
			key,
			value: "$context.userId",
			...more,
		});
		const patch = {
			patch: "posts",
			id: "$input.id",
			set: { ownerId: "$context.userId" },
		};
		const update = (value = "$post") => ({ update: "posts", value });
		const item = { each: "$all", item: "one" };
		const ensures = expect.stringMatching(/^owner: Edit ensures /);

		test.each<[string, object[], object[]]>([
			["key and value", [find(), own()], [find(), set(), own()]],
			[
				"keys and from",
				[find(), own()],
				[
					find(),
					{
						change: "$post",
						keys: ["ownerId"],
						from: { ownerId: "$context.userId" },
					},
					own(),
				],
			],
			[
				"another name of the value",
				[find(), own()],
				[find(), set("$post", "title", { as: "same" }), set("$same"), own()],
			],
			[
				"the item of a list",
				[find("all"), { ...item, steps: [own("$one.ownerId")] }],
				[
					find("all"),
					{ each: "$all", item: "other", steps: [set("$other")] },
					{ ...item, steps: [own("$one.ownerId")] },
				],
			],
			["a patch read again", [find(), own()], [patch, find(), own()]],
			[
				"an update read again",
				[find(), own()],
				[find("first"), set("$first"), update("$first"), find(), own()],
			],
			[
				"a list that may run",
				[find(), own()],
				[
					find(),
					{ cases: "$input.kind", of: { a: [set()] }, default: [] },
					own(),
				],
			],
			[
				"a try, then its catch",
				[find(), { try: [], catch: [{ steps: [own()] }] }],
				[find(), { try: [set()], catch: [{ steps: [own()] }] }],
			],
			[
				"what a value is built from",
				[
					find(),
					{ build: "Copy", values: { by: "$post.ownerId" }, as: "copy" },
					own("$copy.by"),
				],
				[
					find(),
					set(),
					{ build: "Copy", values: { by: "$post.ownerId" }, as: "copy" },
					own("$copy.by"),
				],
			],
			[
				"what a membership is found by",
				[
					find(),
					{ find: "members.findOne", args: ["$post.ownerId"], as: "member" },
					own("$member.userId"),
				],
				[
					find(),
					set(),
					{ find: "members.findOne", args: ["$post.ownerId"], as: "member" },
					own("$member.userId"),
				],
			],
		])("is not the same check: %s", (_, before, after) => {
			expect(lost(steps(...before), steps(...after))).toContainEqual(ensures);
		});

		test("nor is a condition on it, or a 409", () => {
			const when = { eq: ["$post.ownerId", "$context.userId"] };
			const kept = { find: "posts.count", args: ["$context.userId"], when };
			expect(
				lost(steps(find(), kept), steps(find(), set(), kept)),
			).toHaveLength(1);
			const taken = {
				ensure: "true",
				value: "$post.free",
				error: { core: "UseCaseEntityConflict" },
			};
			expect(
				lost(steps(find(), taken), steps(find(), set("$post", "free"), taken)),
			).toEqual([expect.stringMatching(/^409: Edit ensures true /)]);
		});

		test("what does not touch the check loses nothing", () => {
			const branches = (first: object[]) => ({
				cases: "$input.kind",
				of: { a: first },
				default: [own()],
			});
			for (const [before, after] of [
				[
					[find(), own()],
					[find(), own(), set()],
				],
				[
					[find(), own()],
					[find(), set("$post", "title"), own()],
				],
				[
					[find(), own()],
					[find(), find("other"), set("$other"), own()],
				],
				[
					[find(), own()],
					[{ ...patch, patch: "drafts" }, find(), own()],
				],
				[
					[find(), set(), own()],
					[find(), set(), own()],
				],
				[
					[find(), branches([])],
					[find(), branches([set()])],
				],
			] as [object[], object[]][]) {
				expect(lost(steps(...before), steps(...after))).toEqual([]);
			}
		});
	});

	/** What a whole spec loses, and gains, when `before` becomes `after`. */
	const between = (before: object, after: object) => {
		const of = (spec: object) => ({
			spec: { version: 1, ...spec } as unknown as Spec,
			extended: {},
		});
		return guaranteesOf(of(before), of(after));
	};
	const SCOPE = { scope: { key: "teamId", context: "teamId" } };
	const MINE = {
		ensure: "equals",
		value: "$row.ownerId",
		other: "$context.userId",
		error: "NotFound",
	};
	const ROW = { find: "rows.findById", args: ["$input.id"], as: "row" };

	describe("SEC-101: what a use case reaches, by the repositories and use cases it names", () => {
		const using = (
			useCase: object,
			more: object = {},
			change: object = {},
		) => ({
			repositories: {
				Mine: { entity: "Row", ...SCOPE },
				Same: { entity: "Row", ...SCOPE },
				All: { entity: "Row" },
				Notes: { entity: "Note" },
				...change,
			},
			useCases: { Edit: useCase, ...more },
		});
		const line = "tenant: Edit reaches Row only by teamId = teamId";
		const steps = (repository: string, more: object = {}) => ({
			dependencies: { rows: repository, ...more },
			implementation: { steps: [ROW] },
		});

		test("another repository of the entity, with no scope, is told", () => {
			for (const [before, after] of [
				[steps("Mine"), steps("All")],
				[steps("Mine"), steps("Mine", { every: "All" })],
				[
					{ generic: "list", repository: "Mine" },
					{ generic: "list", repository: "All" },
				],
				[
					{ generic: "login", options: { sessions: "Mine" } },
					{ generic: "login", options: { sessions: "All" } },
				],
			] as const) {
				expect(between(using(before), using(after)).lost).toContain(line);
				expect(between(using(after), using(before)).lost).not.toContain(line);
			}
			const other = { scope: { key: "ownerId", context: "userId" } };
			expect(
				between(
					using(steps("Mine")),
					using(steps("Other"), {}, { Other: { entity: "Row", ...other } }),
				).lost,
			).toEqual([line]);
		});

		test("so is a team that keeps its rows in one, and a use case that calls one that does", () => {
			const team = (keys: string) => ({
				...using({ generic: "teamCreate", options: { team: "Crew" } }),
				teams: { Crew: { members: "Notes", keys } },
			});
			expect(between(team("Mine"), team("All")).lost).toContain(
				"tenant: Crew reaches Row only by teamId = teamId",
			);
			const calls = (called: string) =>
				using(
					{
						dependencies: { read: called },
						implementation: { steps: [{ call: "read", input: {} }] },
					},
					{ Kept: steps("Mine"), Every: steps("All") },
				);
			expect(between(calls("Kept"), calls("Every")).lost).toEqual([line]);
		});

		test("a repository with the same scope, one that is no longer used and another entity lose nothing", () => {
			for (const after of [
				steps("Same"),
				steps("Mine", { same: "Same" }),
				steps("Mine", { notes: "Notes" }),
				steps("Notes"),
				{ implementation: { steps: [] } },
			]) {
				expect(between(using(steps("Mine")), using(after)).lost).toEqual([]);
			}
		});

		test("a repository that drops its scope is told once", () => {
			const open = { Mine: { entity: "Row" } };
			expect(
				between(using(steps("Mine")), using(steps("Mine"), {}, open)).lost,
			).toEqual(["tenant: Mine by teamId = teamId"]);
		});

		const guard = (check: object[], more: object = {}) => ({
			dependencies: { rows: "All" },
			implementation: { steps: [ROW, ...check] },
			...more,
		});
		test("a call of a use case that checks its caller is told by its name", () => {
			const calling = (called: string, more: object = {}) =>
				using(
					{
						dependencies: { check: called },
						implementation: {
							steps: [{ call: "check", input: { id: "$input.id" }, ...more }],
						},
					},
					{
						Safe: guard([MINE]),
						Open: guard([]),
						Through: {
							dependencies: { safe: "Safe" },
							implementation: { steps: [{ call: "safe", input: {} }] },
						},
						Owned: {
							generic: "get",
							repository: "All",
							options: { owner: { context: "userId" } },
						},
					},
				);
			for (const name of ["Safe", "Through", "Owned"]) {
				const told = `owner: Edit calls ${name}, which reads its caller`;
				expect(between(calling(name), calling("Open")).lost).toEqual([told]);
				expect(between(calling("Open"), calling(name))).toEqual({
					lost: [],
					added: [told],
				});
			}
			expect(
				between(calling("Safe"), calling("Safe", { when: "$input.x" })).lost,
			).toHaveLength(1);
		});

		test("an operation that runs a use case that asks less of its caller is told", () => {
			const running = (get: unknown) => ({
				...using(guard([MINE]), {
					Open: guard([]),
					Alike: guard([MINE]),
					Stricter: guard([MINE], { access: { scopes: ["read"] } }),
					Tenant: { generic: "list", repository: "Mine" },
					Every: { generic: "list", repository: "All" },
				}),
				commands: { Rows: { useCases: { get } } },
			});
			const lost = (before: unknown, after: unknown) =>
				between(running(before), running(after)).lost;
			expect(lost("Edit", "Open")).toEqual(["access: Rows.get runs Edit"]);
			expect(lost("Stricter", "Edit")).toEqual([
				"access: Rows.get runs Stricter",
			]);
			expect(lost("Tenant", "Every")).toEqual([
				"tenant: Rows.get reaches Row only by teamId = teamId",
			]);
			expect(lost("Edit", { generic: "list", repository: "All" })).toEqual([
				"access: Rows.get runs Edit",
			]);
			expect(lost("Edit", "Alike")).toEqual([]);
			expect(lost("Edit", "Stricter")).toEqual([]);
			expect(lost("Open", "Edit")).toEqual([]);
		});
	});

	describe("SEC-101: what an operation, a job and a repository reach", () => {
		const reaching = (names: string[], more: object = {}) => ({
			dependencies: Object.fromEntries(names.map((name) => [name, name])),
			implementation: { steps: [] },
			...more,
		});
		const using = (useCases: object, more: object = {}) => ({
			repositories: {
				Mine: { entity: "Row", ...SCOPE },
				All: { entity: "Row" },
				MyNotes: { entity: "Note", ...SCOPE },
			},
			useCases,
			...more,
		});
		const running = (get: string) => ({
			commands: { Rows: { useCases: { get } } },
		});

		test("an operation whose use case has another name is still compared", () => {
			const { lost } = between(
				using({ ListMine: reaching(["Mine"]) }, running("ListMine")),
				using({ ListRows: reaching(["All"]) }, running("ListRows")),
			);
			expect(lost).toEqual([
				"tenant: Rows.get reaches Row only by teamId = teamId",
			]);
		});

		test("an operation whose use case reaches fewer entities loses nothing", () => {
			const both = {
				Two: reaching(["Mine", "MyNotes"]),
				One: reaching(["Mine"]),
			};
			expect(
				between(using(both, running("Two")), using(both, running("One"))).lost,
			).toEqual([]);
		});

		test("a job that runs another use case, and a relation of a repository, are told", () => {
			const both = { One: reaching(["Mine"]), Every: reaching(["All"]) };
			const edit = {
				Edit: { implementation: { steps: [{ enqueue: "sync", input: {} }] } },
			};
			const job = (run: string) =>
				using({ ...both, ...edit }, { jobs: { sync: { run } } });
			expect(between(job("One"), job("Every")).lost).toEqual([
				"tenant: jobs.sync reaches Row only by teamId = teamId",
			]);
			const related = (name: string) => ({
				repositories: {
					...using({}).repositories,
					Holders: { entity: "Holder", relations: [name] },
				},
				useCases: { Edit: reaching(["Holders"]) },
			});
			expect(between(related("Mine"), related("All")).lost).toEqual([
				"tenant: Holders reaches Row only by teamId = teamId",
			]);
		});

		test("a job and a subscription reach what the operation they run does, told once", () => {
			const spec = (kind: string, run: string, open = "Every") =>
				using(
					{ One: reaching(["Mine"]), Every: reaching(["All"]) },
					{
						commands: { Rows: { useCases: { mine: "One", all: open } } },
						[kind]: { sync: { run } },
					},
				);
			for (const [kind, run] of [
				["jobs", "Rows.mine"],
				["jobs", "One"],
				["subscriptions", "Rows.mine"],
			] as const) {
				expect(between(spec(kind, run), spec(kind, "Rows.all")).lost).toEqual([
					`tenant: ${kind}.sync reaches Row only by teamId = teamId`,
				]);
			}
			// The operation is what changed, and not the job.
			expect(
				between(spec("jobs", "Rows.all", "One"), spec("jobs", "Rows.all")).lost,
			).toEqual(["tenant: Rows.all reaches Row only by teamId = teamId"]);
			expect(
				between(spec("jobs", "One"), spec("jobs", "Rows.mine")).lost,
			).toEqual([]);
		});

		test("repositories that name each other are read in any order", () => {
			const of = (order: string[]) => {
				const held: Record<string, object> = {
					A: { entity: "Row", ...SCOPE, relations: ["B"] },
					B: { entity: "Note", ...SCOPE, relations: ["A"] },
				};
				return {
					repositories: Object.fromEntries(
						order.map((name) => [name, held[name]]),
					),
					useCases: { Edit: reaching(order.slice(0, 1)) },
				};
			};
			expect(between(of(["A", "B"]), of(["B", "A"])).lost).toEqual([]);
		});

		test("a text of the options, or a role, that is the name of a repository names none", () => {
			const send = (subject: string, owner: string) => ({
				...using({
					Send: {
						generic: "teamInviteSend",
						repository: "Mine",
						options: { team: "Crew", subject },
					},
				}),
				teams: { Crew: { members: "Mine", owner } },
			});
			const lost = between(send("Hello", "boss"), send("All", "All")).lost;
			expect(lost.filter((line) => line.startsWith("tenant:"))).toEqual([]);
		});

		test("a scope that is not made of texts does not throw", () => {
			const odd = JSON.parse('{ "toString": 1, "valueOf": 1 }');
			const spec = {
				repositories: {
					Mine: { entity: odd, scope: { key: odd, context: odd } },
				},
				useCases: { Edit: reaching(["Mine"]) },
			};
			expect(between(spec, spec)).toEqual({ lost: [], added: [] });
		});
	});

	describe("SEC-102: a check of a key set by a build, a call, or picked by a condition", () => {
		const CALLER = { ownerId: "$context.userId" };
		const patch = { patch: "rows", id: "$input.id", set: CALLER };
		const built = (values: object = CALLER) => [
			{ build: "Row", values: { id: "$input.id", ...values }, as: "new" },
			{ update: "rows", value: "$new" },
		];
		const edit = (list: unknown[]) => ({
			repositories: { Rows: { entity: "Row" }, Notes: { entity: "Note" } },
			useCases: {
				Edit: {
					dependencies: {
						rows: "Rows",
						notes: "Notes",
						take: "Take",
						again: "Again",
						rename: "Rename",
						save: "Save",
						safe: "Safe",
						get: "Get",
					},
					implementation: { steps: list },
				},
				Take: {
					dependencies: { rows: "Rows" },
					implementation: { steps: [patch] },
				},
				Again: {
					dependencies: { take: "Take" },
					implementation: { steps: [{ call: "take", input: {} }] },
				},
				Rename: {
					dependencies: { rows: "Rows" },
					implementation: { steps: [{ ...patch, set: { title: "$input.t" } }] },
				},
				Save: { generic: "update", repository: "Rows" },
				Safe: {
					dependencies: { rows: "Rows" },
					implementation: { steps: [ROW, MINE] },
				},
				Get: {
					dependencies: { rows: "Rows" },
					implementation: { steps: [ROW, { return: "$row" }] },
				},
			},
		});
		const lost = (before: unknown[], after: unknown[]) =>
			between(edit(before), edit(after)).lost;
		const call = (name: string, input: object = { id: "$input.id" }) => ({
			call: name,
			input,
		});
		const where = { id: "$input.id", ...CALLER };
		const many = { find: "rows.findMany", args: [{ where }], as: "all" };
		const count = { find: "rows.count", args: [{ where }], as: "all" };
		const own = [ROW, MINE];
		const got = [{ ...call("get"), as: "row" }, MINE];

		test.each<[string, unknown[], unknown[]]>([
			["a build that is stored", built(), own],
			["a call", [call("take")], own],
			["a call of a call", [call("again")], own],
			["a standard update", [call("save", where)], own],
			["a patch, in a row a call gives", [patch], got],
			["a patch, picked by a find", [patch], [many]],
			["a patch, picked by a count", [patch], [count]],
			[
				"a patch, picked by a key in the name of a find",
				[patch],
				[{ find: "rows.findByOwnerId", args: ["$context.userId"] }],
			],
			[
				"a patch, picked by a patch",
				[patch],
				[{ ...patch, set: { title: "$input.t" }, where: CALLER }],
			],
			["a build, picked by a find", built(), [many]],
			["a call, picked by a find", [call("take")], [many]],
			["a patch, checked in a call", [patch], [call("safe")]],
		])("%s", (_, set, check) => {
			expect(lost(check, [...set, ...check])).toContainEqual(
				expect.stringMatching(/^owner: Edit /),
			);
			expect(lost([...set, ...check], [...set, ...check])).toEqual([]);
		});

		test("a build compared before it is stored tells what it was given", () => {
			const made = (ownerId: string) => [
				{ build: "Row", values: { ownerId }, as: "row" },
				MINE,
			];
			expect(lost(made("$input.ownerId"), made("$input.other"))).toEqual([
				expect.stringContaining("after Row.ownerId = $input.ownerId"),
			]);
		});

		test("a step that sets another key, or another entity, loses nothing", () => {
			for (const set of [
				[call("rename")],
				[call("get")],
				[call("save", { id: "$input.id", title: "$input.t" })],
				built({ title: "$input.t" }),
				[{ ...patch, patch: "notes" }],
				[{ build: "Row", values: CALLER, as: "new" }],
				[
					{ build: "Row", values: CALLER, as: "new" },
					{ create: "rows", value: "$new" },
				],
			]) {
				for (const check of [own, got, [many], [call("safe")]]) {
					expect(lost(check, [...set, ...check])).toEqual([]);
				}
			}
			expect(lost([many], [many, patch])).toEqual([]);
		});

		test("a build that keeps the row it takes the id of sets only what it changes", () => {
			const customer = {
				find: "rows.findByOwnerId",
				args: ["$context.userId"],
				as: "mine",
			};
			const store = (row: string, title = "$input.t") => [
				{
					build: "Row",
					values: {
						id: `${row}.id`,
						ownerId: `${row}.ownerId`,
						title,
					},
					as: "next",
				},
				{ update: "rows", value: "$next" },
			];
			const theirs = [ROW, { ...MINE, other: "$mine.id" }];
			for (const check of [[...own], theirs, [call("safe")]]) {
				expect(
					lost([customer, ...check], [customer, ...store("$mine"), ...check]),
				).toEqual([]);
			}
			// What the input gives is not the row.
			expect(lost(own, [...store("$input"), ...own])).toHaveLength(1);
			// Nor is a row that was changed before.
			const taken = { ...patch, id: "$mine.id" };
			const change = {
				change: "$mine",
				key: "ownerId",
				value: "$context.userId",
			};
			for (const set of [change, taken]) {
				const before = set === taken ? [taken, customer] : [customer, change];
				expect(lost(own, [...before, ...store("$mine"), ...own])).toHaveLength(
					1,
				);
			}
		});

		test("a build of what another one kept, for another row, sets its keys", () => {
			const build = (as: string, id: string, from: string) => ({
				build: "Row",
				values: { id, ownerId: `${from}.ownerId` },
				as,
			});
			const mine = { find: "rows.findById", args: ["$input.o"], as: "mine" };
			const set = (id: string) => [
				mine,
				build("next", "$mine.id", "$mine"),
				build("last", id, "$next"),
				{ update: "rows", value: "$last" },
			];
			expect(lost([mine, ...own], [...set("$input.id"), ...own])).toHaveLength(
				1,
			);
			expect(lost([mine, ...own], [...set("$next.id"), ...own])).toEqual([]);
		});

		test.each([2, 64, 65, 200])(
			"a call that sets %i keys of a row it is given, stored after, is told",
			(count) => {
				const set = Array.from({ length: count }, (_, index) => ({
					change: "$input.post",
					key: index === 0 ? "ownerId" : `k${index}`,
					value: "$context.userId",
				}));
				const spec = (list: object[]) => {
					const { repositories, useCases } = edit(list);
					const Take = { implementation: { steps: set } };
					return { repositories, useCases: { ...useCases, Take } };
				};
				const taken = call("take", { post: "$row" });
				const store = { update: "rows", value: "$row" };
				const told = [expect.stringMatching(/^owner: Edit ensures /)];
				expect(
					between(spec([ROW, ...own]), spec([ROW, taken, store, ...own])).lost,
				).toEqual(told);
				expect(between(spec(own), spec([ROW, taken, MINE])).lost).toEqual(told);
			},
		);

		const LIMIT = 20_000;
		const leveled = (depth: number, stepsOf: (level: number) => object[]) => {
			const useCases: Record<string, object> = {
				Level0: {
					dependencies: { rows: "Rows" },
					implementation: { steps: [patch, ROW, MINE] },
				},
			};
			for (let level = 1; level <= depth; level++) {
				const below = Array.from({ length: Math.min(level, 5) }, (_, back) => [
					`next${back}`,
					`Level${level - back - 1}`,
				]);
				useCases[`Level${level}`] = {
					dependencies: { rows: "Rows", ...Object.fromEntries(below) },
					implementation: { steps: stepsOf(level) },
				};
			}
			return { repositories: { Rows: { entity: "Row" } }, useCases };
		};
		test.each<[string, number, (level: number) => object[]]>([
			[
				"five others each, and write a key of their own",
				300,
				(level) => [
					...[0, 1, 2, 3, 4].slice(0, level).map((back) => call(`next${back}`)),
					{ ...patch, set: { [`k${level}`]: "$context.userId" } },
					ROW,
					MINE,
				],
			],
			[
				"the one below twice, with other values",
				60,
				(level) =>
					level === 1
						? [{ ...patch, set: { ownerId: "$input.x" } }, ROW, MINE]
						: ["a", "b"].map((key) => call("next0", { x: `$input.x.${key}` })),
			],
			[
				"none, and store what they read again and again",
				2,
				() => [
					patch,
					...Array.from({ length: 60 }, () => [
						ROW,
						{ update: "rows", value: "$row" },
					]).flat(),
				],
			],
		])(
			"use cases that call %s are read in little time",
			(_, depth, stepsOf) => {
				const spec = leveled(depth, stepsOf);
				expect(between(spec, spec)).toEqual({ lost: [], added: [] });
			},
			LIMIT,
		);

		test("use cases that call each other many times are read once each", () => {
			const useCases: Record<string, object> = {
				Last: { implementation: { steps: [patch, ROW, MINE] } },
			};
			for (let level = 0; level < 60; level++) {
				useCases[`Level${level}`] = {
					dependencies: { next: level === 0 ? "Last" : `Level${level - 1}` },
					implementation: {
						steps: [1, 2, 3].map((when) => ({ ...call("next"), when })),
					},
				};
			}
			expect(between({ useCases }, { useCases })).toEqual({
				lost: [],
				added: [],
			});
		});
	});

	describe("SEC-103: a 409 or a refusal that a try takes away", () => {
		const SAVE = { create: "rows", value: "$input" };
		const edit = (list: unknown[], more: object = {}) => ({
			exceptions: { Taken: { layer: "use-case", status: 409 } },
			entities: {
				Row: { fields: { slug: "text" }, unique: ["slug"], ...more },
				Note: { fields: { text: "text" } },
			},
			repositories: { Rows: { entity: "Row" }, Notes: { entity: "Note" } },
			useCases: {
				Edit: {
					dependencies: {
						rows: "Rows",
						notes: "Notes",
						make: "Make",
						remake: "Remake",
						safe: "Safe",
					},
					implementation: { steps: list },
				},
				Make: {
					dependencies: { rows: "Rows" },
					implementation: { steps: [SAVE] },
				},
				Remake: {
					dependencies: { rows: "Rows" },
					implementation: { steps: [SAVE] },
				},
				Safe: {
					dependencies: { rows: "Rows" },
					implementation: { steps: [ROW, MINE] },
				},
			},
		});
		const lost = (before: unknown[], after: unknown[], more: object = {}) =>
			between(edit(before, more), edit(after, more)).lost;
		const attempt = (step: object, on?: string[], steps: object[] = []) => [
			{ try: [step], catch: [{ ...(on && { on }), steps }] },
		];
		const UNIQUE = "RepositoryUniqueViolation";
		const away = (what: string, error = UNIQUE) => [
			`409: Edit ${what} with ${error} not caught as another status`,
		];

		test("a 409 of a repository, of a use case that is called, or of code is told", () => {
			expect(lost([SAVE], attempt(SAVE, [UNIQUE]))).toEqual(away("creates"));
			expect(lost([SAVE], attempt(SAVE))).toEqual(away("creates"));
			expect(lost([SAVE], attempt(SAVE, [UNIQUE], [{ return: {} }]))).toEqual(
				away("creates"),
			);
			const make = { call: "make", input: {} };
			expect(lost([make], attempt(make, [UNIQUE]))).toEqual(away("calls"));
			const run = { run: "check", args: [] };
			expect(lost([run], attempt(run, ["Taken"]))).toEqual(
				away("runs", "Taken"),
			);
			const update = { update: "rows", value: "$row" };
			const conflict = "RepositoryConcurrencyConflict";
			expect(
				lost([update], attempt(update, [conflict]), { versioned: true }),
			).toEqual(away("updates", conflict));
		});

		test("a create of something else beside it hides no 409", () => {
			const note = { create: "notes", value: "$input" };
			const line = away("creates");
			expect(lost([SAVE], [...attempt(SAVE), note])).toEqual(line);
			expect(lost([SAVE, note], [...attempt(SAVE), note, note])).toEqual(line);
		});

		test("an entry answers a 409 only when its steps always throw one", () => {
			const never = { ensure: "true", value: false, error: "Taken" };
			const line = away("creates");
			for (const steps of [
				[{ ...never, value: true }],
				[{ ...never, value: "$input.x" }],
				[{ ...never, when: "$input.x" }],
				[{ ...never, error: "NotFound" }],
				[{ when: "$input.x", return: {} }, never],
				[{ cases: "$input.x", present: [never] }],
				[{ ...never, value: "$input.x", error: "NotFound" }, never],
				[{ call: "safe", input: {} }, never],
			]) {
				expect(lost([SAVE], attempt(SAVE, [UNIQUE], steps))).toEqual(line);
			}
			expect(lost([SAVE], attempt(SAVE, [UNIQUE], [never]))).toEqual([]);
			const maybe = { ...never, value: "$input.x" };
			expect(lost([SAVE], attempt(SAVE, [UNIQUE], [maybe, never]))).toEqual([]);
			// The 409 it throws may be taken by the try around it.
			const inner = attempt(SAVE, [UNIQUE], [never]);
			expect(
				lost([SAVE], [{ try: inner, catch: [{ on: ["Taken"], steps: [] }] }]),
			).toContain(line[0] as string);
		});

		test("an entry that may take a 409 and returns is told", () => {
			const [tried] = attempt(SAVE, [UNIQUE], [{ return: {} }]);
			const [entry] = (tried as { catch: object[] }).catch;
			const when = { ...tried, catch: [{ ...entry, when: "$input.x" }] };
			expect(lost([SAVE], [when])).toEqual(away("creates"));
		});

		test("a 409 of another use case or service in place of the first is told", () => {
			const make = { call: "make", input: {} };
			const other = { call: "remake", input: {} };
			expect(lost([make], attempt(other, [UNIQUE]))).toEqual(away("calls"));
			// One more call, that throws none, hides nothing.
			const safe = { call: "safe", input: {} };
			expect(lost([make], [...attempt(make, [UNIQUE]), safe])).toContain(
				away("calls")[0] as string,
			);
			const charge = { service: "pay.charge", args: [] };
			const card = { service: "pay.chargeCard", args: [] };
			expect(lost([charge], attempt(card, ["Taken"]))).toEqual(
				away("services", "Taken"),
			);
		});

		test("a key that becomes unique, or an entity versioned, takes no 409 from a try", () => {
			const update = { update: "rows", value: "$row" };
			const list = [...attempt(SAVE), ...attempt(update)];
			expect(
				between(edit(list, { unique: [] }), edit(list, { versioned: true }))
					.lost,
			).toEqual([]);
		});

		test("a check in a use case that is called is told when a try goes on after it", () => {
			const safe = { call: "safe", input: { id: "$input.id" } };
			const guarded = attempt(safe, ["NotFound"], [{ return: {} }]);
			const line = "owner: Edit calls Safe, which reads its caller";
			const on = attempt(safe, ["NotFound"]);
			expect(lost([safe], on)).toEqual([line]);
			expect(lost([safe], attempt(safe))).toEqual([line]);
			expect(lost(guarded, on)).toEqual([`${line} (in a try)`]);
			// An entry for an error it does not refuse with takes nothing from it.
			expect(lost(guarded, attempt(safe, ["TypeError"]))).toEqual([]);
		});

		test("a try that keeps the 409, or around a step that has none, loses nothing", () => {
			const again = { ensure: "true", value: false, error: "Taken" };
			expect(lost([SAVE], attempt(SAVE, ["TypeError"]))).toEqual([]);
			expect(lost([SAVE], attempt(SAVE, [UNIQUE], [again]))).toEqual([]);
			for (const step of [
				{ create: "notes", value: "$input" },
				{ find: "rows.findMany", args: [] },
				{ service: "mail.send", args: [] },
			]) {
				expect(lost([step], attempt(step))).toEqual([]);
			}
			expect(lost([SAVE], [SAVE, ...attempt(SAVE)])).toEqual([]);
			expect(lost(attempt(SAVE), [SAVE])).toEqual([]);
		});
	});

	describe("a real application", () => {
		// biome-ignore lint/suspicious/noExplicitAny: a spec the tests change
		type Draft = any;
		const lostBy = async (example: string, change: (spec: Draft) => void) => {
			const file = `${import.meta.dir}/../../../examples/${example}/afora.json`;
			const read = async () => (await Bun.file(file).json()) as Draft;
			const after = await read();
			change(after);
			return between(deriveSpec(await read()).spec, deriveSpec(after).spec)
				.lost;
		};
		const note = { service: "notices.send", args: [{ text: "hi" }] };
		const EDITS: [string, string, (spec: Draft) => void][] = [
			["team", "nothing", () => {}],
			[
				"team",
				"a repository of the same scope",
				(spec) => {
					spec.repositories.Drafts = { ...spec.repositories.Documents };
					spec.useCases.ListDocuments.repository = "Drafts";
				},
			],
			[
				"team",
				"a use case that reads every key",
				(spec) => {
					spec.useCases.CountKeys = {
						generic: "list",
						repository: "AllKeys",
						access: { scopes: ["admin"] },
					};
				},
			],
			["rental", "nothing", () => {}],
			[
				"rental",
				"a service told in a try",
				(spec) => {
					spec.useCases.Return.implementation.steps.splice(-1, 0, {
						try: [note],
						catch: [{ steps: [] }],
					});
				},
			],
			[
				"rental",
				"a key more in a build, and a patch before the last step",
				(spec) => {
					const { steps } = spec.useCases.RegisterCustomer.implementation;
					steps[2].values.notes = "$input.name";
					spec.useCases.Cancel.implementation.steps.splice(-1, 0, {
						patch: "reservations",
						id: "$reservation.id",
						set: { closedAt: "$now" },
					});
				},
			],
		];
		test.each(EDITS)("%s: %s loses nothing", async (example, _, change) => {
			expect(await lostBy(example, change)).toEqual([]);
		});

		test("team: the keys of every team in place of those of one is told", async () => {
			expect(
				await lostBy("team", (spec) => {
					spec.useCases.ListKeys.repository = "AllKeys";
				}),
			).toEqual([
				"tenant: ListKeys reaches ProgramKey only by teamId = workspaceId",
			]);
		});
	});

	test("a check whose error a catch goes on after no longer guards what follows (#607)", () => {
		const holds = { ensure: "holds", value: "admin", error: "NotFound" };
		const conflict = {
			ensure: "exists",
			value: "$input.id",
			error: { core: "UseCaseEntityConflict" },
		};
		const call = { find: "posts.count", args: ["$context.userId"] };
		const attempt = (...handlers: object[]) =>
			steps(POST, {
				try: [OWNED, holds, conflict, call],
				catch: handlers,
			});
		const ending = { steps: [{ return: { post: "$input" } }] };
		const other = { on: ["TypeError"], ...ending };
		const guarded = attempt(other, ending);
		const all = [
			/^owner: Edit ensures /,
			/^access: Edit ensures holds /,
			/^409: Edit ensures exists /,
			/^owner: Edit finds /,
		].map((line) => expect.stringMatching(line));
		// The entry for every error becomes one that goes on.
		expect(lost(guarded, attempt(other, { steps: [] }))).toEqual(all);
		expect(
			lost(
				guarded,
				attempt(other, { steps: [{ when: "$input.x", ...ending.steps[0] }] }),
			),
		).toEqual(all);
		// One is added for an error of a check: of the others, only what may throw anything.
		expect(
			lost(
				guarded,
				attempt({ on: ["UseCaseEntityConflict"], steps: [] }, ending),
			),
		).toEqual([all[2], all[3]]);
		// One that always ends the use case, in every way through it, takes nothing.
		const either = {
			steps: [
				{ cases: "$input.id", present: ending.steps, absent: ending.steps },
			],
		};
		expect(lost(guarded, attempt(other, either))).toEqual([]);
	});

	const CREATE = { create: "posts", value: "$input", as: "post" };
	const away = { ...CREATE, catch: { RepositoryUniqueViolation: "NotFound" } };

	test("a 409 a step catches as another status is lost (#468)", () => {
		const line =
			"409: Edit creates with RepositoryUniqueViolation not caught as another status";
		expect(lost(steps(CREATE), steps(away))).toEqual([line]);
		expect(
			lost(
				steps({ when: "$input.draft", ...CREATE }),
				steps({ each: "$input.ids", steps: [away] }),
			),
		).toEqual([line]);
		expect(lost(steps(CREATE, CREATE), steps(CREATE, away))).toEqual([line]);
	});

	test("a catch that takes no 409 away loses nothing (#468)", () => {
		const other = { ...CREATE, catch: { EntityNotFound: "NotFound" } };
		const still = {
			...CREATE,
			catch: { RepositoryUniqueViolation: { core: "UseCaseEntityConflict" } },
		};
		expect(lost(steps(CREATE), steps(other))).toEqual([]);
		expect(lost(steps(CREATE), steps(still))).toEqual([]);
		expect(lost(steps(CREATE), steps(CREATE, away))).toEqual([]);
		expect(lost(steps(away), steps(away))).toEqual([]);
		expect(lost(steps(away), steps(CREATE))).toEqual([]);
	});

	const standard = (generic: string, options: object) => ({
		generic,
		repository: "Users",
		options,
	});

	for (const generic of ["emailLinkSend", "emailLinkFinish"]) {
		test(`the proven email of ${generic} is a guarantee (#468)`, () => {
			const verified = standard(generic, { verified: "verifiedEmail" });
			expect(lost(verified, standard(generic, {}))).toEqual([
				"owner: Edit needs an email proven in verifiedEmail",
			]);
			expect(lost(verified, verified)).toEqual([]);
		});
	}

	for (const generic of [
		"login",
		"refresh",
		"logout",
		"emailLinkFinish",
		"oauthCallback",
	]) {
		test(`the sessions of ${generic} are a guarantee (#468)`, () => {
			expect(
				lost(
					standard(generic, { sessions: "Sessions" }),
					standard(generic, {}),
				),
			).toEqual(["session: Edit keeps each in Sessions"]);
		});
	}

	for (const generic of ["changePassword", "passwordResetFinish"]) {
		test(`the sessions ${generic} ends are a guarantee (#669)`, () => {
			expect(
				lost(
					standard(generic, { sessions: "Sessions" }),
					standard(generic, {}),
				),
			).toEqual(["session: Edit ends every one in Sessions"]);
		});
	}

	test("a link that lives longer is a loss, and a shorter one is not (#468)", () => {
		const link = (options: object) => standard("emailLinkStart", options);
		expect(lost(link({ expiresIn: 300 }), link({ expiresIn: 600 }))).toEqual([
			"session: Edit gives a link of 300 s at most",
		]);
		expect(lost(link({}), link({ expiresIn: 3600 }))).toEqual([
			"session: Edit gives a link of 900 s at most",
		]);
		expect(lost(link({ expiresIn: 300 }), link({}))).toHaveLength(1);
		expect(lost(link({ expiresIn: 600 }), link({ expiresIn: 300 }))).toEqual(
			[],
		);
		expect(lost(link({}), link({ expiresIn: 900 }))).toEqual([]);
	});

	test("a link of a password reset that lives longer is a loss (#666)", () => {
		const start = (expiresIn?: object) =>
			standard("passwordResetStart", expiresIn ? { expiresIn } : {});
		const line = ["session: Edit gives a link of 900 s at most"];
		expect(lost(start(), start({ minutes: 30 }))).toEqual(line);
		expect(lost(start({ minutes: 15 }), start({ hours: 1 }))).toEqual(line);
		expect(lost(start({ minutes: 15 }), start())).toEqual([]);
		expect(lost(start({ hours: 1 }), start())).toEqual([]);
	});

	test("a link of a verification or of a change that lives longer is a loss (#667)", () => {
		for (const [generic, usual, longer] of [
			["emailVerifyStart", 86_400, { days: 2 }],
			["changeEmail", 3_600, { hours: 2 }],
		] as const) {
			const line = [`session: Edit gives a link of ${usual} s at most`];
			const start = (options = {}) => standard(generic, options);
			expect(lost(start(), start({ expiresIn: longer }))).toEqual(line);
			expect(lost(start({ expiresIn: longer }), start())).toEqual([]);
		}
		const register = (expiresIn: object) =>
			standard("register", { verify: { job: "send", expiresIn } });
		expect(lost(register({ hours: 1 }), register({ hours: 2 }))).toEqual([
			"session: Edit gives a link of 3600 s at most",
		]);
	});

	test("a login and an access that ask for a verified email are a guarantee (#667)", () => {
		expect(
			lost(standard("login", { verified: true }), standard("login", {})),
		).toEqual(["session: Edit needs a verified email"]);
		const get = (access: object) => ({
			generic: "get",
			repository: "Users",
			access,
		});
		expect(lost(get({ verified: true }), get({}))).toEqual([
			"access: Edit needs a verified email",
		]);
	});

	test("an API key that lives longer, or with no end, is a loss (#642)", () => {
		const key = (maxLife?: object) =>
			standard("apiKeyCreate", { scopes: ["a"], ...(maxLife && { maxLife }) });
		const line = ["session: Edit gives an API key of 86400 s at most"];
		expect(lost(key({ days: 1 }), key({ days: 2 }))).toEqual(line);
		expect(lost(key({ days: 1 }), key())).toEqual(line);
		expect(lost(key({ days: 1 }), key({ hours: 24 }))).toEqual([]);
		expect(lost(key(), key({ days: 1 }))).toEqual([]);
	});

	for (const generic of [
		"login",
		"emailLinkStart",
		"passwordResetStart",
		"emailVerifyStart",
	]) {
		test(`the attempts of ${generic} are a guarantee, and looser ones a loss (#272)`, () => {
			const limited = (max: number, minutes: number, by: unknown = "email") =>
				standard(generic, { attempts: { max, window: { minutes }, by } });
			const both = ["email", "context.address"];
			const line = ["limit: Edit by email, 5 in 900 s"];
			expect(lost(limited(5, 15), standard(generic, {}))).toEqual(line);
			expect(lost(limited(5, 15), limited(6, 15))).toEqual(line);
			expect(lost(limited(5, 15), limited(5, 14))).toEqual(line);
			expect(lost(limited(5, 15), limited(4, 20, both))).toEqual([]);
			expect(lost(limited(5, 15, both), limited(5, 15))).toEqual([
				"limit: Edit by context.address, 5 in 900 s",
			]);
		});
	}

	test("the wrong passwords an account may be given are a guarantee, and more of them a loss (#667)", () => {
		const limited = (max: number) =>
			standard("changePassword", { attempts: { max, window: { hours: 1 } } });
		const line = ["limit: Edit by account, 5 in 3600 s"];
		expect(lost(limited(5), standard("changePassword", {}))).toEqual(line);
		expect(lost(limited(5), limited(6))).toEqual(line);
		expect(lost(limited(5), limited(4))).toEqual([]);
		const change = (max: number) =>
			standard("changeEmail", {
				attempts: { max, window: { hours: 1 }, by: "email" },
			});
		expect(lost(change(5), change(6))).toEqual([
			"limit: Edit by email, 5 in 3600 s",
			"limit: Edit by account, 5 in 3600 s",
		]);
	});

	test("a sign-in that asks for a second factor is a guarantee, and its attempts (#668)", () => {
		const factors = "Factors";
		for (const generic of ["login", "emailLinkFinish", "oauthCallback"]) {
			expect(
				lost(standard(generic, { factors }), standard(generic, {})),
			).toEqual(["session: Edit asks for a second factor in Factors"]);
		}
		const verify = (max: number, expiresIn = 60) =>
			standard("loginVerify", {
				factors,
				token: { secret: { env: "JWT_SECRET" }, expiresIn },
				attempts: { max, window: { minutes: 15 } },
			});
		expect(lost(verify(5), verify(6, 90))).toEqual([
			"session: Edit gives a token of 60 s at most",
			"limit: Edit by account, 5 in 900 s",
		]);
		expect(lost(verify(5), verify(4))).toEqual([]);
	});

	test("the limits of a use case are a guarantee, and looser ones a loss (#276)", () => {
		const limited = (...limits: object[]) => ({
			generic: "create",
			repository: "Users",
			limits,
		});
		const minute = { max: 5, per: "subject", window: { minutes: 1 } };
		const day = { max: 50, per: "subject", window: { days: 1 } };
		const pair = { ...day, per: ["subject", "input.name"] };
		expect(lost(limited(minute), limited())).toEqual([
			"limit: Edit per subject, 5 in 60 s",
		]);
		expect(lost(limited(minute, day), limited(minute))).toEqual([
			"limit: Edit per subject (2), 50 in 86400 s",
		]);
		expect(lost(limited(pair), limited({ ...pair, max: 51 }))).toEqual([
			"limit: Edit per input.name and subject, 50 in 86400 s",
		]);
		expect(lost(limited(pair), limited({ ...pair, max: 49 }))).toEqual([]);
	});

	for (const generic of [
		"login",
		"refresh",
		"emailLinkFinish",
		"oauthCallback",
	]) {
		test(`a token of ${generic} that lives longer is a loss (#468)`, () => {
			const token = (expiresIn: number, refresh?: number) =>
				standard(generic, {
					token: {
						secret: { env: "JWT_SECRET" },
						expiresIn,
						...(refresh === undefined
							? {}
							: { refresh: { expiresIn: refresh } }),
					},
				});
			expect(lost(token(900, 60), token(901, 61))).toEqual([
				"session: Edit gives a token of 900 s at most",
				"session: Edit gives a refresh token of 60 s at most",
			]);
			expect(lost(token(900, 60), token(600, 30))).toEqual([]);
			expect(lost(token(900, 60), token(900))).toEqual([]);
		});
	}

	const HARMLESS: [what: string, before: unknown[], after: unknown[]][] = [
		[
			"cases in another order",
			[POST, cases({ a: [RETURN], b: [ME, RETURN] }), OWNED],
			[POST, cases({ b: [ME, RETURN], a: [RETURN] }), OWNED],
		],
		[
			"a new case with the check of default",
			[POST, cases({ a: [] })],
			[POST, cases({ a: [], b: [OWNED] })],
		],
		[
			"a case removed in favour of the same default",
			[POST, cases({ a: [OWNED] })],
			[POST, cases({})],
		],
		[
			"a new case where default checks nothing",
			[POST, cases({ a: [OWNED] }, { default: [] })],
			[POST, cases({ a: [OWNED], b: [] }, { default: [] })],
		],
		[
			"a find the check does not read",
			[POST, OWNED],
			[POST, { find: "tags.findMany", args: [], as: "tags" }, OWNED],
		],
		[
			"a run the check does not read",
			[POST, CHECKED, ALLOWED],
			[
				POST,
				CHECKED,
				{
					run: "slugify",
					fn: { import: "../handlers/slug#slugify" },
					args: ["$input.title"],
					as: "slug",
				},
				ALLOWED,
			],
		],
		[
			"another label of a run",
			[POST, { ...CHECKED, args: ["$post.id"] }, OWNED],
			[POST, { ...CHECKED, run: "check", args: ["$post.id"] }, OWNED],
		],
	];
	for (const [what, before, after] of HARMLESS) {
		test(`${what} loses nothing (#468)`, () => {
			expect(lost(steps(...before), steps(...after))).toEqual([]);
		});
	}

	test("where the caller comes from, and idempotent, are guarantees (#468)", () => {
		const access = (from: string) => ({
			access: { context: { userId: from } },
		});
		expect(lost(access("subject"), access("claims.x"))).toEqual([
			"access: Edit takes userId from subject",
		]);
		expect(lost({ idempotent: true }, {})).toEqual(["idempotent: Edit"]);
	});

	test("a 409 of the core, or of an exception that is inherited, is a guarantee (#468)", () => {
		const guard = (error: unknown) =>
			steps({ ensure: "false", value: "$taken", error });
		for (const error of [
			{ core: "UseCaseEntityConflict" },
			"UseCaseEntityConflict",
		]) {
			expect(lost(guard(error), steps())).toEqual([
				"409: Edit ensures false $taken, UseCaseEntityConflict",
			]);
		}
		// An output that gives it another status: it was no 409.
		expect(
			lost(guard("UseCaseEntityConflict"), steps(), {
				outputs: {
					Api: { statuses: { UseCaseEntityConflict: 422 }, pipe: [] },
				},
			}),
		).toEqual([]);
		const of = (useCase: object) => ({
			spec: { version: 1, useCases: { Edit: useCase } } as unknown as Spec,
			extended: {
				base: {
					spec: {
						version: 1,
						exceptions: { Taken: { layer: "use-case", status: 409 } },
					} as unknown as Spec,
				} as never,
			},
		});
		expect(guaranteesOf(of(guard("Taken")), of(steps())).lost).toEqual([
			"409: Edit ensures false $taken, Taken",
		]);
	});

	test("the issuer and the auth of an output are guarantees (#468)", async () => {
		const { client } = await project();
		const auth = "/outputs/Api/pipe/0/options/auth";
		const lostBy = async (path: string) =>
			(
				await client.call("afora_spec_upsert", {
					ops: [{ op: "remove", path }],
				})
			).data;
		expect(await lostBy(`${auth}/jwt/issuer`)).toMatchObject({
			written: false,
			guarantees: {
				lost: ['access: Api reads callers with jwt.issuer = "ticketing"'],
			},
		});
		const { lost: all } = guaranteesOf(
			{
				spec: {
					version: 1,
					outputs: {
						Api: {
							pipe: [
								{ sink: "hono", options: { auth: { jwt: { issuer: "a" } } } },
							],
						},
					},
				} as unknown as Spec,
				extended: {},
			},
			{
				spec: {
					version: 1,
					outputs: { Api: { pipe: [{ sink: "hono" }] } },
				} as unknown as Spec,
				extended: {},
			},
		);
		expect(all).toEqual(['access: Api reads callers with jwt.issuer = "a"']);
	});

	test("what a team keeps from each role is a guarantee (#643)", () => {
		const crew = (change: object) => ({
			spec: {
				version: 1,
				teams: {
					Crew: {
						teams: "Spaces",
						members: "Members",
						accounts: "People",
						context: "spaceId",
						roles: { boss: ["write", "manage"], reader: [] },
						owner: "boss",
						manage: "manage",
						...change,
					},
				},
			} as unknown as Spec,
			extended: {},
		});
		const { added } = guaranteesOf(undefined, crew({}));
		expect(added).toEqual([
			"team: Crew always has a member with the role boss",
			"team: Crew is managed with manage",
			"team: Crew keeps write from the role reader",
			"team: Crew keeps manage from the role reader",
		]);
		const wider = crew({
			roles: { boss: ["write", "manage"], reader: ["manage"] },
		});
		expect(guaranteesOf(crew({}), wider).lost).toEqual([
			"team: Crew keeps manage from the role reader",
		]);
		expect(guaranteesOf(wider, crew({})).lost).toEqual([]);
		expect(guaranteesOf(crew({ keys: "Keys" }), crew({})).lost).toEqual([
			"team: Crew ends the keys of who leaves it, in Keys",
		]);
		const listed = crew({ invitations: "Invitations", verified: "proven" });
		expect(guaranteesOf(listed, crew({})).lost).toEqual([
			"team: Crew shows invitations to an email proven in proven",
		]);
	});

	test("the tenant, the versions and the parents a repository keeps are guarantees (#468)", () => {
		const { added } = guaranteesOf(undefined, {
			spec: {
				version: 1,
				entities: { Post: { fields: { title: "text" }, versioned: true } },
				repositories: {
					Posts: {
						entity: "Post",
						scope: { key: "projectId", context: "projectId" },
						parents: { blogId: { repository: "Blogs", onDelete: "restrict" } },
					},
				},
				outputs: { Api: { access: { required: true }, pipe: [] } },
			} as unknown as Spec,
			extended: {},
		});
		expect(added).toEqual([
			"access: Api requires one of every operation",
			"tenant: Posts by projectId = projectId",
			"409: Post is versioned",
			"409: Posts.blogId keeps its parent",
		]);
	});
});

describe("afora_spec_read with about", () => {
	test("gives a declaration with what it refers to, and the names of the rest (#468)", async () => {
		const { client } = await project();
		const { data } = await client.call("afora_spec_read", {
			about: "BuyTicket",
		});
		expect(Object.keys(data.spec.useCases)).toEqual(["BuyTicket"]);
		expect(Object.keys(data.spec.repositories)).toEqual(["Events", "Tickets"]);
		expect(data.names).toContain("Event");
		expect(JSON.stringify(data).length / 4).toBeLessThan(400);
		const event = await client.call("afora_spec_read", { about: "Event" });
		expect(JSON.stringify(event.data).length / 4).toBeLessThan(300);
	});

	test("a slice validates put back into an empty spec with its references (#468)", async () => {
		const { client, onDisk } = await project();
		const names = ["entities", "repositories", "useCases", "commands"].flatMap(
			(key) => Object.keys(onDisk()[key]),
		);
		for (const about of names) {
			const whole: Record<string, object> = {};
			const asked = new Set<string>();
			const read = async (name: string): Promise<void> => {
				if (asked.has(name)) return;
				asked.add(name);
				const { data } = await client.call("afora_spec_read", { about: name });
				for (const [key, value] of Object.entries(data.spec)) {
					whole[key] =
						typeof value === "object"
							? { ...whole[key], ...value }
							: (value as object);
				}
				for (const next of data.names ?? []) await read(next);
			};
			await read(about);
			const issues = validateSpec({ version: 1, ...whole }, {}, HONO);
			expect({ about, issues }).toEqual({ about, issues: [] });
		}
	});

	test("one answer alone lacks only what it names (#468)", async () => {
		const { client, onDisk } = await project();
		let whole = 0;
		for (const about of Object.keys(onDisk().useCases)) {
			const { data } = await client.call("afora_spec_read", { about });
			const issues = validateSpec({ version: 1, ...data.spec }, {}, HONO);
			if (issues.length === 0) whole++;
			// Never a mistake in what is given: a name that is not there.
			for (const { message } of issues) {
				const lacks = (data.names ?? []).some((name: string) =>
					message.includes(`"${name}"`),
				);
				expect({ about, message, lacks }).toEqual({
					about,
					message,
					lacks: true,
				});
			}
			if (data.names === undefined) expect(issues).toEqual([]);
		}
		expect(whole).toBeLessThan(Object.keys(onDisk().useCases).length);
	});

	test("a spec no declaration can be read of is an error that says why (#468)", async () => {
		const { client } = await project({ version: 1, blueprints: 5 });
		const { isError, data } = await client.call("afora_spec_read", {
			about: "B",
		});
		expect(isError).toBe(true);
		expect(data).toContain("The spec cannot be read: ");
	});

	test("says what the file leaves out, and the issues of what it gives (#468)", async () => {
		const { client } = await project({
			version: 1,
			entities: {
				Post: { fields: { title: "text" } },
				Other: { fields: { x: "nothing" } },
			},
			repositories: { Posts: { entity: "Post" } },
			useCases: { CreatePost: { generic: "create", repository: "Posts" } },
		});
		const posts = await client.call("afora_spec_read", { about: "Posts" });
		expect(posts.data.spec.repositories.Posts.actions).toEqual(["create"]);
		expect(posts.data.derived).toEqual(["repositories.Posts.actions"]);
		expect(posts.data.issues).toBeUndefined();
		const other = await client.call("afora_spec_read", { about: "Other" });
		expect(other.data.issues.length).toBe(1);
	});

	test("an unknown name is an error with the closest ones (#468)", async () => {
		const { client } = await project();
		const { isError, data } = await client.call("afora_spec_read", {
			about: "Evnt",
		});
		expect(isError).toBe(true);
		expect(data).toContain('"Event"');
		for (const args of [{ about: 1 }, { about: "Event", derived: true }]) {
			expect((await client.call("afora_spec_read", args)).isError).toBe(true);
		}
	});
});

test("the line on a change points at about and ops (#468)", () => {
	expect(AGENT_STEPS.change).toContain("`about`");
	expect(AGENT_STEPS.change).toContain("`ops`");
});

test("SEC-82: a derive that fills a key register keeps from its caller is a guarantee lost", () => {
	const of = (derive?: Record<string, string>, options: object = {}) => ({
		spec: {
			version: 1,
			name: "app",
			output: { dir: "src/domain" },
			entities: {
				User: {
					fields: { team: "string", tenant: "string?" },
					plugins: ["authenticatable"],
					...(derive === undefined ? {} : { derive }),
				},
			},
			repositories: { Users: { entity: "User" } },
			useCases: {
				Register: {
					generic: "register",
					repository: "Users",
					options: { omit: ["tenant"], ...options },
				},
			},
		} as never,
		extended: {},
	});
	const line = "access: Register keeps tenant from its caller";
	expect(guaranteesOf(of(), of({ tenant: "team" }))).toEqual({
		lost: [line],
		added: [],
	});
	expect(
		guaranteesOf(
			of(),
			of({ tenant: "team" }, { omit: [], values: { tenant: "a" } }),
		),
	).toEqual({ lost: [], added: [] });
});
