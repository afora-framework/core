import { beforeAll, expect, test } from "bun:test";
import { testApplicationOf } from "@afora/core/testing";
import { migrateDatabase } from "../src/db.ts";
import { App, Register, User, UserAlreadyExists } from "../src/domain";

// Applies the migrations of drizzle/ to the database of DATABASE_URL.
beforeAll(async () => {
	await migrateDatabase();
});

// The database is kept between runs, so each run registers an email of its own.
const run = crypto.randomUUID();

const ana = {
	name: "Ana",
	email: `  Ana-${run}@Example.COM `,
	plainPassword: "Str0ng!Pass",
};

test("POST /api/users registers a user, with the password masked", async () => {
	await using app = await testApplicationOf(App);
	const response = await app.outputs.Api.build().request("/api/users", {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: JSON.stringify(ana),
	});
	const { user } = (await response.json()) as { user: Record<string, unknown> };

	expect(response.status).toBe(201);
	expect(user.email).toBe(`ana-${run}@example.com`);
	expect(user.password).toBe("********");
});

test("Register refuses an email that is taken", async () => {
	const taken = new User({
		name: "Ana",
		email: "ana@example.com",
		password:
			"$argon2id$v=19$m=65536,t=2,p=1$c2FsdHNhbHQ$aGFzaGhhc2hoYXNoaGFzaA",
	});
	// execute replaces a dependency for this call only: no store is touched.
	const registering = new Register(ana).execute({
		users: { findByEmail: async () => taken },
	});

	await expect(registering).rejects.toBeInstanceOf(UserAlreadyExists);
});
