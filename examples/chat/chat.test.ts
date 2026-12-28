import { beforeAll, describe, expect, mock, test } from "bun:test";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { fakeModel } from "@afora/ai/testing";
import {
	type CodegenOptions,
	extractSpec,
	generate,
	loadSpec,
} from "@afora/codegen";
import { jwtOf } from "@afora/core/adapters";
import { formulas, services, stages } from "./catalogs.ts";

const SECRET = "a-test-secret-of-at-least-32-characters";
const SYSTEM = "You help with the notes of the caller.";
process.env.JWT_SECRET = SECRET;
process.env.CHAT_SYSTEM = SYSTEM;
const jwt = jwtOf({ secret: SECRET });

/** The model of the test, in place of that of Anthropic: no network. */
const model = fakeModel((request) =>
	request.messages.at(-1)?.role === "user" &&
	request.messages.at(-1)?.content === "Note: buy milk"
		? {
				toolCalls: [{ id: "1", name: "desk_create", input: { title: "milk" } }],
			}
		: { text: "Done." },
);
mock.module(join(import.meta.dir, "src/model.ts"), () => ({
	model: () => model,
}));

const { App } = await import("./src/domain");
const catalogs = { formulas, services, stages } as unknown as CodegenOptions;

// biome-ignore lint/suspicious/noExplicitAny: test helper reading JSON bodies
type Json = any;

let api: ReturnType<typeof App.outputs.Api.build>;

beforeAll(async () => {
	// `App` itself, not a copy of `testApplicationOf`: the tools of `tools.ts`
	// act on the application they name.
	await App.start();
	api = App.outputs.Api.build();
});

/** Calls the API as `subject`. */
async function as(
	subject: string,
	method: string,
	path: string,
	body?: object,
) {
	const response = await api.request(path, {
		method,
		headers: {
			authorization: `Bearer ${await jwt.sign({ subject })}`,
			accept: "text/event-stream, application/json",
			...(body !== undefined && { "content-type": "application/json" }),
		},
		...(body !== undefined && { body: JSON.stringify(body) }),
	});
	return { status: response.status, text: await response.text() };
}

const json = (text: string): Json => JSON.parse(text);

describe("a chat in afora.json", () => {
	test("answers in parts, runs a tool as the caller and keeps the thread theirs (#676)", async () => {
		const { item } = json((await as("ana", "POST", "/threads", {})).text);
		const sent = await as("ana", "POST", `/threads/${item.id}/messages`, {
			text: "Note: buy milk",
		});
		expect(sent.status).toBe(200);
		expect(sent.text).toContain('{"tool":"desk_create"}');
		expect(json((await as("ana", "GET", "/notes")).text).items).toHaveLength(1);
		expect(json((await as("bia", "GET", "/notes")).text).items).toEqual([]);
		expect(model.requests[0]?.system).toBe(SYSTEM);
		expect(sent.text).not.toContain(SYSTEM);
		const stored = await as("ana", "GET", `/threads/${item.id}/messages`);
		expect(json(stored.text).items.map((each: Json) => each.role)).toEqual([
			"assistant",
			"user",
		]);
		expect((await as("bia", "GET", `/threads/${item.id}`)).status).toBe(404);
	});

	test("the code in src/domain is what afora.json generates (#676)", async () => {
		const spec = await loadSpec(join(import.meta.dir, "afora.json"));
		const files = generate(spec.spec, spec.extended, catalogs);
		for (const { path, contents } of files) {
			expect(await readFile(join(import.meta.dir, path), "utf8")).toBe(
				contents,
			);
		}
		expect(await readdir(join(import.meta.dir, "src/domain"))).toHaveLength(
			files.length,
		);
	});

	test("the application is extracted back, with the variable and not its value (#676)", () => {
		// What is written by hand is imported as it is.
		const back = JSON.stringify(
			extractSpec(App, {
				...catalogs,
				imports: {
					"services.model": "../model.ts#model",
					"services.chatTools": "../tools.ts#chatTools",
				},
			}),
		);
		expect(back).toContain('"env":"CHAT_SYSTEM"');
		expect(back).not.toContain(SYSTEM);
	});

	test("the served contract has nothing of the system prompt (#676)", async () => {
		expect((await as("ana", "GET", "/openapi.json")).text).not.toContain(
			SYSTEM,
		);
	});
});
