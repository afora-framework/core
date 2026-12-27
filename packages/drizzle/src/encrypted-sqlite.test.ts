import { Database } from "bun:sqlite";
import { expect, test } from "bun:test";
import {
	applicationOf,
	blueprintOf,
	entityOf,
	repositoryOf,
} from "@afora/core";
import { aesGcmCipher } from "@afora/core/experimental";
import { drizzle } from "drizzle-orm/bun-sqlite";
import { integer, sqliteTable, text } from "drizzle-orm/sqlite-core";
import {
	COLUMNS,
	encryptedRowCases,
	watched,
} from "../../../tests/support/encrypted-rows";
import { drizzleProvider, drizzleTableOf } from "./index";

const DATES = ["createdAt", "updatedAt", "deletedAt"];

encryptedRowCases("SQLite", async () => {
	const client = new Database(":memory:");
	const columns = [...DATES, ...COLUMNS];
	client.run(
		`create table client (id text primary key, ${columns.map((column) => `"${column}" text`).join(", ")}, "$v" integer)`,
	);
	const Client = sqliteTable("client", {
		id: text("id").primaryKey(),
		...Object.fromEntries(columns.map((column) => [column, text(column)])),
		$v: integer("$v"),
	});
	return watched(
		drizzleProvider({
			db: drizzle({ client }),
			tables: { Client },
			schemaVersionColumn: "$v",
		} as never),
	);
});

const cipher = aesGcmCipher({
	keys: { a: Buffer.from(new Uint8Array(32).fill(1)).toString("base64") },
	current: "a",
});

test("acceptPlain moves a number and a list whose columns became a text (#197)", async () => {
	class Visit extends entityOf(
		blueprintOf((ctx) => ({
			code: ctx.string,
			weight: ctx.number,
			tags: ctx.listOf(ctx.string),
		})),
		{
			name: "Visit",
			encrypted: ["code", "weight", "tags"],
			acceptPlain: ["code", "weight", "tags"],
		},
	) {}
	const table = drizzleTableOf(Visit, { dialect: "sqlite" });
	const client = new Database(":memory:");
	client.run(
		"create table visit (id text primary key, createdAt text, updatedAt text, deletedAt text, code text not null, weight text not null, tags text not null)",
	);
	const id = "01890000-0000-7000-8000-000000000001";
	client
		.query(
			"insert into visit (id, createdAt, code, weight, tags) values (?, ?, ?, ?, ?)",
		)
		.run(id, "2026-01-01T00:00:00.000Z", "111", "70.5", '["x"]');
	const app = applicationOf({
		name: "clinic",
		provider: drizzleProvider({
			db: drizzle({ client }),
			tables: { Visit: table },
		}),
		entities: { Visit },
		repositories: {
			Visits: repositoryOf({ entity: Visit, actions: ["findById"] }),
		},
		runtime: { cipher },
	});
	const read = async () => {
		const visit = await app.repositories.Visits.findById(id);
		return [visit?.code, visit?.weight, visit?.tags];
	};
	expect(await read()).toEqual(["111", 70.5, ["x"]]);
	const report = await app.migrate({ mode: "apply" });
	expect(report.entities.Visit).toMatchObject({ upgraded: 1, invalid: [] });
	const row = client.query("select code, weight, tags from visit").get();
	for (const value of Object.values(row as object)) {
		expect(value).toStartWith("afora:enc:1:a:");
	}
	expect(await read()).toEqual(["111", 70.5, ["x"]]);
});
