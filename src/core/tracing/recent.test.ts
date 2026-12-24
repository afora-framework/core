import { describe, expect, test } from "bun:test";
import {
	applicationOf,
	blueprintOf,
	commandOf,
	entityOf,
	InvalidTraceDeclaration,
	inMemoryProvider,
	repositoryOf,
	useCaseOf,
} from "../../index";
import { type RecentRequest, recentTracer } from "./recent";

const SECRET = "hunter2-secret";
class Post extends entityOf(
	blueprintOf((ctx) => ({ title: ctx.string, secret: ctx.string })),
	{ sensitive: ["secret"] },
) {}
const Posts = repositoryOf({ entity: Post, actions: ["create", "count"] });
class Publish extends useCaseOf({
	name: "Publish",
	blueprint: blueprintOf((ctx) => ({ title: ctx.string, secret: ctx.string })),
	response: blueprintOf((ctx) => ({ count: ctx.integer })),
	dependencies: { posts: Posts },
	steps: [
		{ when: { eq: ["$input.title", "x"] }, find: "posts.count", as: "review" },
		{
			create: "posts",
			value: { title: "$input.title", secret: "$input.secret" },
			as: "post",
		},
		{ run: "check", fn: check, args: ["$input.title"] },
		{ find: "posts.count", as: "count" },
		{ return: { count: "$count" } },
	],
}) {}
function check(title: unknown) {
	if (title === "bad") throw new Error(`refused ${title}`);
}

/** The text without how long each span took. */
const timeless = (request: RecentRequest | undefined) =>
	String(request).replace(/ +\d+ms/g, " <ms>");

const appWith = (trace: ReturnType<typeof recentTracer>) =>
	applicationOf({
		name: "blog",
		entities: { Post },
		repositories: { Posts },
		useCases: { Publish },
		commands: {
			Posts: commandOf({ name: "Posts", useCases: { publish: Publish } }),
		},
		provider: inMemoryProvider(),
		trace,
	});

describe("recentTracer", () => {
	test("gives a request as text: layer, name, outcome, duration and where it failed (#490)", async () => {
		const tracer = recentTracer();
		const app = appWith(tracer);
		await app.commands.Posts.run("publish", { title: "Hi", secret: SECRET });
		expect(timeless(tracer.requests[0])).toBe(
			[
				"command Posts.publish            ok <ms>",
				"└─ use-case Publish              ok <ms>",
				"   ├─ step review (find)         skipped",
				"   ├─ step post (create)         ok <ms>",
				"   │  └─ repository Post.create  ok <ms>",
				"   ├─ step check (run)           ok <ms>",
				"   ├─ step count (find)          ok <ms>",
				"   │  └─ repository Post.count   ok <ms>",
				"   └─ step return                ok <ms>",
			].join("\n"),
		);
		await expect(
			app.commands.Posts.run("publish", { title: "bad", secret: SECRET }),
		).rejects.toThrow();
		const failed = timeless(tracer.requests[1]);
		expect(failed).toMatch(
			/└─ step check \(run\) +error <ms> {2}UnexpectedError \(use-case\)$/,
		);
		for (const value of [SECRET, "Hi", "bad"]) {
			expect(tracer.requests.join("\n")).not.toContain(value);
		}
	});

	test("keeps the last requests, up to a limit, and the first spans of each (#490)", () => {
		const ended: string[] = [];
		const tracer = recentTracer({
			limit: 2,
			maxSpans: 2,
			onRequest: ({ name }) => {
				ended.push(name);
				throw new Error("ignored");
			},
		});
		for (const name of ["a", "b", "c"]) {
			const root = tracer.startSpan(name, {}, undefined);
			const left = [1, 2, 3].map(() => tracer.startSpan("child", {}, root));
			tracer.startSpan("grandchild", {}, left[2]).end("ok", {});
			for (const span of left) span.end("ok", {});
			root.end("ok", {});
			root.end("error", {});
		}
		expect(ended).toEqual(["a", "b", "c"]);
		expect(tracer.requests.map(({ name }) => name)).toEqual(["b", "c"]);
		const [request] = tracer.requests;
		expect(request?.children).toHaveLength(1);
		expect(request?.dropped).toBe(3);
		expect(String(request)).toEndWith("\n(3 more spans)");
		tracer.clear();
		expect(tracer.requests).toEqual([]);
	});

	test("shows what is running, and no control character of a name (#490)", () => {
		const tracer = recentTracer();
		tracer.startSpan("a\n\u001b[31mb", {}, undefined);
		expect(String(tracer.requests[0])).toBe("a??[31mb  running");
		// Right to left, zero width, and the separators of lines and paragraphs.
		tracer.startSpan("a\u202eb\u200bc\u2028d\u2029e", {}, undefined);
		expect(String(tracer.requests[1])).toBe("a?b?c?d?e  running");
	});

	test("a limit out of its bounds is refused (#490)", () => {
		for (const options of [
			{ limit: 0 },
			{ limit: 1001 },
			{ maxSpans: 0.5 },
			{ maxSpans: 10_001 },
		]) {
			expect(() => recentTracer(options)).toThrow(InvalidTraceDeclaration);
		}
	});

	test("afora dev --trace prints a job under its delivery (#490)", async () => {
		const script = `
			import { applicationOf, blueprintOf, inMemoryProvider, useCaseOf } from "./src/index.ts";
			import { deliveriesOf, Delivery } from "./src/experimental.ts";
			const Empty = blueprintOf(() => ({}));
			class Ping extends useCaseOf({ name: "Ping", blueprint: Empty, response: Empty }) {
				async execute() { return {}; }
			}
			const Deliveries = deliveriesOf();
			const App = applicationOf({
				name: "blog",
				provider: inMemoryProvider(),
				entities: { Delivery },
				repositories: { Deliveries },
				useCases: { Ping },
				delivery: { repository: Deliveries },
				jobs: { ping: { run: Ping } },
			});
			await App.jobs.ping.enqueue({});
			await App.deliveries.drain();
		`;
		const child = Bun.spawn([process.execPath, "-e", script], {
			cwd: new URL("../../..", import.meta.url).pathname,
			env: { ...process.env, NODE_ENV: "development", AFORA_DEV_TRACE: "1" },
			stdout: "ignore",
			stderr: "pipe",
		});
		const printed = (await new Response(child.stderr).text()).trim();
		expect(printed.replace(/ +\d+ms/g, "")).toBe(
			"delivery job ping  ok\n└─ use-case Ping   ok",
		);
	}, 30_000);

	test("afora dev --trace prints each request, and nothing in production (#490)", async () => {
		const script = `
			import { blueprintOf, useCaseOf } from "./src/index.ts";
			const Empty = blueprintOf(() => ({}));
			class Ping extends useCaseOf({ name: "Ping", blueprint: Empty, response: Empty }) {
				async execute() { return {}; }
			}
			await new Ping({}).execute();
		`;
		const printed = async (env: Readonly<Record<string, string>>) => {
			const { AFORA_DEV_TRACE: _, NODE_ENV: __, ...rest } = process.env;
			const child = Bun.spawn([process.execPath, "-e", script], {
				cwd: new URL("../../..", import.meta.url).pathname,
				env: { ...rest, ...env },
				stdout: "ignore",
				stderr: "pipe",
			});
			return (await new Response(child.stderr).text()).trim();
		};
		const dev = { AFORA_DEV_TRACE: "1" };
		expect(await printed(dev)).toMatch(/^use-case Ping {2}ok +\d+ms$/);
		expect(await printed({ ...dev, NODE_ENV: "production" })).toBe("");
		expect(await printed({})).toBe("");
	}, 30_000);
});
