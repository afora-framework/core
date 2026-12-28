/**
 * What a client is told of the flags (#373): the visible ones, their schemas
 * in the served contract and their values at a path of their own.
 */
import { afterAll, describe, expect, test } from "bun:test";
import { flagOf } from "../../src/core/flags/flag";
import { inMemoryFlags } from "../../src/core/flags/providers";
import type { Principal } from "../../src/core/use-case/types/access.interface";
import {
	applicationOf,
	blueprintOf,
	clientOf,
	commandOf,
	contractOf,
	handlerTransport,
	outputOf,
	useCaseOf,
} from "../../src/index";
import { enumOf } from "../../src/std/properties/enum";
import { BooleanProperty } from "../../src/std/properties/primitives";

// Imported by a path the type check does not follow: see flag-access.test.ts.
const sinkOf = async (path: string, name: string) =>
	(await import(`../../packages/${path}`))[name] as (
		options: object,
		hooks?: object,
	) => unknown;

const codegen = (name: string) => sinkOf("codegen/src/index.ts", name);
const validateSpec = (await codegen("validateSpec")) as unknown as (
	spec: object,
) => unknown[];
const generateClient = (await codegen("generateClient")) as unknown as (
	spec: object,
) => { files: unknown; issues: unknown[] };

const elysia = await sinkOf("elysia/src/index.ts", "elysia");
const express = await sinkOf("express/src/index.ts", "express");
const fastify = await sinkOf("fastify/src/index.ts", "fastify");
const hono = await sinkOf("hono/src/index.ts", "hono");

const newCheckout = flagOf({
	name: "newCheckout",
	field: BooleanProperty,
	default: false,
	visible: true,
});
const theme = flagOf({
	name: "theme",
	field: enumOf(["light", "dark"]),
	default: "light",
	visible: true,
});
const hidden = flagOf({
	name: "secretReports",
	field: BooleanProperty,
	default: false,
});

const Empty = blueprintOf(() => ({}));
const Done = blueprintOf((ctx) => ({ ran: ctx.boolean }));

const principals: Record<string, Principal> = {
	ana: { subject: "ana", scopes: ["read"], claims: { org: "acme" } },
	bia: { subject: "bia", scopes: ["read"], claims: { org: "other" } },
};
const authenticator = ({
	header,
}: {
	header(name: string): string | undefined;
}) => principals[header("x-user") ?? ""] ?? null;

async function appOf(failing = false) {
	const flags = inMemoryFlags();
	await flags.save(newCheckout, {
		rules: [{ when: { subjects: ["ana"] }, value: true }],
	});
	await flags.save(theme, {
		rules: [{ when: { tenants: ["acme"] }, value: "dark" }],
	});
	await flags.save(hidden, { rules: [{ value: true }] });
	class Reports extends useCaseOf({
		name: "Reports",
		blueprint: Empty,
		response: Done,
		route: { method: "post", path: "/reports" },
		access: { public: true, flag: "secretReports" },
		flags: [hidden],
	}) {
		async execute() {
			return { ran: true };
		}
	}
	class Mine extends useCaseOf({
		name: "Mine",
		blueprint: Empty,
		response: Done,
		context: blueprintOf((ctx) => ({ org: ctx.string })),
		route: { method: "post", path: "/mine" },
		access: {
			scopes: ["read"],
			tenant: { context: "org" },
			context: { org: "claims.org" },
		},
	}) {
		async execute() {
			return { ran: true };
		}
	}
	const Things = commandOf({
		name: "Things",
		useCases: { reports: Reports, mine: Mine },
	});
	const app = applicationOf({
		name: "told",
		flags: { newCheckout, theme, secretReports: hidden },
		flagProvider: failing
			? {
					rulesOf: async () => {
						throw new Error("down");
					},
				}
			: flags,
		useCases: { Reports, Mine },
		commands: { Things },
	});
	return app.commands.Things;
}

const closers: (() => void)[] = [];
afterAll(() => {
	for (const close of closers) close();
});

type Get = (path: string, user?: string) => Promise<Response>;

const options = {
	contracts: { access: "all" },
	docs: { path: "/openapi.json", info: { title: "t", version: "1" } },
};

const headersOf = (user: string | undefined): Record<string, string> =>
	user === undefined ? {} : { "x-user": user };

const SINKS: Record<string, (command: unknown) => Get> = {
	hono: (command) => {
		const served = build(command, hono(options, { authenticator })) as {
			request(path: string, init: RequestInit): Promise<Response>;
		};
		return async (path, user) =>
			served.request(path, { headers: headersOf(user) });
	},
	express: (command) => {
		const served = build(command, express(options, { authenticator })) as {
			listen(port: number): { address(): { port: number }; close(): void };
		};
		const server = served.listen(0);
		closers.push(() => server.close());
		return (path, user) =>
			fetch(`http://127.0.0.1:${server.address().port}${path}`, {
				headers: headersOf(user),
			});
	},
	fastify: (command) => {
		const served = build(command, fastify(options, { authenticator })) as {
			inject(request: object): Promise<{
				statusCode: number;
				body: string;
				headers: Record<string, string>;
			}>;
		};
		return async (path, user) => {
			const { statusCode, body, headers } = await served.inject({
				url: path,
				headers: headersOf(user),
			});
			return new Response(body, {
				status: statusCode,
				headers: { "cache-control": headers["cache-control"] ?? "" },
			});
		};
	},
	elysia: (command) => {
		const served = build(command, elysia(options, { authenticator })) as {
			handle(request: Request): Promise<Response>;
		};
		return (path, user) =>
			served.handle(
				new Request(`http://localhost${path}`, { headers: headersOf(user) }),
			);
	},
};

function build(command: unknown, stage: unknown) {
	return outputOf({
		name: "Things",
		commands: [command as never],
		pipe: [stage as never],
	}).build() as never;
}

const PATH = "/.afora/contracts";

describe.each(Object.keys(SINKS))("flags to a client through %s", (sink) => {
	const getOf = async (failing = false) =>
		(SINKS[sink] as (command: unknown) => Get)(await appOf(failing));

	test("the visible ones, evaluated for who asks, never stored (#373)", async () => {
		const get = await getOf();
		const values = async (user?: string) => {
			const answer = await get(`${PATH}/flags`, user);
			expect(answer.status).toBe(200);
			expect(answer.headers.get("cache-control")).toBe("private, no-store");
			return answer.json();
		};
		expect(await values("ana")).toEqual({ newCheckout: true, theme: "dark" });
		expect(await values("bia")).toEqual({ newCheckout: false, theme: "light" });
		expect(await values()).toEqual({ newCheckout: false, theme: "light" });
	});

	test("the name of an invisible flag is told nowhere (#373)", async () => {
		const get = await getOf();
		const contract = await (await get(PATH)).text();
		const document = JSON.parse(contract);
		expect(document.useCases.Flags).toEqual({
			route: { method: "get", path: `${PATH}/flags` },
			input: { fields: {} },
			response: {
				fields: {
					newCheckout: "boolean",
					theme: { enum: ["light", "dark"] },
				},
			},
		});
		expect(validateSpec(document)).toEqual([]);
		const client = generateClient(document);
		expect(client.issues).toEqual([]);
		expect(JSON.stringify(client.files)).toContain("export const Flags");
		expect(JSON.parse(contract).useCases.Reports).toBeDefined();
		for (const text of [
			contract,
			await (await get("/openapi.json")).text(),
			await (await get(`${PATH}/flags`, "ana")).text(),
			await (await get("/nothing")).text(),
		]) {
			expect(text).not.toContain("secretReports");
		}
	});

	test("a provider that fails tells the defaults (#373)", async () => {
		const get = await getOf(true);
		expect(await (await get(`${PATH}/flags`, "ana")).json()).toEqual({
			newCheckout: false,
			theme: "light",
		});
	});

	test("the typed client reads them (#373)", async () => {
		const get = await getOf();
		const Flags = contractOf({
			name: "Flags",
			route: { method: "get", path: `${PATH}/flags` },
			blueprint: Empty,
			response: blueprintOf((ctx) => ({
				newCheckout: ctx.boolean,
				theme: ctx.string,
			})),
		});
		const client = clientOf(
			{ Flags },
			{
				transport: handlerTransport({
					fetch: (request) => get(new URL(request.url).pathname, "ana"),
				}),
			},
		);
		expect({ ...(await client.Flags({})) }).toEqual({
			newCheckout: true,
			theme: "dark",
		});
	});
});

test("a use case named Flags cannot be served beside visible flags (#373)", () => {
	const served = (flag: typeof newCheckout | typeof hidden) => {
		class Own extends useCaseOf({
			name: "Flags",
			blueprint: Empty,
			response: Empty,
			route: { method: "post", path: "/own" },
			access: { public: true },
		}) {
			async execute() {
				return {};
			}
		}
		const Things = commandOf({ name: "Things", useCases: { own: Own } });
		const app = applicationOf({
			name: "clash",
			flags: { [flag.name]: flag },
			useCases: { Flags: Own },
			commands: { Things },
		});
		return outputOf({
			name: "Things",
			commands: [app.commands.Things],
			pipe: [hono({ contracts: {} }, { authenticator }) as never],
		}).build();
	};
	expect(() => served(newCheckout)).toThrow('use case "Flags"');
	expect(() => served(hidden)).not.toThrow();
});

test("an application with no visible flag serves no path for them (#373)", async () => {
	class Ping extends useCaseOf({
		name: "Ping",
		blueprint: Empty,
		response: Done,
		steps: [{ return: { ran: true } }],
	}) {}
	const app = applicationOf({
		name: "quiet",
		flags: { secretReports: hidden },
		useCases: { Ping },
		commands: { Quiet: commandOf({ name: "Quiet", useCases: { ping: Ping } }) },
	});
	const get = (SINKS.hono as (command: unknown) => Get)(app.commands.Quiet);
	expect((await get(`${PATH}/flags`)).status).toBe(404);
	expect((await (await get(PATH)).json()) as object).not.toHaveProperty(
		"flags",
	);
});

test("a visible flag cannot hold a sensitive value (#373)", () => {
	expect(() =>
		flagOf({
			name: "key",
			blueprint: blueprintOf((ctx) => ({
				token: ctx.optionalOf(ctx.password),
			})),
			default: {},
			visible: true,
		}),
	).toThrow("sensitive");
});
