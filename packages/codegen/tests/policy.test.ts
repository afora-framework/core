import { afterAll, describe, expect, test } from "bun:test";
import { join } from "node:path";
import { Value } from "typebox/value";
import {
	catalog,
	compactSpec,
	ExtractionError,
	extractSpec,
	generate,
	normalizeSpec,
	type Spec,
	specSchema,
	validateSpec,
} from "../src";
import { BIOME, makeProject, removeProject, run } from "./project";

const projects: string[] = [];
afterAll(async () => {
	await Promise.all(projects.map(removeProject));
});

const REALTIME_TS = `export const published: { topic: string; event: unknown }[] = [];

export const hub = {
	publish(topic: string, event: unknown) {
		published.push({ topic, event });
	},
};

export const queue = { publish() {} };

export const audited: string[] = [];
export const onAudited = async (post: { title: string }) => {
	audited.push(post.title);
};
`;

const POLICY_TS = `import { eventPolicyOf } from "@afora/core";

export const audit = eventPolicyOf<{ readonly label?: string }>({
	name: "audit",
	handle: () => {},
});
`;

/** Posts publishes its events to the realtime hub; Drafts uses a policy of an external catalog. */
const live: Spec = {
	version: 1,
	name: "live",
	output: { dir: "src/domain" },
	provider: "inMemory",
	publishers: {
		realtime: { import: "../realtime#hub" },
		queue: { import: "../realtime#queue" },
	},
	entities: {
		Post: {
			fields: { title: "text" },
			events: {
				onCreate: [
					"published",
					{ name: "audited", handler: { import: "../realtime#onAudited" } },
				],
			},
		},
	},
	repositories: {
		PostStore: { entity: "Post", actions: ["findById", "create"] },
	},
	useCases: {
		Write: {
			input: { fields: { title: "text" } },
			response: { fields: { post: "Post" } },
			dependencies: { posts: "PostStore" },
			implementation: {
				steps: [
					{ build: "Post", values: { title: "$input.title" }, as: "post" },
					{ create: "posts", value: "$post", as: "saved" },
					{ return: { post: "$saved" } },
				],
			},
		},
	},
	commands: {
		Posts: {
			useCases: { write: "Write" },
			events: {
				policy: "publishEvents",
				options: { publisher: "realtime", topic: "posts/{id}" },
			},
		},
		Drafts: {
			useCases: { write: "Write" },
			events: {
				policy: "publishEvents",
				options: { publisher: "queue", topic: "drafts", handle: false },
			},
		},
	},
};

const IMPORTS = {
	"entities.Post.events.audited": "../realtime#onAudited",
	"publishers.realtime": "../realtime#hub",
	"publishers.queue": "../realtime#queue",
};

const canonical = (spec: Spec) => compactSpec(normalizeSpec(spec));

// biome-ignore lint/suspicious/noExplicitAny: a JSON draft the tests mutate freely
type Draft = any;
const edit = (change: (copy: Draft) => void): Spec => {
	const copy = JSON.parse(JSON.stringify(live));
	change(copy);
	return copy;
};
const codes = (spec: unknown, options = {}) =>
	validateSpec(spec, {}, options).map((i) => `${i.code}@${i.path.join(".")}`);

describe("event policies: validation", () => {
	test("the fixture is valid, fits the schema and the catalog lists publishEvents", () => {
		expect(validateSpec(live)).toEqual([]);
		expect(Value.Check(specSchema, live)).toBe(true);
		expect(catalog().policies).toEqual([
			{ name: "outboxEvents", builtin: true },
			{ name: "publishEvents", builtin: true },
		]);
	});

	const table: [string, (copy: Draft) => void, string][] = [
		[
			"unknown policy",
			(c) => (c.commands.Posts.events = { policy: "nope" }),
			"unknown_event_policy@commands.Posts.events.policy",
		],
		[
			"options rejected by the policy",
			(c) => (c.commands.Posts.events.options.topic = ""),
			"invalid_event_policy_options@commands.Posts.events.options",
		],
		[
			"options that are not an object",
			(c) => (c.commands.Posts.events.options = []),
			"invalid_event_policy_options@commands.Posts.events.options",
		],
		[
			"a publisher that is not declared",
			(c) => (c.commands.Posts.events.options.publisher = "elsewhere"),
			"unknown_publisher@commands.Posts.events.options.publisher",
		],
		[
			"an unknown key next to policy",
			(c) => (c.commands.Posts.events.extra = 1),
			"unknown_key@commands.Posts.events.extra",
		],
		[
			"onEventError with a policy",
			(c) => (c.commands.Posts.onEventError = { import: "../realtime#queue" }),
			"event_error_requires_after_commit@commands.Posts.onEventError",
		],
		[
			"entity events are an object of cycles",
			(c) => (c.entities.Post.events = { onSave: "x" }),
			"unknown_key@entities.Post.events.onSave",
		],
		[
			"an event name is an identifier",
			(c) => (c.entities.Post.events.onCreate = ["not ok"]),
			"invalid_event@entities.Post.events.onCreate.0",
		],
		[
			"a cycle lists at least one event",
			(c) => (c.entities.Post.events.onCreate = []),
			"invalid_events@entities.Post.events.onCreate",
		],
		[
			"an event handler is an import",
			(c) => (c.entities.Post.events.onCreate[1].handler = "x"),
			"invalid_import@entities.Post.events.onCreate.1.handler",
		],
		[
			"one name is one event",
			(c) => (c.entities.Post.events.onUpdate = "audited"),
			"event_conflict@entities.Post.events.onUpdate",
		],
		[
			"emits is an event list like a cycle",
			(c) => (c.entities.Post.events.emits = ["not ok"]),
			"invalid_event@entities.Post.events.emits.0",
		],
		[
			"a name in emits and a cycle is one event",
			(c) => (c.entities.Post.events.emits = ["audited"]),
			"event_conflict@entities.Post.events.emits.0",
		],
		[
			"records have no events",
			(c) => {
				c.records = {
					Tag: { fields: { label: "text" }, events: { onCreate: "x" } },
				};
			},
			"unknown_key@records.Tag.events",
		],
		[
			"the events object takes a name",
			(c) => (c.blueprints = { PostEvents: { fields: { a: "text" } } }),
			"name_collision@entities.Post.events",
		],
		[
			"publishers is an object",
			(c) => (c.publishers = []),
			"invalid_publishers@publishers",
		],
		[
			"a publisher is an import",
			(c) => (c.publishers.realtime = "hub"),
			"invalid_import@publishers.realtime",
		],
		[
			"a publisher key is an identifier",
			(c) => (c.publishers["not-ok"] = { import: "../realtime#hub" }),
			"invalid_name@publishers.not-ok",
		],
	];
	for (const [name, change, expected] of table) {
		test(name, () => {
			expect(codes(edit(change))).toContain(expected);
		});
	}

	test("a publisher may come from an extended spec", () => {
		const base: Spec = {
			version: 1,
			name: "base",
			publishers: { realtime: { import: "./realtime#hub" } },
		};
		const child = edit((c) => {
			c.extends = ["../base/afora.json"];
			delete c.publishers;
			c.commands.Drafts.events.options.publisher = "realtime";
		});
		expect(
			validateSpec(child, { "../base/afora.json": { spec: base } }),
		).toEqual([]);
	});

	test("a policy of an external catalog is checked by name and as JSON", () => {
		const external = edit((c) => {
			c.commands.Drafts.events = { policy: "audit", options: { label: "x" } };
		});
		expect(codes(external)).toContain(
			"unknown_event_policy@commands.Drafts.events.policy",
		);
		const policies = [
			{ name: "audit", module: "../policies", export: "audit" },
		];
		expect(validateSpec(external, {}, { policies })).toEqual([]);
		expect(
			codes(external, {
				policies: [{ name: "publishEvents", module: "x", export: "y" }],
			}),
		).toContain("invalid_policy_catalog@");
	});
});

describe("event policies: generation", () => {
	test("emits the events of an entity and its lifecycle options", () => {
		const files = generate(live);
		const entities = files.find((f) => f.path.endsWith("entities.ts"))
			?.contents as string;
		expect(entities).toContain(
			"onCreate: () => [PostEvents.published, PostEvents.audited]",
		);
		expect(entities).toContain("export const PostEvents: {");
		expect(entities).toContain('published: eventOf("published", Post)');
		expect(entities).toContain('audited: eventOf("audited", Post, onAudited)');
	});

	test("emits the policy call and the publishers of the application", () => {
		const files = generate(live);
		const commands = files.find((f) => f.path.endsWith("commands.ts"))
			?.contents as string;
		expect(commands).toContain("publishEvents");
		expect(commands).toContain('topic: "posts/{id}"');
		const app = files.find((f) => f.path.endsWith("application.ts"))
			?.contents as string;
		expect(app).toContain("publishers: {");
		expect(app).toContain('from "../realtime"');
	});

	test("an external policy is imported from its module", () => {
		const external = edit((c) => {
			c.commands.Drafts.events = { policy: "audit", options: { label: "x" } };
		});
		const files = generate(
			external,
			{},
			{
				policies: [{ name: "audit", module: "../policies", export: "audit" }],
			},
		);
		const commands = files.find((f) => f.path.endsWith("commands.ts"))
			?.contents as string;
		expect(commands).toContain('from "../policies"');
		expect(commands).toContain('audit({ label: "x" })');
	});
});

describe("event policies: an event an entity emits from its methods", () => {
	// biome-ignore lint/suspicious/noExplicitAny: the generated application is loaded dynamically
	type Any = any;
	const emitting = edit((c) => {
		c.entities.Post.events.emits = [
			"touched",
			{ name: "retitled", handler: { import: "../realtime#onAudited" } },
		];
	});
	const imports = {
		...IMPORTS,
		"entities.Post.events.retitled": "../realtime#onAudited",
	};

	test("an event in emits with a handler import validates and generates the binding (#201)", () => {
		expect(validateSpec(emitting)).toEqual([]);
		expect(Value.Check(specSchema, emitting)).toBe(true);
		const entities = generate(emitting).find((f) =>
			f.path.endsWith("entities.ts"),
		)?.contents as string;
		expect(entities).toContain('touched: eventOf("touched", Post)');
		expect(entities).toContain(
			'retitled: eventOf("retitled", Post, onAudited)',
		);
	});

	test("an event in emits with a handler round-trips through the application (#201)", async () => {
		const dir = await makeProject(generate(emitting), {
			"src/realtime.ts": REALTIME_TS,
			"src/policies.ts": POLICY_TS,
		});
		projects.push(dir);
		const domain = (await import(join(dir, "src/domain/index.ts"))) as Any;
		expect(domain.App.describe().entities.Post.events.emits).toEqual([
			{ name: "touched", handler: false },
			{ name: "retitled", handler: true },
		]);
		const extracted = extractSpec(domain.App, { imports });
		expect(canonical(extracted)).toEqual(canonical(emitting));
	});
});

describe("event policies: generated code", () => {
	test("clean for Biome and type-checks", async () => {
		const dir = await makeProject(generate(live), {
			"src/realtime.ts": REALTIME_TS,
		});
		projects.push(dir);
		await Bun.write(
			join(dir, "biome.json"),
			JSON.stringify({
				formatter: { indentStyle: "tab" },
				javascript: { formatter: { quoteStyle: "double" } },
				linter: { rules: { preset: "recommended" } },
				assist: { actions: { source: { organizeImports: "on" } } },
			}),
		);
		const biome = await run(
			dir,
			BIOME,
			"check",
			`--config-path=${dir}`,
			join(dir, "src/domain"),
		);
		expect(biome.output).not.toContain("error");
		expect(biome.code).toBe(0);
		const tsc = await run(dir, "bunx", "tsc", "--noEmit", "-p", dir);
		expect(tsc.output).toBe("");
		expect(tsc.code).toBe(0);
	}, 120_000);
});

describe("event policies: round trip", () => {
	// biome-ignore lint/suspicious/noExplicitAny: the generated application is loaded dynamically
	type Any = any;

	async function build(spec: Spec) {
		const dir = await makeProject(generate(spec), {
			"src/realtime.ts": REALTIME_TS,
			"src/policies.ts": POLICY_TS,
		});
		projects.push(dir);
		return {
			domain: (await import(join(dir, "src/domain/index.ts"))) as Any,
			realtime: (await import(join(dir, "src/realtime.ts"))) as Any,
		};
	}

	test("JSON -> generate -> run -> extract is equal", async () => {
		const { domain, realtime } = await build(live);
		const description = domain.App.describe();
		expect(description.commands.Posts.events).toEqual({
			kind: "policy",
			name: "publishEvents",
			options: { publisher: "realtime", topic: "posts/{id}" },
		});
		expect(Object.keys(description.publishers)).toEqual(["queue", "realtime"]);
		const out = await domain.App.commands.Posts.run("write", { title: "Hi" });
		const post = JSON.parse(JSON.stringify(out)).post;
		expect(post.title).toBe("Hi");
		expect(
			realtime.published.map((entry: Any) => [entry.topic, entry.event.name]),
		).toEqual([
			[`posts/${post.id}`, "published"],
			[`posts/${post.id}`, "audited"],
		]);
		expect(realtime.audited).toEqual(["Hi"]);
		expect(description.entities.Post.events).toEqual({
			onCreate: [
				{ name: "published", handler: false },
				{ name: "audited", handler: true },
			],
		});

		const extracted = extractSpec(domain.App, { imports: IMPORTS });
		expect(canonical(extracted)).toEqual(canonical(live));
	});

	test("an event handler and a publisher need an import mapping", async () => {
		const { domain } = await build(live);
		expect(() => extractSpec(domain.App)).toThrow(ExtractionError);
		expect(() => extractSpec(domain.App)).toThrow(
			'"entities.Post.events.audited"',
		);
		expect(() =>
			extractSpec(domain.App, {
				imports: { "entities.Post.events.audited": "../realtime#onAudited" },
			}),
		).toThrow('The publisher "queue"');
	});
});
