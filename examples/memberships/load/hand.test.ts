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

		async function both(
			method: string,
			path: string,
			token?: string,
			body?: unknown,
		) {
			statements.length = 0;
			const own = await world.fetch(method, path, { token, body });
			const ownStatements = statements.splice(0);
			const by = await hand.request(`/api${path}`, {
				method,
				headers: {
					...(token && { authorization: `Bearer ${token}` }),
					...(body !== undefined && { "content-type": "application/json" }),
				},
				...(body !== undefined && { body: JSON.stringify(body) }),
			});
			const answer = (await by.json()) as Json;
			expect(by.status).toBe(own.status);
			expect(by.headers.get("content-type")).toContain(
				own.type.split(";")[0] as string,
			);
			expect(Object.keys(answer)).toEqual(Object.keys(own.body));
			return { own, answer, ownStatements, handStatements: [...statements] };
		}

		const written = { title: " First ", body: "Hello, members." };
		for (const [method, path, token, body] of [
			["GET", "/plans"],
			["GET", "/memberships/mine", member.reader.token],
			["POST", "/editions", writer.token, written],
		] as const) {
			const got = await both(method, path, token, body);
			expect(got.own.status).toBe(200);
			expect(alike(got.answer)).toEqual(alike(got.own.body));
			expect(got.handStatements).toEqual(got.ownStatements);
			expect(got.ownStatements.length).toBeGreaterThan(0);
		}

		const refusals = [
			[401, await both("GET", "/memberships/mine")],
			[401, await both("POST", "/editions", undefined, written)],
			[403, await both("POST", "/editions", member.reader.token, written)],
			[
				400,
				await both("POST", "/editions", writer.token, {
					...written,
					status: "sent",
				}),
			],
			[404, await both("GET", "/memberships/mine", stranger.token)],
		] as const;
		for (const [status, got] of refusals) {
			expect(got.own.status).toBe(status);
		}
		await world.app.stop();
	}, 30_000);

	test("cost is over its limit when a route is slowed (#694)", async () => {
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
	}, 60_000);
});
