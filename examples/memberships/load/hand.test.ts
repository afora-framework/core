import { Database } from "bun:sqlite";
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { type Json, SECRET, worldOf } from "../harness.ts";
import { databaseOf } from "../src/database.ts";
import { judge } from "./budgets.ts";
import { runCost } from "./compare.ts";
import { handApp } from "./hand.ts";
import { type Scratch, scratch } from "./scratch.ts";

let database: Scratch;
/** Every statement either side prepared since it was last emptied. */
const statements: string[] = [];
const prototype = Database.prototype as unknown as {
	prepare(sql: string, ...rest: unknown[]): unknown;
};
const prepare = prototype.prepare;

beforeAll(async () => {
	database = await scratch("sqlite");
	prototype.prepare = function (sql, ...rest) {
		// Only the table of a column is left out: the statement is the same.
		statements.push(sql.replace(/"[a-z_]+"\./g, "").toLowerCase());
		return prepare.call(this, sql, ...rest);
	};
});
afterAll(async () => {
	prototype.prepare = prepare;
	await database.drop();
});

/** A body with the ids and times of its own run made alike. */
const alike = (body: Json) =>
	JSON.parse(
		JSON.stringify(body)
			.replace(/[0-9a-f]{8}-[0-9a-f-]{27}/g, "an-id")
			.replace(/\d{4}-\d\d-\d\dT[\d:.]+Z/g, "a-time"),
	);

describe("the routes by hand", () => {
	test("the hand-written routes answer as the application does (#694)", async () => {
		const world = await worldOf({ store: databaseOf(database.url) });
		const member = await world.member("ana");
		const writer = await world.writer("eve");
		const stranger = await world.reader("bia");
		const hand = handApp(new Database(database.url), SECRET);
		const api = world.app.outputs.Api.build();

		/** The same request to both, and what each one prepared for it. */
		async function both(
			method: string,
			path: string,
			{
				token,
				body,
				type = "application/json",
			}: { token?: string; body?: string; type?: string } = {},
		) {
			const init = {
				method,
				headers: {
					...(token && { authorization: `Bearer ${token}` }),
					...(body !== undefined && { "content-type": type }),
				},
				...(body !== undefined && { body }),
			};
			statements.length = 0;
			const own = await api.request(`/api${path}`, init);
			const ownStatements = statements.splice(0);
			const by = await hand.request(`/api${path}`, init);
			const handStatements = statements.splice(0);
			const ownBody = (await own.json()) as Json;
			const byBody = (await by.json()) as Json;
			const sent = `${method} ${path} ${type} ${body?.slice(0, 80)}`;
			expect([sent, by.status]).toEqual([sent, own.status]);
			expect(by.headers.get("content-type")?.split(";")[0]).toBe(
				own.headers.get("content-type")?.split(";")[0] as string,
			);
			expect(Object.keys(byBody)).toEqual(Object.keys(ownBody));
			return {
				status: own.status,
				own: ownBody,
				by: byBody,
				ownStatements,
				handStatements,
			};
		}

		const draft = { title: " First ", body: "Hello, members." };
		const written = JSON.stringify(draft);
		for (const [method, path, token, body] of [
			["GET", "/plans"],
			["GET", "/plans?limit=100&offset=1"],
			["GET", "/memberships/mine", member.reader.token],
			["POST", "/editions", writer.token, written],
		] as const) {
			const got = await both(method, path, { token, body });
			expect(got.status).toBe(200);
			expect(alike(got.by)).toEqual(alike(got.own));
			expect(got.handStatements).toEqual(got.ownStatements);
			expect(got.ownStatements.length).toBeGreaterThan(0);
		}

		const post = (body: string, type?: string, token = writer.token) =>
			both("POST", "/editions", { token, body, type });
		const refusals: ReadonlyArray<[number, () => ReturnType<typeof both>]> = [
			[401, () => both("GET", "/memberships/mine")],
			[401, () => both("POST", "/editions", { body: written })],
			[403, () => post(written, undefined, member.reader.token)],
			[404, () => both("GET", "/memberships/mine", { token: stranger.token })],
			...[
				{ ...draft, status: "sent" },
				{ ...draft, title: "   " },
				{ ...draft, body: "   " },
				{ ...draft, title: "a".repeat(201) },
				{ ...draft, title: "a\u0001b" },
				{ title: "No body" },
			].map((input): [number, () => ReturnType<typeof both>] => [
				400,
				() => post(JSON.stringify(input)),
			]),
			[400, () => post("{")],
			[415, () => post(written, "text/plain")],
			...[
				"limit=101",
				"limit=100000",
				"limit=-1",
				"limit=abc",
				"limit=",
				"offset=-1",
				"bad=1",
			].map((query): [number, () => ReturnType<typeof both>] => [
				400,
				() => both("GET", `/plans?${query}`),
			]),
		];
		// One at a time: the statements are collected in one list.
		for (const [status, send] of refusals) {
			expect((await send()).status).toBe(status);
		}
		await world.app.stop();
	}, 30_000);

	// Runs the application under load: in the `load` job of the CI.
	test.skipIf(!process.env.MEMBERSHIPS_LOAD)(
		"cost is over its limit when a route is slowed (#694)",
		async () => {
			const measured = await runCost({
				routes: ["plans"],
				variant: "slow",
				requests: 200,
				pairs: 5,
				warmup: 200,
			});
			const [verdict] = judge({ cost: { plans: measured.plans.ratio } }, [
				"cost",
			]);
			expect(verdict).toMatchObject({ budget: "cost", ok: false });
		},
		60_000,
	);
});
