import { afterAll, beforeAll, expect, test } from "bun:test";
import { testApplicationOf } from "@afora/core/testing";
import { DeleteTableCommand } from "@aws-sdk/client-dynamodb";
import { createTable } from "../scripts/create-table";
import { App, Register, User, UserAlreadyExists } from "../src/domain";
import { client, table } from "../src/dynamodb";

// A table of its own for this run, on DynamoDB Local (see README.md).
beforeAll(() => createTable(client, table));
afterAll(() => client.send(new DeleteTableCommand({ TableName: table })));

const ana = {
	name: "Ana",
	email: "  Ana@Example.COM ",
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
	expect(user.email).toBe("ana@example.com");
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
