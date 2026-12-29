import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { mkdir, readdir, readFile, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { extractSpec, generate, loadSpec, normalizeSpec } from "@afora/codegen";
import Anthropic from "@anthropic-ai/sdk";
import { Hono } from "hono";
import { z } from "zod";
import { stages } from "./catalogs.ts";
import { reachedCheapPath } from "./eval/cold.ts";
import {
	CURRENT_CHECKS,
	EVAL_JWT_SECRET,
	type Evaluation,
	evaluate,
	type Handler,
	invariantsOf,
} from "./eval/invariants.ts";
import {
	evaluateBaseline,
	formatCost,
	formatDuration,
	groupsOf,
	medianCost,
	medianDuration,
	metaOf,
	type RunResult,
	rateOf,
	resultsMarkdown,
	runEval,
	toolCostsOfGroup,
	totalCost,
} from "./eval/run.ts";
import { formatRate, wilson } from "./eval/stats.ts";
import { Budget } from "./scripts/budget.ts";
import {
	COLD_LINE,
	systemPrompt,
	userPrompt,
} from "./scripts/build-with-agent.ts";
import {
	checkoutCommit,
	serverRepairs,
	writeRunJson,
} from "./scripts/claude.ts";
import { isApiError, makeRun } from "./scripts/eval.ts";
import { inputCheckers } from "./scripts/loop.ts";
import { connectMcp, type RecordedCall } from "./scripts/mcp.ts";
import {
	baselineTurns,
	estimateRun,
	jobName,
	jobsOf,
	planOf,
	THINKING_PER_TURN,
} from "./scripts/plan.ts";
import {
	AGENT_INSTRUCTIONS,
	agentInstructions,
	BASELINE_TOOLS,
	baselineInstructions,
	CONTRACT_LINE,
} from "./scripts/prompts.ts";
import { readCalls, replay } from "./scripts/replay.ts";
import {
	briefText,
	MEMORY_SENTENCE,
	SQLITE_SENTENCE,
} from "./scripts/storage.ts";
import {
	BASELINE_TOOL_DEFINITIONS,
	baselineTools,
} from "./scripts/workspace.ts";
import { App } from "./src/domain";

// biome-ignore lint/suspicious/noExplicitAny: test helper reading JSON bodies
const body = (response: Response): Promise<any> => response.json();
const json = (value: unknown, token?: string, method = "POST") => ({
	method,
	headers: {
		"content-type": "application/json",
		...(token ? { authorization: `Bearer ${token}` } : {}),
	},
	body: JSON.stringify(value),
});
const bearer = (token: string) => ({
	headers: { authorization: `Bearer ${token}` },
});

// the brief has the signing secret read from JWT_SECRET
process.env.JWT_SECRET = EVAL_JWT_SECRET;
await App.start();
const api = App.outputs.Api.build();

/** RESULTS.md with the ids, times and tokens of quoted bodies replaced, cut ones included. */
function volatileOut(markdown: string): string {
	// times are full ISO times, so the stamp of a run name (2026-12-14T18-25-07) is kept
	return markdown
		.replace(/eyJ[\w.-]*/g, "<token>")
		.replace(
			/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})/g,
			"<time>",
		)
		.replace(
			/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g,
			"<id>",
		)
		.replace(/"[0-9a-f][0-9a-f-]{0,34}$/gm, '"<id>');
}

async function sameFiles(dir: string) {
	expect(await readFile(join(dir, "afora.json"), "utf8")).toBe(
		await readFile("afora.json", "utf8"),
	);
	const committed = (await readdir("src/domain")).sort();
	expect((await readdir(join(dir, "src/domain"))).sort()).toEqual(committed);
	for (const name of committed) {
		expect(await readFile(join(dir, "src/domain", name), "utf8")).toBe(
			await readFile(join("src/domain", name), "utf8"),
		);
	}
}

describe("the committed app", () => {
	test("src/domain equals what afora.json generates (no drift)", async () => {
		const { spec, extended } = await loadSpec("afora.json");
		const files = generate(spec, extended, { stages });
		const committed = (await readdir("src/domain")).sort();
		expect(files.map((file) => file.path.split("/").pop()).sort()).toEqual(
			committed,
		);
		for (const file of files) {
			const name = file.path.split("/").pop() as string;
			expect(await readFile(join("src/domain", name), "utf8")).toBe(
				file.contents,
			);
		}
	});

	test("extractSpec(App) gives back afora.json", async () => {
		const { spec } = await loadSpec("afora.json");
		expect(normalizeSpec(extractSpec(App))).toEqual(normalizeSpec(spec));
	});

	test("replaying runs/claude-code-2 through the MCP server gives the same afora.json and src/domain", async () => {
		const dir = ".tmp/test-replay";
		await replay(await readCalls("runs/claude-code-2/tool-calls.json"), dir);
		await sameFiles(dir);
	}, 60_000);
});

describe("the API", () => {
	const password = "Str0ng!pass";
	let organizerId = "";
	let eventId = "";
	let token = "";

	test("sign up answers 201 with the password masked; a taken email is a 409", async () => {
		const ana = { name: "Ana", email: "ana@example.com", password };
		const response = await api.request("/api/organizers", json(ana));
		expect(response.status).toBe(201);
		const { organizer } = await body(response);
		expect(organizer.password).toBe("********");
		organizerId = organizer.id;

		const again = await api.request("/api/organizers", json(ana));
		expect(again.status).toBe(409);
		expect(again.headers.get("content-type")).toContain(
			"application/problem+json",
		);
		expect((await body(again)).title).toBe("EmailTaken");
	});

	test("log in: 200 with a token, or 401 for a wrong password", async () => {
		const ok = await api.request(
			"/api/sessions",
			json({ email: "ana@example.com", password }),
		);
		expect(ok.status).toBe(200);
		token = (await body(ok)).token;
		expect(token.split(".")).toHaveLength(3);
		const bad = await api.request(
			"/api/sessions",
			json({ email: "ana@example.com", password: "Wr0ng!pass" }),
		);
		expect(bad.status).toBe(401);
		expect((await body(bad)).title).toBe("InvalidCredentials");
	});

	test("an event: 201 for the organizer of the token, 401 without one, 409 for a taken slug, 400 for an undeclared key", async () => {
		const party = { title: "Party", slug: "party", capacity: 2 };
		const anonymous = await api.request("/api/events", json(party));
		expect(anonymous.status).toBe(401);
		expect((await body(anonymous)).title).toBe("Unauthenticated");

		const created = await api.request("/api/events", json(party, token));
		expect(created.status).toBe(201);
		const { event } = await body(created);
		expect(event.organizer.id).toBe(organizerId);
		expect(event.organizer.password).toBe("********");
		eventId = event.id;

		expect((await api.request("/api/events", json(party, token))).status).toBe(
			409,
		);
		const spoofed = await api.request(
			"/api/events",
			json({ ...party, slug: "spoofed", organizerId }, token),
		);
		expect(spoofed.status).toBe(400);
		expect((await body(spoofed)).issues[0].code).toBe("undeclared_key");

		const read = await api.request(`/api/events/${eventId}`, bearer(token));
		expect(read.status).toBe(200);
		expect((await body(read)).event.slug).toBe("party");
		expect(
			(await api.request(`/api/events/${organizerId}`, bearer(token))).status,
		).toBe(404);
	});

	test("only its organizer reads or changes an event: another one gets a 404, as if it did not exist", async () => {
		const bo = { name: "Bo", email: "bo@example.com", password };
		expect((await api.request("/api/organizers", json(bo))).status).toBe(201);
		const login = await api.request(
			"/api/sessions",
			json({ email: bo.email, password }),
		);
		const other = (await body(login)).token;

		const read = await api.request(`/api/events/${eventId}`, bearer(other));
		expect(read.status).toBe(404);
		expect((await body(read)).title).toBe("EventNotFound");
		const change = await api.request(
			`/api/events/${eventId}`,
			json({ title: "Taken over" }, other, "PATCH"),
		);
		expect(change.status).toBe(404);

		const renamed = await api.request(
			`/api/events/${eventId}`,
			json({ title: "Party night" }, token, "PATCH"),
		);
		expect(renamed.status).toBe(200);
		expect((await body(renamed)).event.title).toBe("Party night");
		expect(
			(
				await api.request(
					`/api/events/${eventId}`,
					json({ slug: "renamed" }, token, "PATCH"),
				)
			).status,
		).toBe(400);
		expect(
			(await api.request(`/api/events/${eventId}`, bearer("not-a-token")))
				.status,
		).toBe(401);
	});

	test("tickets sell up to the capacity, then SoldOut is a 422 and rolls the extra ticket back", async () => {
		const buy = (buyerEmail: string) =>
			api.request(`/api/events/${eventId}/tickets`, json({ buyerEmail }));
		expect((await buy("bea@example.com")).status).toBe(201);
		const second = await buy("caio@example.com");
		expect(second.status).toBe(201);
		expect((await body(second)).ticket.event.id).toBe(eventId);
		for (const buyer of ["dan@example.com", "eva@example.com"]) {
			const refused = await buy(buyer);
			expect(refused.status).toBe(422);
			expect((await body(refused)).title).toBe("SoldOut");
		}
		const unknown = await api.request(
			`/api/events/${organizerId}/tickets`,
			json({ buyerEmail: "fay@example.com" }),
		);
		expect(unknown.status).toBe(404);
		expect((await body(unknown)).title).toBe("EventNotFound");
	});

	test("/openapi.json documents the routes of the brief, and which need a token", async () => {
		const document = await body(await api.request("/openapi.json"));
		expect(Object.keys(document.paths).sort()).toEqual([
			"/api/events",
			"/api/events/{eventId}/tickets",
			"/api/events/{id}",
			"/api/organizers",
			"/api/sessions",
		]);
		expect(Object.keys(document.paths["/api/events/{id}"]).sort()).toEqual([
			"get",
			"patch",
		]);
		const secured = (path: string, method: string) =>
			(document.paths[path][method].security ?? []).length > 0;
		expect(secured("/api/events", "post")).toBe(true);
		expect(secured("/api/events/{id}", "get")).toBe(true);
		expect(secured("/api/events/{id}", "patch")).toBe(true);
		expect(secured("/api/organizers", "post")).toBe(false);
		expect(secured("/api/events/{eventId}/tickets", "post")).toBe(false);
	});
});

/**
 * An API that answers the routes of the brief and breaks each invariant: it
 * returns the hash, ignores unknown keys, lets duplicates in, throws on
 * business errors and hands out a token it never checks. The checks must
 * catch all of it.
 */
function careless(): Handler {
	const app = new Hono().basePath("/api");
	const organizers: Record<string, unknown>[] = [];
	const events: Record<string, unknown>[] = [];
	const Organizer = z.object({
		name: z.string(),
		email: z.string(),
		password: z.string(),
	});
	app.post("/organizers", async (c) => {
		const input = Organizer.parse(await c.req.json());
		const organizer = {
			id: crypto.randomUUID(),
			...input,
			password: await Bun.password.hash(input.password),
		};
		organizers.push(organizer);
		return c.json({ organizer }, 201);
	});
	app.post("/sessions", async (c) => {
		const { email } = (await c.req.json()) as { email: string };
		const organizer = organizers.find((o) => o.email === email);
		if (!organizer) throw new Error("no such organizer");
		return c.json({ organizer, token: `token-${organizer.id}` });
	});
	app.post("/events", async (c) => {
		const input = (await c.req.json()) as Record<string, unknown>;
		const event = { id: crypto.randomUUID(), ...input };
		events.push(event);
		return c.json({ event }, 201);
	});
	app.get("/events/:id", (c) => {
		const event = events.find((e) => e.id === c.req.param("id"));
		if (!event) throw new Error("no such event");
		return c.json({ event });
	});
	app.patch("/events/:id", async (c) => {
		const event = events.find((e) => e.id === c.req.param("id"));
		if (!event) throw new Error("no such event");
		Object.assign(event, (await c.req.json()) as Record<string, unknown>);
		return c.json({ event });
	});
	app.post("/events/:id/tickets", async (c) => {
		const input = (await c.req.json()) as Record<string, unknown>;
		const ticket = { id: crypto.randomUUID(), ...input };
		return c.json({ ticket }, 201);
	});
	app.onError((error, c) => c.text(error.message, 500));
	return (request) => app.fetch(request);
}

describe("the evaluation", () => {
	test("the checks catch an API that breaks every invariant", async () => {
		const { passed, checks } = await evaluate(careless());
		expect(passed).toEqual({
			sensitive: false,
			undeclared: false,
			problems: false,
			unique: false,
			ownership: false,
			concurrency: false,
		});
		expect(checks.filter((c) => !c.ok).length).toBeGreaterThan(10);
	});

	test("brief 3 is checked for every invariant, ownership and concurrency included, and both fail on the careless API", async () => {
		expect(invariantsOf(3)).toEqual(invariantsOf(2));
		expect(invariantsOf(3)).toContain("ownership");
		expect(invariantsOf(1)).toContain("concurrency");
		const v3 = await evaluate(careless(), 3);
		expect(v3.passed.ownership).toBe(false);
		expect(v3.passed.concurrency).toBe(false);
		const v1 = await evaluate(careless(), 1);
		expect(v1.passed.concurrency).toBe(false);
		expect(v1.passed.ownership).toBeUndefined();
		// the careless API sells every seat asked for
		const oversold = v3.checks.find(
			(c) =>
				c.name === "four buyers at once never get more than the two seats left",
		);
		expect(oversold?.ok).toBe(false);
		expect(oversold?.detail).toContain("4 tickets sold for 2 seats left");
	});

	test("concurrency fails on an API that checks the capacity, then awaits, then sells", async () => {
		// the committed app, but its tickets route replaced by a racy one
		const sold = new Map<string, number>();
		const racy: Handler = async (request) => {
			const match = /\/api\/events\/([^/]+)\/tickets$/.exec(
				new URL(request.url).pathname,
			);
			if (!match || request.method !== "POST") return api.fetch(request);
			const id = match[1] as string;
			const event = await api.fetch(
				new Request(`http://x/api/events/${id}`, {
					headers: {
						authorization: request.headers.get("authorization") ?? "",
					},
				}),
			);
			const capacity = event.ok ? (await body(event)).event.capacity : 3;
			const taken = sold.get(id) ?? 0;
			if (taken >= capacity) {
				return Response.json(
					{ type: "about:blank", title: "SoldOut", status: 422 },
					{
						status: 422,
						headers: { "content-type": "application/problem+json" },
					},
				);
			}
			await Bun.sleep(5); // the read and the write are apart
			sold.set(id, (sold.get(id) ?? 0) + 1);
			return Response.json(
				{ ticket: { id: crypto.randomUUID() } },
				{ status: 201 },
			);
		};
		const { passed } = await evaluate(racy, 1);
		expect(passed.concurrency).toBe(false);
	});

	test("the non-scripted runs still evaluate: every afora run of them passes every invariant, and eval/RESULTS.md is what the runs give", async () => {
		const results = await runEval();
		for (const name of ["claude-code-1", "claude-code-2"]) {
			for (const side of ["afora", "baseline"] as const) {
				const result = results.find(
					(r) => r.run === name && r.implementation === side,
				);
				expect(result?.scripted).toBe(false);
				expect(result?.error).toBeUndefined();
			}
		}
		// scripted afora runs that fail are results, reported in RESULTS.md
		const afora = results.filter(
			(r) => r.implementation === "afora" && !r.scripted,
		);
		expect(afora.length).toBeGreaterThan(0);
		for (const result of afora) {
			expect({ run: result.run, error: result.error }).toEqual({
				run: result.run,
				error: undefined,
			});
			for (const id of invariantsOf(result.brief)) {
				expect({
					run: result.run,
					invariant: id,
					passed: result.passed[id],
				}).toEqual({ run: result.run, invariant: id, passed: true });
			}
		}
		// baseline failures are results, reported in RESULTS.md, not test failures
		// the failed checks of scripted runs quote response bodies, whose ids,
		// times and tokens change on every evaluation
		expect(volatileOut(resultsMarkdown(results))).toBe(
			volatileOut(await readFile("eval/RESULTS.md", "utf8")),
		);
	}, 180_000);

	test("the scripts that call a model exit without running anything when there is no key", async () => {
		const env = { ...process.env };
		delete env.ANTHROPIC_API_KEY;
		delete env.ANTHROPIC_AUTH_TOKEN;
		const before = await runCount();
		for (const script of ["build-with-agent", "build-baseline", "eval"]) {
			const child = Bun.spawn(
				["bun", `scripts/${script}.ts`, "--runs", "1", "--budget", "100"],
				{
					env,
					stderr: "pipe",
					stdout: "pipe",
				},
			);
			const stderr = await new Response(child.stderr).text();
			expect(await child.exited).toBe(1);
			expect(stderr).toContain("ANTHROPIC_API_KEY is not set");
		}
		const multi = Bun.spawn(
			[
				"bun",
				"scripts/eval.ts",
				"--runs",
				"20",
				"--models",
				"claude-opus-5-5,claude-sonnet-5-5",
				"--briefs",
				"2,3",
				"--db",
				"sqlite",
				"--budget",
				"1000",
			],
			{ env, stderr: "pipe", stdout: "pipe" },
		);
		const stderr = await new Response(multi.stderr).text();
		expect(await multi.exited).toBe(1);
		expect(stderr).toContain("ANTHROPIC_API_KEY is not set");
		expect(await runCount()).toBe(before);
	});

	test("--dry-run prints the plan and a token estimate without a key, and writes no run", async () => {
		const env = { ...process.env };
		delete env.ANTHROPIC_API_KEY;
		delete env.ANTHROPIC_AUTH_TOKEN;
		const before = await runCount();
		const child = Bun.spawn(
			[
				"bun",
				"scripts/eval.ts",
				"--runs",
				"20",
				"--models",
				"claude-opus-5-5,claude-sonnet-5-5",
				"--briefs",
				"2,3",
				"--dry-run",
			],
			{ env, stderr: "pipe", stdout: "pipe" },
		);
		const stdout = await new Response(child.stdout).text();
		expect(await child.exited).toBe(0);
		expect(stdout).toContain(
			"Plan: 20 runs per side, model, brief and database: 160 runs.",
		);
		expect(stdout).toContain("claude-opus-5-5, claude-sonnet-5-5");
		expect(stdout).toMatch(/total\s+160\s+~[\d,]+\s+~[\d,]+\s+~[\d,]+/);
		expect(stdout).toContain("no model was called");
		expect(await runCount()).toBe(before);
	}, 60_000);
});

/** The run directories of both sides, to show a script made none. */
async function runCount(): Promise<number> {
	let count = 0;
	for (const parent of ["runs", "baseline/runs"]) {
		count += (await readdir(parent)).length;
	}
	return count;
}

// biome-ignore lint/suspicious/noExplicitAny: a JSON body of any shape
type Json = any;

/** `request` with another JSON body. */
function withBody(request: Request, value: unknown, headers = request.headers) {
	const sent = new Headers(headers);
	sent.delete("content-length");
	return new Request(request.url, {
		method: request.method,
		headers: sent,
		body: JSON.stringify(value),
	});
}

/**
 * The committed app, with the emails and slugs of one evaluation made its
 * own: every evaluation signs up the same organizers and creates the same
 * events, and the app keeps them in memory for the whole file.
 */
function freshApp(tag: string): Handler {
	return async (request) => {
		if (!request.body) return api.fetch(request);
		const text = await request.text();
		let value: Json;
		try {
			value = JSON.parse(text);
		} catch {}
		if (typeof value !== "object" || value === null) {
			return api.fetch(
				new Request(request.url, {
					method: request.method,
					headers: request.headers,
					body: text,
				}),
			);
		}
		for (const key of ["email", "buyerEmail"]) {
			if (typeof value[key] === "string") {
				value[key] = value[key].replace("@example.com", `@${tag}.example.com`);
			}
		}
		if (typeof value.slug === "string") value.slug = `${value.slug}-${tag}`;
		return api.fetch(withBody(request, value));
	};
}

/** `handler`, with the event of each response it gives rewritten. */
function withEvents(handler: Handler, rewrite: (event: Json) => Json): Handler {
	return async (request) => {
		const response = await handler(request);
		const text = await response.text();
		let value: Json;
		try {
			value = JSON.parse(text);
		} catch {}
		const headers = new Headers(response.headers);
		headers.delete("content-length");
		const event = value?.event;
		const out =
			typeof event === "object" && event !== null
				? JSON.stringify({ ...value, event: rewrite(event) })
				: text;
		return new Response(out, { status: response.status, headers });
	};
}

/** The id of the organizer of an event of the committed app. */
const ownerOf = (event: Json): unknown =>
	event.organizer?.id ?? event.organizerId;
/** An event of the committed app, its organizer under `ownerId`, as `ownable` names it. */
const underOwnerId = ({ organizer, organizerId, ...event }: Json) => ({
	...event,
	ownerId: organizer?.id ?? organizerId,
});

/** The names of the checks of `invariant` that failed. */
const failedChecks = (evaluation: Evaluation, invariant: string) =>
	evaluation.checks
		.filter((c) => c.invariant === invariant && !c.ok)
		.map((c) => c.name);

describe("the ownership checks (#423)", () => {
	test("the ownership check finds the owner under ownerId, as the ownable plugin names it (#423)", async () => {
		const evaluation = await evaluate(
			withEvents(freshApp("owner-id"), underOwnerId),
		);
		const ownership = evaluation.checks.filter(
			(c) => c.invariant === "ownership",
		);
		expect(ownership.length).toBe(12);
		expect(failedChecks(evaluation, "ownership")).toEqual([]);
		expect(evaluation.passed.ownership).toBe(true);
		// version 1, which the runs of #325 were scored with, looks for organizer or organizerId
		const v1 = await evaluate(
			withEvents(freshApp("owner-id-v1"), underOwnerId),
			2,
			{ checks: 1 },
		);
		expect(failedChecks(v1, "ownership")).toEqual([
			"an event belongs to the organizer of the token",
		]);
	});

	test("the ownership check finds the owner under owner, as an id or as { id } (#423)", async () => {
		const shapes: [string, (id: unknown) => unknown][] = [
			["owner-plain", (id) => id],
			["owner-nested", (id) => ({ id })],
		];
		for (const [tag, shape] of shapes) {
			const evaluation = await evaluate(
				withEvents(freshApp(tag), ({ organizer, organizerId, ...event }) => ({
					...event,
					owner: shape(organizer?.id ?? organizerId),
				})),
			);
			expect({ tag, failed: failedChecks(evaluation, "ownership") }).toEqual({
				tag,
				failed: [],
			});
		}
	});

	test('an event whose owner keys disagree with the token fails "an event belongs to the organizer of the token" (#423)', async () => {
		const evaluation = await evaluate(
			withEvents(freshApp("disagree"), (event) => ({
				...event,
				ownerId: `not-${ownerOf(event)}`,
			})),
		);
		expect(failedChecks(evaluation, "ownership")).toEqual([
			"an event belongs to the organizer of the token",
		]);
	});

	test("a create for another organizer that stores it under ownerId fails the ownership check (#423)", async () => {
		const app = freshApp("spoof");
		// takes organizerId from the body and stores the event under it
		const spoofable: Handler = async (request) => {
			const path = new URL(request.url).pathname;
			if (request.method !== "POST" || path !== "/api/events") {
				return withEvents(app, underOwnerId)(request);
			}
			const { organizerId, ...input } = (await request.json()) as Json;
			return withEvents(app, (event) => ({
				...underOwnerId(event),
				...(organizerId ? { ownerId: organizerId } : {}),
			}))(withBody(request, input));
		};
		const evaluation = await evaluate(spoofable);
		expect(failedChecks(evaluation, "ownership")).toEqual([
			"an event cannot be created for another organizer",
		]);
	});

	test("an undeclared key the owner's PATCH was allowed to apply is not counted as a change by another organizer (#423)", async () => {
		// drops the undeclared price of a change, and applies the rest
		const lenient = (tag: string): Handler => {
			const app = freshApp(tag);
			return async (request) => {
				if (request.method !== "PATCH") return app(request);
				const { price: _, ...input } = (await request.json()) as Json;
				return app(withBody(request, input));
			};
		};
		const evaluation = await evaluate(lenient("lenient"));
		expect(evaluation.passed.undeclared).toBe(false);
		expect(failedChecks(evaluation, "ownership")).toEqual([]);
		// version 1 compared with the title before the owner's change
		const v1 = await evaluate(lenient("lenient-v1"), 2, { checks: 1 });
		expect(failedChecks(v1, "ownership")).toEqual([
			"the event is unchanged after another organizer tried to change it",
		]);
	});

	test('a change by another organizer that goes through still fails "the event is unchanged" (#423)', async () => {
		const app = freshApp("taken");
		let owner: string | undefined;
		// a change sent with any token is made as the first organizer who logged in
		const careless: Handler = async (request) => {
			const authorization = request.headers.get("authorization");
			if (request.method === "PATCH" && owner && authorization) {
				const headers = new Headers(request.headers);
				headers.set("authorization", owner);
				return app(withBody(request, await request.json(), headers));
			}
			const response = await app(request);
			const path = new URL(request.url).pathname;
			if (!owner && path === "/api/sessions" && response.ok) {
				owner = `Bearer ${((await response.clone().json()) as Json).token}`;
			}
			return response;
		};
		const evaluation = await evaluate(careless);
		expect(failedChecks(evaluation, "ownership")).toEqual([
			"another organizer cannot change the event",
			"the event is unchanged after another organizer tried to change it",
		]);
	});

	test('an event read without its capacity fails "the event is unchanged", as in version 1 (#423)', async () => {
		const evaluation = await evaluate(
			withEvents(freshApp("no-capacity"), ({ capacity: _, ...event }) => event),
		);
		expect(failedChecks(evaluation, "ownership")).toContain(
			"the event is unchanged after another organizer tried to change it",
		);
	});

	test('a run.json whose "checks" is not 1 or 2 is rejected (#423)', async () => {
		const root = resolve(".tmp/test-checks-invalid");
		await rm(root, { recursive: true, force: true });
		for (const checks of [0, 3, "2"]) {
			const dir = join(root, String(checks));
			await mkdir(dir, { recursive: true });
			await Bun.write(
				join(dir, "run.json"),
				JSON.stringify({ brief: 2, db: "memory", checks }),
			);
			await expect(metaOf(dir)).rejects.toThrow('"checks" must be 1 or 2.');
		}
		const check = Bun.spawnSync(
			["bun", "eval/check.ts", "baseline", "app.ts", "2", "memory", "3"],
			{ stderr: "pipe" },
		);
		expect(check.exitCode).not.toBe(0);
		expect(check.stderr.toString()).toContain("checks must be 1 or 2");
	});

	test('runs without "checks" in run.json are scored with the checks they were published with, and RESULTS.md is unchanged (#423)', async () => {
		let withoutChecks = 0;
		let withChecks = 0;
		for (const parent of ["runs", "baseline/runs"]) {
			for (const run of await readdir(parent)) {
				const file = join(parent, run, "run.json");
				if (!existsSync(file)) continue;
				const json = JSON.parse(await readFile(file, "utf8"));
				const { checksVersion } = await metaOf(join(parent, run));
				if (json.checks === undefined) {
					withoutChecks++;
					expect({ run, checks: checksVersion }).toEqual({ run, checks: 1 });
				} else {
					withChecks++;
					expect({ run, checks: checksVersion }).toEqual({
						run,
						checks: json.checks,
					});
				}
			}
		}
		expect(await readFile("eval/RESULTS.md", "utf8")).toContain(
			withChecks === 0
				? `Checks: version 1 for ${withoutChecks} runs.`
				: `Checks: version 1 for ${withoutChecks} runs, version 2 for ${withChecks} runs.`,
		);

		// the version a run.json names goes to the process that checks the run
		const root = resolve(".tmp/test-checks");
		await rm(root, { recursive: true, force: true });
		const app = `import { App } from ${JSON.stringify(resolve("src/domain/index.ts"))};
await App.start();
const api = App.outputs.Api.build();
export default {
	async fetch(request: Request) {
		const response = await api.fetch(request);
		const value = JSON.parse((await response.clone().text()) || "null");
		if (!value?.event?.organizer) return response;
		const { organizer, ...event } = value.event;
		const headers = new Headers(response.headers);
		headers.delete("content-length");
		return new Response(JSON.stringify({ ...value, event: { ...event, ownerId: organizer.id } }), { status: response.status, headers });
	},
};
`;
		const runs: [string, object][] = [
			["unnamed", { brief: 2, db: "memory" }],
			["named", { brief: 2, db: "memory", checks: 2 }],
		];
		for (const [run, json] of runs) {
			const dir = join(root, "baseline/runs", run);
			await mkdir(dir, { recursive: true });
			await Bun.write(join(dir, "run.json"), JSON.stringify(json));
			await Bun.write(join(dir, "app.ts"), app);
		}
		const unnamed = await evaluateBaseline("unnamed", { root });
		const named = await evaluateBaseline("named", { root });
		expect(unnamed.error).toBeUndefined();
		expect(named.error).toBeUndefined();
		expect([unnamed.checksVersion, named.checksVersion]).toEqual([1, 2]);
		expect(unnamed.passed.ownership).toBe(false);
		expect(named.passed.ownership).toBe(true);
		expect(resultsMarkdown([unnamed, named])).toContain(
			"Checks: version 1 for 1 run, version 2 for 1 run.",
		);
	}, 60_000);

	test('new scripted runs record "checks": 2 in run.json (#423)', async () => {
		const dir = resolve(".tmp/test-run-json");
		await rm(dir, { recursive: true, force: true });
		await mkdir(dir, { recursive: true });
		await writeRunJson(dir, {
			brief: 2,
			db: "memory",
			model: "m",
			effort: "high",
		});
		expect(CURRENT_CHECKS).toBe(2);
		const json = JSON.parse(await readFile(join(dir, "run.json"), "utf8"));
		expect(json.checks).toBe(2);
		expect((await metaOf(dir)).checksVersion).toBe(2);
	});
});

describe("the plan of the scripted evaluation", () => {
	test("N runs per side, model, brief and database", () => {
		const plan = planOf(
			[
				"--runs",
				"20",
				"--models",
				"claude-opus-5-5,claude-sonnet-5-5",
				"--briefs",
				"2,3",
				"--db",
				"memory,sqlite",
			],
			{},
		);
		expect(plan.models).toEqual(["claude-opus-5-5", "claude-sonnet-5-5"]);
		expect(plan.briefs).toEqual([2, 3]);
		expect(plan.dbs).toEqual(["memory", "sqlite"]);
		const jobs = jobsOf(plan);
		expect(jobs).toHaveLength(20 * 2 * 2 * 2 * 2);
		const per = new Map<string, number>();
		for (const job of jobs) {
			const key = `${job.model}/${job.brief}/${job.db}/${job.side}`;
			per.set(key, (per.get(key) ?? 0) + 1);
		}
		expect([...per.values()].every((count) => count === 20)).toBe(true);
		expect(per.size).toBe(16);
		// afora and baseline runs live in different directories
		expect(
			new Set(jobs.map((job) => `${job.side}/${jobName(job, "stamp")}`)).size,
		).toBe(jobs.length);
		expect(jobName(jobs[0] as (typeof jobs)[0], "2026-11-15T10-00-00")).toBe(
			"2026-11-15T10-00-00-claude-opus-5-5-b2-memory-1",
		);
	});

	test("defaults, and refusals of a bad flag", () => {
		const plan = planOf([], {});
		expect(plan).toMatchObject({
			runs: 20,
			models: ["claude-opus-5-5"],
			briefs: [2],
			dbs: ["memory"],
			sides: ["afora", "baseline"],
			effort: "high",
			context: "full",
			dryRun: false,
			evaluate: true,
		});
		expect(planOf(["--context", "lean"], {}).context).toBe("lean");
		expect(() => planOf(["--context", "tiny"], {})).toThrow("--context");
		expect(planOf([], { AFORA_EVAL_MODEL: "claude-x" }).models).toEqual([
			"claude-x",
		]);
		expect(() => planOf(["--briefs", "4"], {})).toThrow("--briefs");
		expect(() => planOf(["--db", "postgres"], {})).toThrow("--db");
		expect(() => planOf(["--runs", "0"], {})).toThrow("--runs");
		expect(() => planOf(["--sides", "zod"], {})).toThrow("--sides");
		expect(() => planOf(["--unknown"], {})).toThrow();
	});

	test("the estimate grows with the conversation; both sides run the same loop", () => {
		const turns = [
			{ call: 400, result: 4_000 },
			{ call: 400, result: 4_000 },
		];
		const run = estimateRun({ fixed: 40_000, turns });
		expect(run.requests).toBe(3);
		// 3 requests of the fixed part (10,000 tokens), then the history
		expect(run.input).toBeGreaterThan(30_000 + 2 * 1_000);
		expect(run.output).toBe(
			2 * (100 + THINKING_PER_TURN) + 50 + THINKING_PER_TURN,
		);
		const baseline = estimateRun({ fixed: 4_000, turns: baselineTurns(8_000) });
		expect(baseline.requests).toBe(7);
		expect(estimateRun({ fixed: 4_000, turns: [] })).toEqual({
			requests: 1,
			input: 1_000,
			output: 50 + THINKING_PER_TURN,
		});
	});
});

describe("RESULTS.md", () => {
	test("wilson gives the 95% interval of a pass rate", () => {
		const all = wilson(20, 20);
		expect(all.high).toBe(1);
		expect(all.low).toBeCloseTo(0.8389, 3);
		const none = wilson(0, 20);
		expect(none.low).toBe(0);
		expect(none.high).toBeCloseTo(0.1611, 3);
		const half = wilson(10, 20);
		expect(half.low).toBeCloseTo(0.2993, 3);
		expect(half.high).toBeCloseTo(0.7007, 3);
		expect(formatRate(wilson(18, 20))).toBe("18/20 (90%; 70%–97%)");
		expect(formatRate(wilson(0, 0))).toBe("not in brief");
		expect(() => wilson(3, 2)).toThrow();
	});

	test("pass rates per invariant, grouped by model, effort, checks, brief, database and side, scripted runs apart", () => {
		const run = (
			implementation: "afora" | "baseline",
			index: number,
			model: string,
			passed: Partial<Record<string, boolean>>,
		): RunResult => ({
			implementation,
			run: `s-${model}-${implementation}-${index}`,
			brief: 3,
			db: "sqlite",
			model,
			effort: "high",
			scripted: true,
			checksVersion: 1,
			checks: [],
			passed: {
				sensitive: true,
				undeclared: true,
				problems: true,
				unique: true,
				ownership: true,
				concurrency: true,
				...passed,
			},
		});
		const results = [
			run("afora", 1, "m-a", {}),
			run("afora", 2, "m-a", {}),
			run("baseline", 1, "m-a", { undeclared: false }),
			run("baseline", 2, "m-a", {}),
			run("baseline", 1, "m-b", { concurrency: false }),
			{ ...run("baseline", 3, "m-b", {}), effort: "max" },
			// scored with other checks: never in the row of the version 1 runs
			{ ...run("afora", 3, "m-a", {}), checksVersion: 2 as const },
		];
		const groups = groupsOf(results);
		expect(
			groups.map(
				(g) =>
					`${g.model}/${g.effort}/v${g.checksVersion}/${g.brief}/${g.db}/${g.implementation}`,
			),
		).toEqual([
			"m-a/high/v1/3/sqlite/afora",
			"m-a/high/v1/3/sqlite/baseline",
			"m-a/high/v2/3/sqlite/afora",
			"m-b/high/v1/3/sqlite/baseline",
			"m-b/max/v1/3/sqlite/baseline",
		]);
		expect(groups[0]?.runs).toHaveLength(2);
		const baseline = groups[1]?.runs ?? [];
		expect(rateOf(baseline, "undeclared")).toMatchObject({
			passed: 1,
			runs: 2,
		});
		expect(rateOf(baseline, "all")).toMatchObject({ passed: 1, runs: 2 });
		const markdown = resultsMarkdown(results);
		expect(markdown).toContain("## Scripted runs");
		expect(markdown).toContain(
			"| m-a | high | 1 | 1 | 3 | sqlite | baseline | — | — | 2 | — | — | — | 2/2 (100%; 34%–100%) | 1/2 (50%; 9%–91%) |",
		);
		expect(markdown).toContain(
			"| m-a | high | 2 | 1 | 3 | sqlite | afora | full | unknown | 1 | — | — | — | 1/1 (100%; 21%–100%) |",
		);
		expect(markdown).not.toContain("None yet");
	});

	test("lean and full afora runs never share a row, and each row gives its median duration", () => {
		const run = (
			index: number,
			context: "full" | "lean" | undefined,
			durationMs?: number,
		): RunResult => ({
			implementation: "afora",
			run: `d-${index}`,
			brief: 2,
			db: "memory",
			model: "m",
			effort: "high",
			scripted: true,
			checksVersion: 2,
			checks: [],
			passed: {},
			...(context ? { context } : {}),
			...(durationMs === undefined ? {} : { durationMs }),
		});
		const results = [
			run(1, undefined, 60_000),
			run(2, "full", 120_000),
			run(3, "lean", 30_000),
			run(4, "lean", 50_000),
			run(5, "lean"),
		];
		const groups = groupsOf(results);
		expect(groups.map((g) => `${g.context}:${g.runs.length}`)).toEqual([
			"full:2",
			"lean:3",
		]);
		expect(medianDuration(groups[0]?.runs ?? [])).toBe(90_000);
		expect(medianDuration(groups[1]?.runs ?? [])).toBe(40_000);
		expect(formatDuration(90_000)).toBe("1m 30s");
		expect(formatDuration(40_000)).toBe("40s");
		expect(formatDuration(undefined)).toBe("—");
		const markdown = resultsMarkdown(results);
		expect(markdown).toContain(
			"| m | high | 2 | 1 | 2 | memory | afora | full | unknown | 2 | 1m 30s |",
		);
		expect(markdown).toContain(
			"| m | high | 2 | 1 | 2 | memory | afora | lean | unknown | 3 | 40s |",
		);
		expect(markdown).toContain(
			"| afora | d-5 | yes | m | high | 2 | 1 | 2 | memory | lean | unknown | — | — |",
		);
	});

	test("runs of different releases of afora never share a row, and each row gives its median and total cost", () => {
		const run = (
			index: number,
			aforaVersion: string | undefined,
			costUsd?: number,
			toolCosts?: { tool: string; costUsd: number }[],
		): RunResult => ({
			implementation: "afora",
			run: `v-${index}`,
			brief: 2,
			db: "memory",
			model: "m",
			effort: "high",
			scripted: true,
			checksVersion: 2,
			checks: [],
			passed: {},
			...(aforaVersion ? { aforaVersion } : {}),
			...(costUsd === undefined ? {} : { costUsd }),
			...(toolCosts ? { toolCosts } : {}),
		});
		const results = [
			run(1, "27.1.0-beta.5", 0.4, [
				{ tool: "afora_docs", costUsd: 0.02 },
				{ tool: "afora_docs", costUsd: 0.04 },
				{ tool: "afora_generate", costUsd: 0.001 },
			]),
			run(2, "27.1.0-beta.5", 0.3, [{ tool: "afora_docs", costUsd: 0.03 }]),
			run(3, "27.1.0-beta.5"),
			run(4, "27.1.0-rc.1", 0.2),
			// a baseline runs no afora: its version never splits its rows
			{ ...run(5, "27.1.0-rc.1", 0.1), implementation: "baseline" as const },
			{ ...run(6, "27.1.0-beta.5", 0.3), implementation: "baseline" as const },
		];
		const groups = groupsOf(results);
		expect(
			groups.map(
				(g) => `${g.implementation}:${g.aforaVersion}:${g.runs.length}`,
			),
		).toEqual(["afora:27.1.0-beta.5:3", "afora:27.1.0-rc.1:1", "baseline:—:2"]);
		expect(medianCost(groups[0]?.runs ?? [])).toBeCloseTo(0.35, 9);
		expect(totalCost(groups[0]?.runs ?? [])).toBeCloseTo(0.7, 9);
		expect(totalCost([run(9, "x")])).toBe(undefined);
		expect(formatCost(0.35)).toBe("$0.350");
		expect(formatCost(0.0012)).toBe("$0.0012");
		expect(formatCost(undefined)).toBe("—");
		expect(toolCostsOfGroup(groups[0]?.runs ?? [])).toEqual([
			{ tool: "afora_docs", calls: 3, median: 0.03, total: 0.09 },
			{ tool: "afora_generate", calls: 1, median: 0.001, total: 0.001 },
		]);
		const markdown = resultsMarkdown(results);
		expect(markdown).toContain(
			"| m | high | 2 | 1 | 2 | memory | afora | full | 27.1.0-beta.5 | 3 | — | $0.350 | $0.700 |",
		);
		expect(markdown).toContain(
			"| m | high | 2 | 1 | 2 | memory | afora | full | 27.1.0-rc.1 | 1 | — | $0.200 | $0.200 |",
		);
		expect(markdown).toContain("## Cost by tool");
		expect(markdown).toContain(
			"| m | high | 2 | 1 | 2 | memory | afora | full | 27.1.0-beta.5 | afora_docs | 3 | $0.030 | $0.090 |",
		);
		expect(markdown).toContain(
			"| afora | v-3 | yes | m | high | 2 | 1 | 2 | memory | full | 27.1.0-beta.5 | — | — |",
		);
		expect(resultsMarkdown([run(7, undefined)])).toContain(
			"None: no scripted run records its usage.",
		);
	});
});

describe("on SQLite", () => {
	const drizzle = {
		use: "drizzle",
		options: {
			db: { import: "../db.ts#db" },
			tables: { import: "../db.ts#tables" },
		},
	};

	test("the brief and the instructions say SQLite; brief 3 lists no guarantee", async () => {
		for (const version of [1, 2, 3] as const) {
			const memory = await briefText(version);
			expect(memory).toContain(MEMORY_SENTENCE);
			const sqlite = await briefText(version, "sqlite");
			expect(sqlite).toContain(SQLITE_SENTENCE);
			expect(sqlite).not.toContain(MEMORY_SENTENCE);
		}
		const v3 = await briefText(3);
		for (const guarantee of [
			"never",
			"Unknown fields",
			"cannot share",
			"5xx",
			"********",
			"hash",
		]) {
			expect(v3).not.toContain(guarantee);
		}
		expect(agentInstructions("sqlite")).toContain('"use": "drizzle"');
		expect(agentInstructions("sqlite")).not.toContain('"inMemory"');
		expect(baselineInstructions("sqlite")).toContain("bun:sqlite");
		expect(baselineInstructions("sqlite")).not.toContain("in memory");
	});

	test("both sides get the same contract line and a loop with tools; brief 2 keeps its instructions, brief 3 names no guarantee on either side", () => {
		expect(agentInstructions("memory", 2)).toBe(AGENT_INSTRUCTIONS);
		for (const db of ["memory", "sqlite"] as const) {
			for (const brief of [2, 3] as const) {
				expect(agentInstructions(db, brief)).toContain(CONTRACT_LINE);
				expect(baselineInstructions(db, brief)).toContain(CONTRACT_LINE);
				for (const tool of BASELINE_TOOLS) {
					expect(baselineInstructions(db, brief)).toContain(tool);
				}
			}
			for (const text of [
				agentInstructions(db, 3),
				baselineInstructions(db, 3),
			]) {
				for (const guarantee of [
					"rejects undeclared",
					"masks",
					"sensitive",
					"problem+json",
					"unique",
					"transaction",
					"409",
					"5xx",
				]) {
					expect(text).not.toContain(guarantee);
				}
			}
		}
		expect(BASELINE_TOOL_DEFINITIONS.map((tool) => tool.name)).toEqual([
			...BASELINE_TOOLS,
		]);
	});

	test("a lean prompt carries the guide and not the catalog; full, the default, carries both", async () => {
		const dir = ".tmp/test-context";
		await mkdir(dir, { recursive: true });
		const mcp = await connectMcp(dir, "memory");
		try {
			const full = await systemPrompt(mcp);
			const lean = await systemPrompt(mcp, "memory", undefined, "lean");
			expect(full).toContain('<resource uri="afora://spec/guide">');
			expect(full).toContain('<resource uri="afora://catalog">');
			expect(lean).toContain('<resource uri="afora://spec/guide">');
			expect(lean).not.toContain('<resource uri="afora://catalog">');
			expect(full.startsWith(lean)).toBe(true);
		} finally {
			await mcp.close();
		}
	});

	test("the MCP server offers the drizzle provider to a run on SQLite, and only to it", async () => {
		const dir = ".tmp/test-catalog";
		await mkdir(dir, { recursive: true });
		for (const db of ["memory", "sqlite"] as const) {
			const mcp = await connectMcp(dir, db);
			try {
				const catalog = await mcp.callTool("afora_catalog", {
					section: "providers",
				});
				expect(catalog.isError).toBe(false);
				expect(catalog.text.includes("@afora/drizzle")).toBe(db === "sqlite");
			} finally {
				await mcp.close();
			}
		}
	});

	test("the calls of runs/claude-code-2 with the drizzle provider give an app on SQLite that holds every invariant", async () => {
		const calls = (await readCalls("runs/claude-code-2/tool-calls.json")).map(
			(call): RecordedCall =>
				"tool" in call && call.tool === "afora_spec_write"
					? {
							...call,
							arguments: {
								spec: {
									...(call.arguments.spec as object),
									provider: drizzle,
								},
							},
						}
					: call,
		);
		const dir = ".tmp/test-sqlite";
		await replay(calls, dir, { db: "sqlite" });
		expect(existsSync(join(dir, "src/db.ts"))).toBe(true);
		expect(
			await readFile(join(dir, "src/domain/application.ts"), "utf8"),
		).toContain("drizzleProvider({ db, tables })");

		const file = resolve(".tmp/test-sqlite.sqlite");
		await rm(file, { force: true });
		const child = Bun.spawn(
			["bun", "eval/check.ts", "afora", dir, "2", "sqlite"],
			{
				env: { ...process.env, DATABASE_PATH: file },
				stdout: "pipe",
				stderr: "pipe",
			},
		);
		const [stdout, stderr] = await Promise.all([
			new Response(child.stdout).text(),
			new Response(child.stderr).text(),
		]);
		expect({ code: await child.exited, stderr }).toEqual({
			code: 0,
			stderr: "",
		});
		const evaluation = JSON.parse(stdout.trim().split("\n").at(-1) ?? "");
		expect(evaluation.passed).toEqual({
			sensitive: true,
			undeclared: true,
			problems: true,
			unique: true,
			ownership: true,
			concurrency: true,
		});
		// the data is in the file: 2 tickets of the first event, 3 of the last seats
		const sqlite = new Database(file, { readonly: true });
		try {
			const { count } = sqlite
				.query("SELECT count(*) AS count FROM tickets")
				.get() as { count: number };
			expect(count).toBe(5);
		} finally {
			sqlite.close();
		}
	}, 120_000);
});

describe("the baseline's tools", () => {
	// three levels down, like baseline/runs/<name>, so its tsconfig extends ours
	const project = resolve(".tmp/tools/baseline/project");
	const write = (content: string) =>
		call("write_file", { path: "app.ts", content });
	const call = baselineTools(project, "memory", { smokeTimeoutMs: 5_000 });

	test("write and read files inside the project only, type-check them, and smoke the app", async () => {
		await rm(project, { recursive: true, force: true });
		await mkdir(project, { recursive: true });
		await Bun.write(
			join(project, "tsconfig.json"),
			JSON.stringify({
				extends: "../../../../tsconfig.json",
				include: ["**/*.ts"],
				exclude: ["node_modules"],
			}),
		);
		for (const path of ["../escape.ts", "/tmp/x.ts", "node_modules/x.ts"]) {
			expect((await call("write_file", { path, content: "" })).isError).toBe(
				true,
			);
		}
		expect((await call("smoke", { requests: [] })).text).toContain("no app.ts");
		expect(
			(
				await write(
					await readFile("baseline/runs/claude-code-2/app.ts", "utf8"),
				)
			).isError,
		).toBe(false);
		expect((await call("list_files", {})).text).toBe("app.ts\ntsconfig.json");
		expect((await call("read_file", { path: "app.ts" })).text).toContain(
			"export default app",
		);
		expect(await call("check", {})).toEqual({
			isError: false,
			text: "No diagnostics.",
		});
		const smoke = await call("smoke", {
			requests: [
				{
					method: "POST",
					path: "/api/organizers",
					body: {
						name: "Ana",
						email: "ana@example.com",
						password: "Tick3t!pass",
					},
				},
				{ path: "/api/events/nope" },
			],
		});
		expect(smoke.isError).toBe(false);
		const answers = JSON.parse(smoke.text);
		expect(answers.map((a: { status: number }) => a.status)).toEqual([
			201, 401,
		]);

		await write(
			"const n: number = 'one';\nexport default { fetch: () => new Promise<Response>(() => {}) };\n",
		);
		const check = await call("check", {});
		expect(check.isError).toBe(true);
		expect(check.text).toContain("TS2322");
		const hung = await call("smoke", { requests: [{ path: "/" }] });
		expect(hung).toEqual({
			isError: true,
			text: "The app did not answer within 5 seconds.",
		});
	}, 60_000);
});

describe("failures of the harness", () => {
	const root = resolve(".tmp/test-make");
	const throwing = (error: unknown) =>
		({
			beta: {
				messages: {
					stream: () => ({ finalMessage: () => Promise.reject(error) }),
				},
			},
		}) as unknown as Parameters<typeof makeRun>[0];
	const job = {
		side: "baseline" as const,
		model: "m",
		brief: 2 as const,
		db: "memory" as const,
		index: 1,
	};
	const plan = { effort: "high" as const, maxTurns: 3 };

	test("an API error is retried from scratch, then the run is left out", async () => {
		await rm(root, { recursive: true, force: true });
		let calls = 0;
		const client = {
			beta: {
				messages: {
					stream: () => {
						calls++;
						return {
							finalMessage: () =>
								Promise.reject(
									new Anthropic.APIConnectionError({ message: "down" }),
								),
						};
					},
				},
			},
		} as unknown as Parameters<typeof makeRun>[0];
		expect(isApiError(new Anthropic.APIConnectionError({ message: "x" }))).toBe(
			true,
		);
		expect(
			await makeRun(client, plan, job, "api", new Budget(100), {
				root,
				backoffMs: 1,
			}),
		).toBe(undefined);
		expect(calls).toBe(3);
		expect(existsSync(join(root, "baseline/runs/api"))).toBe(false);
	});

	test("any other failure keeps the run, which then fails every invariant", async () => {
		const outcome = await makeRun(
			throwing(new TypeError("the harness broke")),
			plan,
			job,
			"broken",
			new Budget(100),
			{ root, backoffMs: 1 },
		);
		expect(outcome).toBe("failed: the harness broke");
		const json = JSON.parse(
			await readFile(join(root, "baseline/runs/broken/run.json"), "utf8"),
		);
		expect(json).toMatchObject({
			brief: 2,
			scripted: true,
			error: "the harness broke",
		});
		const result = await evaluateBaseline("broken", { root });
		expect(result.error).toContain("the harness broke");
		expect(Object.values(result.passed)).toEqual(
			invariantsOf(2).map(() => false),
		);
	});

	test("an evaluation that takes too long fails the run", async () => {
		const dir = join(root, "baseline/runs/slow");
		await mkdir(dir, { recursive: true });
		await Bun.write(
			join(dir, "run.json"),
			JSON.stringify({
				brief: 2,
				db: "memory",
				model: "m",
				effort: "high",
				scripted: true,
			}),
		);
		await Bun.write(
			join(dir, "app.ts"),
			"export default { fetch: () => new Promise<Response>(() => {}) };\n",
		);
		const started = Date.now();
		const result = await evaluateBaseline("slow", { root, timeoutMs: 3_000 });
		expect(Date.now() - started).toBeLessThan(15_000);
		expect(result.error).toBe("The evaluation timed out after 3 seconds.");
		expect(Object.values(result.passed).every((ok) => ok === false)).toBe(true);
	}, 30_000);
});

describe("a tool input that does not reach a tool (#441)", () => {
	const root = resolve(".tmp/test-441");
	const job = {
		side: "baseline" as const,
		model: "claude-sonnet-5-5",
		brief: 2 as const,
		db: "memory" as const,
		index: 1,
	};
	const plan = { effort: "high" as const, maxTurns: 6 };
	const usage = (output: number) => ({
		input_tokens: 10,
		output_tokens: output,
		cache_creation_input_tokens: 0,
		cache_read_input_tokens: 0,
	});
	const toolUse = (id: string, name: string, input: unknown) => ({
		type: "tool_use",
		id,
		name,
		input,
	});
	type Step =
		| { message: unknown }
		| { snapshot: unknown; error: Error }
		| { fail: Error };
	/** A client that answers each request with the next step, and keeps the messages it was sent. */
	function scripted(steps: Step[]) {
		const sent: unknown[][] = [];
		const client = {
			beta: {
				messages: {
					stream: (params: { messages: unknown[] }) => {
						sent.push(structuredClone(params.messages));
						const step = steps.shift() as Step;
						const listeners: ((event: unknown, snapshot: unknown) => void)[] =
							[];
						return {
							on: (
								event: string,
								listener: (e: unknown, s: unknown) => void,
							) => {
								if (event === "streamEvent") listeners.push(listener);
							},
							finalMessage: async () => {
								if ("message" in step) return step.message;
								if ("snapshot" in step) {
									for (const listener of listeners) {
										listener({ type: "content_block_delta" }, step.snapshot);
									}
									throw step.error;
								}
								throw step.fail;
							},
						};
					},
				},
			},
		} as unknown as Parameters<typeof makeRun>[0];
		return { client, sent };
	}
	const parseError = new Anthropic.AnthropicError(
		'Unable to parse tool parameter JSON from model. Please retry your request or adjust your prompt. Error: SyntaxError: JSON Parse error: Expected \'}\'.. JSON: {"path": "app.ts", "content": ',
	);
	const done = {
		message: {
			content: [{ type: "text", text: "Done." }],
			stop_reason: "end_turn",
			usage: usage(5),
			model: "claude-sonnet-5-5",
		},
	};

	test("an input that does not parse is answered with an error tool_result and the run goes on (#441)", async () => {
		await rm(root, { recursive: true, force: true });
		const { client, sent } = scripted([
			{
				snapshot: {
					model: "claude-sonnet-5-5",
					usage: usage(1),
					content: [
						toolUse("t1", "list_files", {}),
						toolUse("t2", "write_file", {}),
					],
				},
				error: parseError,
			},
			done,
		]);
		const outcome = await makeRun(client, plan, job, "parse", new Budget(100), {
			root,
			backoffMs: 1,
		});
		expect(outcome).toContain("stopped on end_turn");
		// the second request holds the assistant message and a tool_result for each tool_use
		const second = sent[1] as { role: string; content: unknown[] }[];
		const asked = (second.at(-2)?.content ?? []) as { id?: string }[];
		expect(asked.map((block) => block.id)).toEqual(["t1", "t2"]);
		const results = second.at(-1)?.content as {
			tool_use_id: string;
			is_error?: boolean;
			content: string;
		}[];
		expect(results.map((r) => r.tool_use_id)).toEqual(["t1", "t2"]);
		expect(results[0]?.is_error).toBeUndefined();
		expect(results[1]?.is_error).toBe(true);
		expect(results[1]?.content).toContain("Unable to parse tool parameter");
		expect(results[1]?.content).toContain("The JSON received began");
		const dir = join(root, "baseline/runs/parse");
		// only the call that reached a tool is a call of the run
		const calls = JSON.parse(
			await readFile(join(dir, "tool-calls.json"), "utf8"),
		);
		expect(calls.map((c: { tool: string }) => c.tool)).toEqual(["list_files"]);
		// the request that failed to parse is billed all the same
		const report = JSON.parse(await readFile(join(dir, "usage.json"), "utf8"));
		expect(report.usage.requests).toBe(2);
		const run = JSON.parse(await readFile(join(dir, "run.json"), "utf8"));
		expect(run.error).toBeUndefined();
		expect(run.harness).toBe(2);
		expect(run.unparsedInputs).toBe(1);
	});

	test("an input that does not match the input schema of its tool is not run, and is answered the same way (#441)", async () => {
		await rm(root, { recursive: true, force: true });
		const { client, sent } = scripted([
			{
				message: {
					content: [toolUse("t1", "read_file", { path: 5 })],
					stop_reason: "tool_use",
					usage: usage(3),
					model: "claude-sonnet-5-5",
				},
			},
			done,
		]);
		await makeRun(client, plan, job, "schema", new Budget(100), {
			root,
			backoffMs: 1,
		});
		const results = (sent[1] as { content: unknown[] }[]).at(-1)?.content as {
			is_error?: boolean;
			content: string;
		}[];
		expect(results[0]?.is_error).toBe(true);
		expect(results[0]?.content).toContain("input schema");
		const calls = JSON.parse(
			await readFile(
				join(root, "baseline/runs/schema/tool-calls.json"),
				"utf8",
			),
		);
		expect(calls).toEqual([]);
	});

	test("a run that fails for another reason than the API keeps the hash of its transcript and its stop (#441)", async () => {
		await rm(root, { recursive: true, force: true });
		const { client } = scripted([
			{
				message: {
					content: [toolUse("t1", "list_files", {})],
					stop_reason: "tool_use",
					usage: usage(3),
					model: "claude-sonnet-5-5",
				},
			},
			{ fail: new TypeError("the harness broke") },
		]);
		await makeRun(client, plan, job, "failed", new Budget(100), {
			root,
			backoffMs: 1,
		});
		const dir = join(root, "baseline/runs/failed");
		const run = JSON.parse(await readFile(join(dir, "run.json"), "utf8"));
		expect(run.error).toBe("the harness broke");
		expect(run.stop).toBe("error");
		expect(run.transcriptSha256).toBe(
			new Bun.CryptoHasher("sha256")
				.update(await readFile(join(dir, "transcript.jsonl")))
				.digest("hex"),
		);
	});

	test("runs with no harness version are shown as the earlier harness, and never share a row with the current one (#441)", async () => {
		const base = {
			implementation: "afora" as const,
			scripted: true,
			model: "m",
			effort: "high",
			checksVersion: 2 as const,
			brief: 2 as const,
			db: "memory" as const,
			checks: [],
			passed: {},
		};
		const results: RunResult[] = [
			{ ...base, run: "old" },
			{ ...base, run: "new", harnessVersion: 2 },
		];
		expect(groupsOf(results).map((g) => g.harnessVersion)).toEqual([1, 2]);
		expect(resultsMarkdown(results)).toContain("| Harness |");
		expect(await metaOf(resolve("runs/claude-code-2"))).toMatchObject({
			harnessVersion: 1,
		});
	});
});

describe("--context cold (#462)", () => {
	const mcpOf = async (tag: string) => {
		const dir = `.tmp/test-cold-${tag}`;
		await mkdir(dir, { recursive: true });
		return connectMcp(dir, "memory");
	};

	test("the plan, the script and the workflow accept it (#462)", async () => {
		expect(planOf(["--context", "cold"], {}).context).toBe("cold");
		expect(() => planOf(["--context", "icy"], {})).toThrow(/cold/);
		const workflow = await readFile(
			resolve("../../.github/workflows/eval-agent-built.yml"),
			"utf8",
		);
		expect(workflow).toContain("options: [full, lean, code, cold, contract]");
	});

	test("the cold prompt holds the brief and one line, and the system prompt is what the server says of itself (#462)", async () => {
		const mcp = await mcpOf("prompt");
		try {
			const instructions = mcp.client.getInstructions();
			expect(instructions).toBeTruthy();
			expect(await systemPrompt(mcp, "memory", 2, "cold")).toBe(
				instructions as string,
			);
			const brief = await briefText(2, "memory");
			const prompt = userPrompt(brief, "cold");
			expect(prompt).toBe(`${COLD_LINE}\n\n${brief}`);
			expect(COLD_LINE.split("\n")).toHaveLength(1);
			// no guide text: neither the guide nor the instructions of the other contexts
			const guide = await mcp.readResource("afora://spec/guide");
			expect(prompt).not.toContain(guide.slice(0, 200));
			expect(prompt).not.toContain(
				agentInstructions("memory", 2).slice(0, 120),
			);
			expect(await systemPrompt(mcp, "memory", 2, "cold")).not.toContain(
				guide.slice(0, 200),
			);
			// the other contexts are unchanged
			expect(userPrompt(brief, "lean")).toBe(brief);
		} finally {
			await mcp.close();
		}
	});

	test("a cold run records its entry tool, the first of the list, and the cheap path is the entry tool before afora_docs (#462)", () => {
		expect(reachedCheapPath(["afora_start", "afora_docs"], "afora_start")).toBe(
			true,
		);
		expect(reachedCheapPath(["afora_docs", "afora_start"], "afora_start")).toBe(
			false,
		);
		expect(reachedCheapPath(["afora_spec_read"], "afora_start")).toBe(false);
		expect(reachedCheapPath([], "afora_start")).toBe(false);
	});

	test("the loop counts a rejected afora_docs call against the cheap path, which tool-calls.json does not show (#462)", async () => {
		const root = resolve(".tmp/test-cold-rejected");
		await rm(root, { recursive: true, force: true });
		let n = 0;
		const client = {
			beta: {
				messages: {
					stream: (params: { tools: { name: string }[] }) => {
						n++;
						return {
							finalMessage: async () =>
								n === 1
									? {
											content: [
												{
													type: "tool_use",
													id: "t1",
													name: "afora_docs",
													input: { about: 5, nonsense: true },
												},
												{
													type: "tool_use",
													id: "t2",
													name: params.tools[0]?.name,
													input: {},
												},
											],
											stop_reason: "tool_use",
											usage: { input_tokens: 1, output_tokens: 1 },
											model: "claude-sonnet-5-5",
										}
									: {
											content: [{ type: "text", text: "Done." }],
											stop_reason: "end_turn",
											usage: { input_tokens: 1, output_tokens: 1 },
											model: "claude-sonnet-5-5",
										},
						};
					},
				},
			},
		} as unknown as Parameters<typeof makeRun>[0];
		await makeRun(
			client,
			{ effort: "high", maxTurns: 4, context: "cold" },
			{
				side: "afora",
				model: "claude-sonnet-5-5",
				brief: 2,
				db: "memory",
				index: 1,
			},
			"rejected",
			new Budget(100),
			{ root, backoffMs: 1 },
		);
		const meta = await metaOf(join(root, "runs/rejected"));
		expect(meta.cheapPath).toBe(false);
	}, 60_000);

	test("a scripted cold run sends the server instructions and records its entry tool and cheap path (#462)", async () => {
		const root = resolve(".tmp/test-cold-run");
		await rm(root, { recursive: true, force: true });
		const sent: { system: unknown; messages: unknown[] }[] = [];
		const seen = { tools: [] as { name: string }[] };
		let n = 0;
		const client = {
			beta: {
				messages: {
					stream: (params: {
						system: unknown;
						messages: unknown[];
						tools: { name: string }[];
					}) => {
						sent.push(structuredClone(params));
						seen.tools = params.tools;
						n++;
						return {
							finalMessage: async () =>
								n === 1
									? {
											content: [
												{
													type: "tool_use",
													id: "t1",
													name: params.tools[0]?.name,
													input: {},
												},
											],
											stop_reason: "tool_use",
											usage: { input_tokens: 1, output_tokens: 1 },
											model: "claude-sonnet-5-5",
										}
									: {
											content: [{ type: "text", text: "Done." }],
											stop_reason: "end_turn",
											usage: { input_tokens: 1, output_tokens: 1 },
											model: "claude-sonnet-5-5",
										},
						};
					},
				},
			},
		} as unknown as Parameters<typeof makeRun>[0];
		await makeRun(
			client,
			{ effort: "high", maxTurns: 4, context: "cold" },
			{
				side: "afora",
				model: "claude-sonnet-5-5",
				brief: 2,
				db: "memory",
				index: 1,
			},
			"cold",
			new Budget(100),
			{ root, backoffMs: 1 },
		);
		const dir = join(root, "runs/cold");
		const run = JSON.parse(await readFile(join(dir, "run.json"), "utf8"));
		const first = seen.tools[0]?.name;
		expect(run.context).toBe("cold");
		expect(run.entryTool).toBe(first);
		const mcp = await mcpOf("system");
		try {
			expect(sent[0]?.system).toBe(mcp.client.getInstructions());
		} finally {
			await mcp.close();
		}
		expect(sent[0]?.messages).toEqual([
			{
				role: "user",
				content: userPrompt(await briefText(2, "memory"), "cold"),
			},
		]);
		const meta = await metaOf(dir);
		expect(meta.context).toBe("cold");
		expect(meta.entryTool).toBe(first);
		expect(meta.cheapPath).toBe(true);
	});

	test("RESULTS.md gives cold its own row and the share of runs that reached the cheap path, the target marked pending (#462)", () => {
		const run = (
			name: string,
			context: "lean" | "cold",
			costUsd: number,
			cheapPath?: boolean,
		): RunResult => ({
			implementation: "afora",
			run: name,
			scripted: true,
			model: "m",
			effort: "high",
			checksVersion: 2,
			harnessVersion: 2,
			brief: 2,
			db: "memory",
			aforaVersion: "27.2.0-beta.1",
			context,
			costUsd,
			...(cheapPath === undefined
				? {}
				: { entryTool: "afora_start", cheapPath }),
			checks: [],
			passed: {},
		});
		const markdown = resultsMarkdown([
			run("l-1", "lean", 0.2),
			run("c-1", "cold", 0.21, true),
			run("c-2", "cold", 0.23, true),
			run("c-3", "cold", 0.3, false),
		]);
		expect(markdown).toMatch(
			/\| m \| high \| 2 \| 2 \| 2 \| memory \| afora \| cold \|/,
		);
		const section = markdown.split("## Cold start")[1]?.split("\n## ")[0] ?? "";
		expect(section).toContain("2/3");
		expect(section).toContain("$0.230");
		expect(section).toContain("$0.200");
		expect(section).toContain("+15.0%");
		expect(section).toContain("pending");
		expect(resultsMarkdown([run("l-1", "lean", 0.2)])).toContain(
			"No run with `--context cold`",
		);
	});

	test("--dry-run prints an estimate for cold, with 10 runs per brief (#462)", async () => {
		const env = { ...process.env };
		delete env.ANTHROPIC_API_KEY;
		delete env.ANTHROPIC_AUTH_TOKEN;
		const before = await runCount();
		const child = Bun.spawn(
			[
				"bun",
				"scripts/eval.ts",
				"--runs",
				"10",
				"--briefs",
				"2,3",
				"--sides",
				"afora",
				"--context",
				"cold",
				"--dry-run",
			],
			{ env, stderr: "pipe", stdout: "pipe" },
		);
		const stdout = await new Response(child.stdout).text();
		expect(await child.exited).toBe(0);
		expect(stdout).toContain("context  cold");
		expect(stdout).toContain(
			"10 runs per side, model, brief and database: 20 runs.",
		);
		expect(stdout).toMatch(/total\s+20\s+~[\d,]+\s+~[\d,]+\s+~[\d,]+/);
		expect(await runCount()).toBe(before);
	}, 60_000);
});

describe("what the server of a run does and where it was built (#462)", () => {
	test('a run records its commit and "repairs" only when the server exports repairSpec; the dry run shows them', async () => {
		expect(await serverRepairs(async () => ({ repairSpec: () => {} }))).toBe(
			true,
		);
		expect(await serverRepairs(async () => ({}))).toBe(false);
		expect(
			await serverRepairs(async () => Promise.reject(new Error("x"))),
		).toBe(false);
		const dir = resolve(".tmp/test-repairs");
		await rm(dir, { recursive: true, force: true });
		await mkdir(dir, { recursive: true });
		await writeRunJson(dir, {
			brief: 2,
			db: "memory",
			model: "m",
			effort: "high",
		});
		const json = JSON.parse(await readFile(join(dir, "run.json"), "utf8"));
		expect(json.repairs).toBe(await serverRepairs());
		expect(typeof json.repairs).toBe("boolean");
		expect(json.commit).toBe(checkoutCommit());
		const env = { ...process.env };
		delete env.ANTHROPIC_API_KEY;
		const child = Bun.spawn(
			[
				"bun",
				"scripts/eval.ts",
				"--runs",
				"1",
				"--sides",
				"afora",
				"--dry-run",
			],
			{ env, stderr: "pipe", stdout: "pipe" },
		);
		const stdout = await new Response(child.stdout).text();
		expect(await child.exited).toBe(0);
		expect(stdout).toMatch(
			/build\s+afora \S+, commit [0-9a-f]{40}, repairs (yes|no)/,
		);
	}, 60_000);
});

describe("the review of #511", () => {
	test("every table of RESULTS.md has the same number of cells in its header, its separator and its rows", async () => {
		const results: RunResult[] = [
			{
				implementation: "afora",
				run: "a",
				scripted: true,
				model: "m",
				effort: "high",
				checksVersion: 2,
				harnessVersion: 2,
				brief: 2,
				db: "memory",
				aforaVersion: "27.2.0",
				context: "cold",
				costUsd: 0.2,
				unparsedInputs: 1,
				entryTool: "t",
				cheapPath: true,
				toolCosts: [{ tool: "t", costUsd: 0.01 }],
				checks: [],
				passed: {},
			},
			{
				implementation: "afora",
				run: "b",
				scripted: true,
				model: "m",
				effort: "high",
				checksVersion: 2,
				harnessVersion: 2,
				brief: 2,
				db: "memory",
				aforaVersion: "27.2.0",
				context: "lean",
				costUsd: 0.1,
				checks: [],
				passed: {},
			},
		];
		const lines = resultsMarkdown(results).split("\n");
		const cells = (line: string) => line.replace(/\\\|/g, "").split("|").length;
		let tables = 0;
		for (let i = 0; i < lines.length; i++) {
			if (
				!/^\| .*\|$/.test(lines[i] ?? "") ||
				!/^\|( --- \|)+$/.test(lines[i + 1] ?? "")
			)
				continue;
			tables++;
			let j = i + 2;
			expect(cells(lines[i + 1] as string)).toBe(cells(lines[i] as string));
			while ((lines[j] ?? "").startsWith("|")) {
				expect(cells(lines[j] as string)).toBe(cells(lines[i] as string));
				j++;
			}
		}
		expect(tables).toBeGreaterThanOrEqual(5);
		expect(resultsMarkdown(results)).toContain(
			"## Tool inputs that did not parse",
		);
	});

	test("undeclared keys are not an error of the schema check, on either side; the excerpt of a bad input is bounded", () => {
		const check = inputCheckers([
			{
				name: "t",
				description: "",
				input_schema: {
					type: "object",
					properties: { a: { type: "string" } },
					required: ["a"],
					additionalProperties: false,
				},
			},
		]).get("t");
		expect(check?.({ a: "x", extra: 1 })).toBeUndefined();
		expect(check?.({ a: 1 })).toContain("a");
	});
});
