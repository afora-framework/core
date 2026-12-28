import { afterEach, describe, expect, test } from "bun:test";
import {
	compileRoutes,
	type HttpRequest,
	type HttpResult,
	type OperationDescriptor,
	sinkOf,
} from "../../adapters";
import {
	applicationOf,
	blueprintOf,
	commandOf,
	type useCaseOf as declareUseCase,
	type EventDefinition,
	ExceptionLayers,
	entityOf,
	eventOf,
	exceptionOf,
	type ITracer,
	inMemoryProvider,
	type MemorySpan,
	memoryTracer,
	outputOf,
	repositoryOf,
	resetApplication,
	serviceOf,
	useCaseOf as useCaseByHand,
} from "../../index";
import type { StageContext } from "../output/types/output.interface";
import { RUNNERS } from "../use-case/steps/steps.fixtures";

afterEach(() => resetApplication());

const SECRET = "hunter2-secret";

class Post extends entityOf(
	blueprintOf((ctx) => ({ title: ctx.string, secret: ctx.string })),
	{
		sensitive: ["secret"],
		onCreate: () => PostCreated,
	},
) {}
const handlers: { created: () => Promise<void> } = { created: async () => {} };
const PostCreated: EventDefinition = eventOf("post.created", Post, () =>
	handlers.created(),
);
const Posts = repositoryOf({
	entity: Post,
	actions: ["create", "findById", "count"],
});

interface MailClient {
	send(to: string): Promise<string>;
	quota(): number;
}
const Mail = serviceOf<MailClient>("mail");
const Ping = serviceOf<(value: string) => string>("ping");
const Seen = serviceOf<Map<string, string>>("seen");

/** With private state, which only the instance itself can read, and frozen. */
class Mailer implements MailClient {
	readonly #sent: string[] = [];
	constructor() {
		Object.freeze(this);
	}
	async send(to: string) {
		if (to === "fail") throw new Error(`no mailbox ${to}`);
		this.#sent.push(to);
		return `${this.quota()}`;
	}
	quota() {
		return 10 - this.#sent.length;
	}
}

const PostRefused = exceptionOf({
	layer: ExceptionLayers.UseCase,
	name: "PostRefused",
	message: "No.",
});

const Input = blueprintOf((ctx) => ({
	title: ctx.string,
	secret: ctx.string,
	review: ctx.optional.boolean,
}));
const Count = blueprintOf((ctx) => ({ count: ctx.integer }));

/** Each span as a line, indented under its parent, in the order they started. */
function treeOf(spans: readonly MemorySpan[]): string[] {
	const lines: string[] = [];
	const add = (parent: MemorySpan | undefined, depth: number) => {
		for (const span of spans.filter((found) => found.parent === parent)) {
			lines.push(
				`${"  ".repeat(depth)}${span.name} ${String(span.attributes["afora.outcome"])}`,
			);
			add(span, depth + 1);
		}
	};
	add(undefined, 0);
	return lines;
}

/** An application that serves `UseCase` on `POST /posts/{title}`, and how to call it. */
function served(
	UseCase: ReturnType<typeof declareUseCase>,
	tracer: ITracer | undefined,
	more: { readonly useCases?: object; readonly entities?: object } = {},
) {
	const Publish = UseCase as never;
	let operations: readonly OperationDescriptor[] = [];
	let context: StageContext | undefined;
	const sink = sinkOf({
		name: "test",
		build(given, _options, stage) {
			operations = given;
			context = stage;
			return given;
		},
	});
	const commands = {
		Posts: commandOf({ name: "Posts", useCases: { publish: Publish } }),
	};
	const app = applicationOf({
		name: "blog",
		entities: { Post, ...more.entities },
		repositories: { Posts },
		useCases: { Publish, ...more.useCases },
		commands,
		exceptions: { PostRefused },
		provider: inMemoryProvider(),
		services: {
			mail: () => new Mailer(),
			ping: () => (value: string) => value,
			seen: () => new Map(),
		},
		outputs: {
			Api: outputOf({
				name: "Api",
				commands: Object.values(commands) as never,
				pipe: [sink()],
			}),
		},
		...(tracer ? { trace: tracer } : {}),
	} as never) as unknown as {
		outputs: { Api: { build(): unknown } };
	};
	app.outputs.Api.build();
	const post = (body: unknown, text = JSON.stringify(body)) => {
		const [route] = compileRoutes(operations, {}, context as StageContext, {
			source: "test",
		}).routes;
		const request: HttpRequest = {
			header: (name: string) =>
				name === "content-type" ? "application/json" : undefined,
			query: () => ({}),
			param: () => undefined,
			text: async () => text,
			native: undefined,
		} as never;
		return (
			route as { handle(request: HttpRequest): Promise<HttpResult> }
		).handle(request);
	};
	return { post, operation: () => operations[0] as OperationDescriptor };
}

const settings = {
	name: "Publish",
	blueprint: Input,
	response: Count,
	dependencies: { posts: Posts, mail: Mail },
	errors: [PostRefused],
	route: { method: "post", path: "/posts" },
} as const;

/** The same use case, written by hand. */
class ByHand extends useCaseByHand(settings) {
	override async execute({
		posts = this.dependencies.posts,
		mail = this.dependencies.mail,
	} = {}) {
		await posts.create({ title: this.input.title, secret: this.input.secret });
		await mail.send(this.input.title);
		return { count: await posts.count() };
	}
}

const body = { title: "Hi", secret: SECRET };

describe.each(RUNNERS)("one trace per request, on %s", (_, runner) => {
	const useCaseOf = runner.useCaseOf as typeof declareUseCase;
	const steps = (extra: readonly object[] = []) =>
		useCaseOf({
			...settings,
			steps: [
				{
					when: { eq: ["$input.review", true] },
					find: "posts.findById",
					args: ["$input.title"],
					as: "review",
				},
				{
					create: "posts",
					value: { title: "$input.title", secret: "$input.secret" },
					as: "post",
				},
				...extra,
				{ find: "posts.count", as: "count" },
				{ return: { count: "$count" } },
			],
		} as never) as never;

	test("a request to a use case of steps is one tree, from the output to the repository (#490)", async () => {
		const tracer = memoryTracer();
		const { post } = served(steps(), tracer);
		expect((await post(body)).status).toBe(200);
		expect(treeOf(tracer.spans)).toEqual([
			"output Api POST /posts ok",
			"  command Posts.publish ok",
			"    use-case Publish ok",
			"      step review (find) skipped",
			"      step post (create) ok",
			"        repository Post.create ok",
			"      step count (find) ok",
			"        repository Post.count ok",
			"      step return ok",
			"    event post.created ok",
		]);
		expect(tracer.spans[0]?.attributes).toEqual({
			"afora.output": "Api",
			"afora.command": "Posts.publish",
			"afora.operation": "publish",
			"http.request.method": "POST",
			"http.route": "/posts",
			"afora.outcome": "ok",
		});
		expect(tracer.spans[4]?.attributes).toEqual({
			"afora.step": "post",
			"afora.step.kind": "create",
			"afora.step.position": "1",
			"afora.use_case": "Publish",
			"afora.outcome": "ok",
		});
	});

	test("a failed step is named, and the ones after it or after a return are not there (#490)", async () => {
		const tracer = memoryTracer();
		const failing = served(
			steps([{ ensure: "absent", value: "$post", error: PostRefused }]),
			tracer,
		);
		expect((await failing.post(body)).status).toBe(422);
		expect(treeOf(tracer.spans)).toEqual([
			"output Api POST /posts error",
			"  command Posts.publish error",
			"    use-case Publish error",
			"      step review (find) skipped",
			"      step post (create) ok",
			"        repository Post.create ok",
			"      step PostRefused (ensure) error",
		]);
		expect(tracer.spans.at(-1)?.attributes).toMatchObject({
			"afora.exception.layer": "use-case",
			"afora.exception.name": "PostRefused",
		});

		tracer.clear();
		const early = served(
			steps([{ when: { eq: ["$input.title", "Hi"] }, return: { count: 0 } }]),
			tracer,
		);
		expect((await early.post(body)).body).toBe('{"count":0}');
		expect(tracer.spans.map(({ name }) => name).slice(-2)).toEqual([
			"step return",
			"event post.created",
		]);
	});

	test("the steps of an each, of a cases and of a use case it calls nest in it (#490)", async () => {
		const Child = useCaseOf({
			name: "Child",
			blueprint: blueprintOf((ctx) => ({ title: ctx.string })),
			response: Count,
			dependencies: { posts: Posts },
			steps: [
				{ find: "posts.count", as: "count" },
				{ return: { count: "$count" } },
			],
		} as never);
		const tracer = memoryTracer();
		const app = served(
			useCaseOf({
				...settings,
				dependencies: { posts: Posts, child: Child },
				steps: [
					{ run: "titles", fn: () => ["a", "b"], as: "titles" },
					{
						each: "$titles",
						item: "title",
						steps: [{ call: "child", input: { title: "$title" } }],
					},
					{
						cases: "$input.review",
						absent: [{ find: "posts.count", retry: { times: 1, when: ["X"] } }],
					},
					{ return: { count: 0 } },
				],
			} as never) as never,
			tracer,
			{ useCases: { Child } },
		);
		expect((await app.post(body)).status).toBe(200);
		const child = [
			"        step child (call) ok",
			"          use-case Child ok",
			"            step count (find) ok",
			"              repository Post.count ok",
			"            step return ok",
		];
		expect(treeOf(tracer.spans)).toEqual([
			"output Api POST /posts ok",
			"  command Posts.publish ok",
			"    use-case Publish ok",
			"      step titles (run) ok",
			"      step $titles (each) ok",
			...child,
			...child,
			"      step $input.review (cases) ok",
			"        step posts.count (find) ok",
			"          repository Post.count ok",
			"      step return ok",
		]);
		expect(
			tracer.spans.find(({ name }) => name === "step posts.count (find)")
				?.attributes["afora.step.position"],
		).toBe("2/absent/0");
	});

	test("a change whose value is not there is skipped (#490)", async () => {
		const tracer = memoryTracer();
		class Draft extends entityOf(
			blueprintOf((ctx) => ({ title: ctx.string })),
			{ change: ["title"] },
		) {}
		const app = served(
			useCaseOf({
				...settings,
				dependencies: {},
				steps: [
					{ build: Draft, values: { title: "a" }, as: "draft" },
					{
						change: "$draft",
						key: "title",
						value: "$input.review",
						ifPresent: true,
					},
					{
						change: "$draft",
						key: "title",
						value: "$input.title",
						ifPresent: true,
					},
					{ return: { count: 0 } },
				],
			} as never) as never,
			tracer,
			{ entities: { Draft } },
		);
		expect((await app.post(body)).status).toBe(200);
		expect(treeOf(tracer.spans).slice(4, 6)).toEqual([
			"      step $draft.title (change) skipped",
			"      step $draft.title (change) ok",
		]);
	});

	test("a change of several keys is named by its keys (#357)", async () => {
		const tracer = memoryTracer();
		class Draft extends entityOf(
			blueprintOf((ctx) => ({ title: ctx.string, note: ctx.string })),
			{ change: ["title", "note"] },
		) {}
		const app = served(
			useCaseOf({
				...settings,
				dependencies: {},
				steps: [
					{ build: Draft, values: { title: "a", note: "b" }, as: "draft" },
					{ change: "$draft", from: "$input", keys: ["title"] },
					{
						change: "$draft",
						from: { title: "c", note: "d" },
						keys: ["title", "note"],
					},
					{ return: { count: 0 } },
				],
			} as never) as never,
			tracer,
			{ entities: { Draft } },
		);
		expect((await app.post(body)).status).toBe(200);
		expect(treeOf(tracer.spans).slice(4, 6)).toEqual([
			"      step $draft.title (change) ok",
			"      step $draft.title,note (change) ok",
		]);
	});

	test("whether a change was skipped is known from the step, and its value is read once (#490)", async () => {
		const tracer = memoryTracer();
		let reads = 0;
		class Draft extends entityOf(
			blueprintOf((ctx) => ({ title: ctx.string })),
			{ change: ["title"] },
		) {
			get next() {
				reads += 1;
				return reads === 1 ? "b" : undefined;
			}
		}
		const app = served(
			useCaseOf({
				...settings,
				dependencies: {},
				steps: [
					{ build: Draft, values: { title: "a" }, as: "draft" },
					{
						change: "$draft",
						key: "title",
						value: "$draft.next",
						ifPresent: true,
					},
					// The record is bound though the change is skipped.
					{
						change: "$draft",
						key: "title",
						value: "$input.review",
						ifPresent: true,
						as: "same",
					},
					{
						ensure: "equals",
						value: "$same.title",
						other: "b",
						error: PostRefused,
					},
					{ return: { count: 0 } },
				],
			} as never) as never,
			tracer,
			{ entities: { Draft } },
		);
		expect((await app.post(body)).status).toBe(200);
		expect(reads).toBe(1);
		expect(treeOf(tracer.spans).slice(4, 6)).toEqual([
			"      step $draft.title (change) ok",
			"      step same (change) skipped",
		]);
	});

	test("an error that catch maps to a declared one is not unexpected (#490)", async () => {
		const tracer = memoryTracer();
		const app = served(
			useCaseOf({
				...settings,
				dependencies: {},
				steps: [
					{
						run: "refuse",
						fn: () => {
							throw new TypeError(SECRET);
						},
						catch: { TypeError: PostRefused },
					},
					{ return: { count: 0 } },
				],
			} as never) as never,
			tracer,
		);
		await app.post(body);
		const failed = tracer.spans.filter(({ status }) => status === "error");
		expect(failed.map(({ name }) => name)).toEqual([
			"output Api POST /posts",
			"command Posts.publish",
			"use-case Publish",
			"step refuse (run)",
		]);
		for (const { attributes } of failed) {
			expect(attributes).toMatchObject({
				"afora.exception.name": "PostRefused",
				"afora.exception.layer": "use-case",
				"afora.exception.unexpected": false,
			});
		}
	});
});

describe("one trace per request", () => {
	test("a hand-written use case is traced at the same points, its services included (#490)", async () => {
		const tracer = memoryTracer();
		const { post } = served(ByHand as never, tracer);
		expect((await post(body)).status).toBe(200);
		expect(treeOf(tracer.spans)).toEqual([
			"output Api POST /posts ok",
			"  command Posts.publish ok",
			"    use-case Publish ok",
			"      repository Post.create ok",
			"      service mail.send ok",
			"      repository Post.count ok",
			"    event post.created ok",
		]);
		expect(tracer.spans[4]?.attributes).toEqual({
			"afora.service": "mail",
			"afora.method": "send",
			"afora.use_case": "Publish",
			"afora.outcome": "ok",
		});
		tracer.clear();
		expect((await post({ ...body, title: "fail" })).status).toBe(500);
		expect(
			tracer.spans.find(({ name }) => name === "service mail.send")?.attributes,
		).toMatchObject({
			"afora.outcome": "error",
			"afora.exception.layer": "service",
			"afora.exception.name": "UnexpectedError",
		});
	});

	test("a service keeps its behavior under a trace, and one of the runtime is given as it is (#490)", async () => {
		const found: unknown[] = [];
		class Reads extends useCaseByHand({
			...settings,
			dependencies: { mail: Mail, ping: Ping, seen: Seen },
		}) {
			override async execute({
				mail = this.dependencies.mail,
				ping = this.dependencies.ping,
				seen = this.dependencies.seen,
			} = {}) {
				const { send } = mail;
				found.push(mail instanceof Mailer, send === mail.send);
				found.push(await mail.send("a"), mail.quota(), ping("pong"));
				found.push(seen.set("a", "b").size, seen instanceof Map);
				return { count: 0 };
			}
		}
		const tracer = memoryTracer();
		const { post } = served(Reads as never, tracer);
		expect((await post(body)).status).toBe(200);
		expect(found).toEqual([true, true, "9", 9, "pong", 1, true]);
		expect(tracer.spans.slice(3).map(({ name }) => name)).toEqual([
			"service mail.send",
			"service mail.quota",
			"service ping",
		]);
	});

	/** Runs `use` over the client `mail`, in a traced use case. */
	const using = async (
		client: object,
		use: (mail: never) => unknown,
		tracer: ITracer | undefined,
	) => {
		const Client = serviceOf<object>("client");
		class Uses extends useCaseByHand({
			...settings,
			name: "Uses",
			dependencies: { client: Client },
		}) {
			override async execute({ client = this.dependencies.client } = {}) {
				await use(client as never);
				return { count: 0 };
			}
		}
		const app = applicationOf({
			name: "blog",
			useCases: { Uses },
			exceptions: { PostRefused },
			services: { client: () => client },
			...(tracer === undefined ? {} : { trace: tracer }),
		} as never) as unknown as {
			useCases: {
				Uses: new (input: object) => { execute(): Promise<unknown> };
			};
		};
		await new app.useCases.Uses(body).execute();
	};

	test("a query that runs once it is awaited is not run by the trace (#490)", async () => {
		let ran = 0;
		/** As the queries of some database clients. */
		class Query extends Promise<string> {
			// biome-ignore lint/suspicious/noThenProperty: a lazy promise is the subject
			override then(...given: Parameters<Promise<string>["then"]>) {
				ran += 1;
				return Promise.resolve("rows").then(...given) as never;
			}
		}
		const own = Object.assign(Promise.resolve("a"), { cancel: () => "b" });
		const thenable = {
			// biome-ignore lint/suspicious/noThenProperty: a lazy thenable is the subject
			then: () => {
				ran += 1;
			},
		};
		const client = {
			query: () => new Query(() => {}),
			own: () => own,
			thenable: () => thenable,
		};
		const tracer = memoryTracer();
		await using(
			client,
			async (given: typeof client) => {
				given.query();
				given.thenable();
				expect(ran).toBe(0);
				expect(given.own()).toBe(own);
				expect(tracer.spans.slice(-3).map(({ status }) => status)).toEqual([
					"ok",
					"ok",
					"ok",
				]);
				expect(await given.query()).toBe("rows");
				expect(ran).toBe(1);
			},
			tracer,
		);
	});

	test("a rejection nobody handles is reported, with a trace as without one (#490)", async () => {
		// In a process of its own: the test runner fails on such a rejection.
		const script = `
			import { memoryTracer } from "./src/index.ts";
			import { serviceTrace } from "./src/core/use-case/service-trace.ts";
			process.on("unhandledRejection", ({ message }) => console.log(message));
			const client = { send: async (to) => { throw new Error(to); } };
			const tracer = process.argv.includes("traced") ? memoryTracer() : undefined;
			const span = tracer?.startSpan("use-case Uses", {}, undefined);
			const mail = serviceTrace.view(client, "mail", "Uses", () => ({ tracer, span }));
			mail.send("forgotten");
			await mail.send("handled").catch(() => {});
			await Bun.sleep(5);
			console.log(tracer?.spans.slice(1).map(({ status }) => status).join() ?? "none");
		`;
		const outputOf = async (...args: string[]) => {
			const child = Bun.spawn([process.execPath, "-e", script, ...args], {
				cwd: new URL("../../..", import.meta.url).pathname,
				stdout: "pipe",
				stderr: "inherit",
			});
			return (await new Response(child.stdout).text()).trim().split("\n");
		};
		expect(await outputOf()).toEqual(["forgotten", "none"]);
		expect(await outputOf("traced")).toEqual(["forgotten", "error,error"]);
	}, 30_000);

	test("the handler of an event has a span, which fails with it (#490)", async () => {
		const tracer = memoryTracer();
		const { post } = served(ByHand as never, tracer);
		handlers.created = async () => {
			throw new PostRefused({ source: "handler" });
		};
		try {
			await post(body);
		} finally {
			handlers.created = async () => {};
		}
		const event = tracer.spans.find(
			({ name }) => name === "event post.created",
		);
		expect(event?.status).toBe("error");
		expect(event?.parent?.name).toBe("command Posts.publish");
		expect(event?.attributes["afora.exception.name"]).toBe("PostRefused");
	});

	test("a request the output refuses has its span, with the name of the problem (#490)", async () => {
		const tracer = memoryTracer();
		const { post } = served(ByHand as never, tracer);
		expect((await post(undefined, `{"${SECRET}`)).status).toBe(400);
		expect((await post({ title: 1 })).status).toBe(400);
		expect(
			tracer.spans.map(({ name, attributes }) => [
				name,
				attributes["afora.exception.name"],
			]),
		).toEqual([
			["output Api POST /posts", "InvalidRequestBody"],
			["output Api POST /posts", "InvalidPropertyValue"],
			["command Posts.publish", "InvalidPropertyValue"],
		]);
	});

	test("a sink that is not HTTP has the span of the output, access check included (#490)", async () => {
		const tracer = memoryTracer();
		const { operation } = served(ByHand as never, tracer);
		await operation().invoke(body);
		expect(treeOf(tracer.spans).slice(0, 3)).toEqual([
			"output Api Posts.publish ok",
			"  command Posts.publish ok",
			"    use-case Publish ok",
		]);
		tracer.clear();
		class Closed extends useCaseByHand({ ...settings, access: {} }) {
			override async execute() {
				return { count: 0 };
			}
		}
		await expect(
			served(Closed as never, tracer)
				.operation()
				.invoke(body),
		).rejects.toThrow();
		expect(treeOf(tracer.spans)).toEqual(["output Api Posts.publish error"]);
	});

	test("no value is in a span, and a tracer that throws breaks no request (#490)", async () => {
		const tracer = memoryTracer();
		const { post } = served(ByHand as never, tracer);
		await post(body);
		await post({ ...body, title: "fail" });
		const text = JSON.stringify(
			tracer.spans.map(({ name, attributes }) => [name, attributes]),
		);
		for (const value of [SECRET, "Hi", "no mailbox"]) {
			expect(text).not.toContain(value);
		}
		const broken = served(ByHand as never, {
			startSpan() {
				throw new Error("no spans today");
			},
		});
		expect((await broken.post(body)).status).toBe(200);
	});

	test("without a trace a service is the value its factory made (#490)", async () => {
		const mailer = new Mailer();
		let read: unknown;
		class Reads extends useCaseByHand({
			...settings,
			dependencies: { mail: Mail },
		}) {
			override async execute({ mail = this.dependencies.mail } = {}) {
				read = mail;
				return { count: 0 };
			}
		}
		const app = applicationOf({
			name: "blog",
			useCases: { Publish: Reads },
			exceptions: { PostRefused },
			services: { mail: () => mailer },
		});
		await app.useCases.Publish.run(body);
		expect(read).toBe(mailer);
	});
});
