/**
 * What the tools of `mcpTools` give for each kind of operation: definitions,
 * results, problems and what reaches `invoke`. Written before the tools moved
 * to `operationToolsOf` of the core, so that the move changes nothing.
 */
import { describe, expect, test } from "bun:test";
import {
	applicationOf,
	blueprintOf,
	commandOf,
	ExceptionLayers,
	exceptionOf,
	listOf,
	outputOf,
	serviceOf,
	useCaseOf,
	variantOf,
} from "@afora/core";
import { IdempotencyKey, idempotencyKeysOf } from "@afora/core/experimental";
import {
	type McpCallExtra,
	type McpTools,
	type McpToolsHooks,
	type McpToolsOptions,
	mcpTools,
} from "../src/index";

const seen: unknown[] = [];
const Probe = serviceOf<true>("probe");

class Profile extends useCaseOf({
	name: "Profile",
	description: "The profile of a person.",
	blueprint: blueprintOf((ctx) => ({ owner: ctx.string })),
	response: blueprintOf((ctx) => ({ owner: ctx.string })),
	access: { owner: { input: "owner" } },
	dependencies: { probe: Probe },
}) {
	override async execute() {
		return { owner: this.input.owner };
	}
}
class Verified extends useCaseOf({
	name: "Verified",
	blueprint: blueprintOf(() => ({})),
	response: blueprintOf((ctx) => ({ by: ctx.string })),
	context: blueprintOf((ctx) => ({ userId: ctx.string })),
	access: {
		scopes: ["a", "b"],
		verified: true,
		context: { userId: "subject" },
	},
	dependencies: { probe: Probe },
}) {
	override async execute() {
		return { by: this.context.userId };
	}
}
class Open extends useCaseOf({
	name: "Open",
	blueprint: blueprintOf((ctx) => ({ size: ctx.optionalOf(ctx.number) })),
	response: listOf(
		blueprintOf((ctx) => ({
			name: ctx.string,
			secret: ctx.password,
			token: ctx.optionalOf(ctx.password),
		})),
	),
	context: blueprintOf((ctx) => ({ limit: ctx.optionalOf(ctx.number) })),
	access: { public: true },
	deprecated: true,
	dependencies: { probe: Probe },
}) {
	override async execute() {
		return [
			{
				name: `size ${this.input.size} limit ${this.context.limit}`,
				secret:
					"$argon2id$v=19$m=65536,t=2,p=1$c29tZXNhbHQ$c29tZWhhc2g" as never,
			},
		];
	}
}
const Secretive = blueprintOf((ctx) => ({
	password: ctx.password,
	nested: blueprintOf((inner) => ({ tags: inner.list.string })),
}));
class Shapes extends useCaseOf({
	name: "Shapes",
	blueprint: blueprintOf((ctx) => ({
		file: ctx.optionalOf(ctx.file),
		shape: variantOf("kind", {
			circle: blueprintOf((inner) => ({ radius: inner.number })),
			square: blueprintOf((inner) => ({ side: inner.number })),
		}),
	})),
	response: Secretive,
	route: { method: "post", path: "/shapes" },
	idempotent: true,
}) {
	override async execute() {
		return {
			password:
				"$argon2id$v=19$m=65536,t=2,p=1$c29tZXNhbHQ$c29tZWhhc2g" as never,
			nested: { tags: ["x"] },
		};
	}
}
const Gone = exceptionOf({
	layer: ExceptionLayers.UseCase,
	name: "Gone",
	message: "It is gone.",
});
class Fails extends useCaseOf({
	name: "Fails",
	blueprint: blueprintOf((ctx) => ({ how: ctx.string })),
	response: blueprintOf((ctx) => ({ ok: ctx.boolean })),
	errors: [Gone],
	limits: [{ max: 2, per: "input.how", window: { minutes: 1 } }],
}) {
	override async execute() {
		if (this.input.how === "declared") throw new Gone({ source: "Fails" });
		if (this.input.how === "crash") throw new Error("MARKED-SECRET");
		return { ok: true };
	}
}

const Keys = idempotencyKeysOf();
const Behavior = commandOf({
	name: "Behavior",
	useCases: {
		profile: Profile,
		verified: Verified,
		open: Open,
		shapes: Shapes,
		fails: Fails,
	},
});
const app = applicationOf({
	name: "Behavior",
	commands: { Behavior },
	exceptions: { Gone },
	repositories: { Keys },
	entities: { IdempotencyKey },
	idempotency: { repository: Keys },
	services: {
		probe: (scope) => {
			seen.push({
				principal: scope.principal,
				native: scope.native,
				context: scope.context,
			});
			return true as const;
		},
	},
});

const build = (options: Partial<McpToolsOptions> = {}, hooks?: McpToolsHooks) =>
	outputOf({
		name: "Behavior",
		commands: Object.values(app.commands),
		statuses: { Gone: 410 },
		pipe: [
			mcpTools(
				{
					name: "behavior",
					version: "1.0.0",
					context: { limit: "x-limit" },
					...options,
				},
				hooks,
			),
		],
	}).build() as McpTools;

const ids = (value: unknown) =>
	JSON.parse(
		JSON.stringify(value ?? null).replace(
			/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g,
			"<id>",
		),
	);
const shown = async (
	mcp: McpTools,
	name: string,
	args?: unknown,
	extra?: McpCallExtra,
) => ids(await mcp.call(name, args, extra));

const person = { subject: "u1", scopes: ["a", "b"], emailVerified: true };

describe("what mcpTools gives for each kind of operation", () => {
	test("its definitions (#370)", () => {
		const mcp = build({ prefix: "p." });
		expect(mcp.tools).toMatchSnapshot();
		expect(mcp.tools.every((tool) => Object.isFrozen(tool))).toBe(true);
		expect(build({ include: ["Behavior.fails"] }).tools).toMatchSnapshot();
	});

	test("its results and problems (#370)", async () => {
		const mcp = build();
		const [profile, verified, open, shapes, fails] = mcp.tools.map(
			(tool) => tool.name,
		) as [string, string, string, string, string];
		seen.length = 0;
		const results = {
			anonymous: await shown(mcp, profile, { owner: "u1" }),
			owner: await shown(mcp, profile, { owner: "u1" }, { principal: person }),
			notOwner: await shown(
				mcp,
				profile,
				{ owner: "u2" },
				{ principal: person },
			),
			nullPrincipal: await shown(mcp, profile, {}, { principal: null }),
			verified: await shown(mcp, verified, {}, { principal: person }),
			unverified: await shown(
				mcp,
				verified,
				{},
				{ principal: { ...person, emailVerified: false } },
			),
			noScope: await shown(
				mcp,
				verified,
				{},
				{ principal: { subject: "u1", scopes: [] } },
			),
			open: await shown(mcp, open, undefined, {
				principal: person,
				values: { "x-limit": "3" },
			}),
			invalid: await shown(mcp, open, { size: "big", other: 1 }),
			shapes: await shown(mcp, shapes, {
				shape: { kind: "circle", radius: 1 },
			}),
			again: await shown(mcp, shapes, {
				shape: { kind: "circle", radius: 1 },
			}),
			file: await shown(mcp, shapes, {
				file: "text",
				shape: { kind: "nope" },
			}),
			ok: await shown(mcp, fails, { how: "ok" }),
			declared: await shown(mcp, fails, { how: "declared" }),
			crash: await shown(mcp, fails, { how: "crash" }),
			first: await shown(mcp, fails, { how: "limited" }),
			second: await shown(mcp, fails, { how: "limited" }),
			limited: await shown(mcp, fails, { how: "limited" }),
			unknown: await shown(mcp, "nope", {}),
		};
		expect(results).toMatchSnapshot();
		expect(ids(seen)).toMatchSnapshot();
	});

	test("what its authenticator is asked, and how it fails (#370)", async () => {
		const asked: unknown[] = [];
		const extra = { values: { who: "u1" } };
		const mcp = build(
			{},
			{
				authenticator: (request) => {
					asked.push([
						request.operation.id,
						request.header("who"),
						request.cookie("who"),
						request.native === extra,
					]);
					const how = request.header("who");
					if (how === "throw") throw new Error("MARKED-SECRET");
					return how ? { subject: how, scopes: [] } : null;
				},
			},
		);
		const [profile, , open] = mcp.tools.map((tool) => tool.name) as string[];
		expect(await shown(mcp, profile as string, { owner: "u1" }, extra)).toEqual(
			expect.objectContaining({ structuredContent: { owner: "u1" } }),
		);
		await shown(mcp, open as string, {}, extra);
		const failed = await shown(
			mcp,
			profile as string,
			{ owner: "u1" },
			{ values: { who: "throw" } },
		);
		expect(failed).toMatchSnapshot();
		expect(JSON.stringify(failed)).not.toContain("MARKED");
		expect(asked).toMatchSnapshot();
	});

	test("two calls at once keep their callers apart (#370)", async () => {
		const mcp = build(
			{},
			{
				authenticator: async (request) => {
					const who = request.header("who") as string;
					await Bun.sleep(who === "slow" ? 10 : 1);
					return { subject: who, scopes: [] };
				},
			},
		);
		const name = mcp.tools[0]?.name as string;
		const results = await Promise.all(
			["slow", "fast"].map((who) =>
				mcp.call(name, { owner: who }, { values: { who } }),
			),
		);
		expect(results.map((result) => result.structuredContent)).toEqual([
			{ owner: "slow" },
			{ owner: "fast" },
		]);
	});
});
