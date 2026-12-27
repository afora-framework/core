import { Database } from "bun:sqlite";
import { describe, expect, it } from "bun:test";
import {
	blueprintOf,
	entityOf,
	RepositoryUniqueViolation,
	repositoryOf,
} from "@afora/core";
import type { RepositoryContext } from "@afora/core/adapters";
import { drizzle } from "drizzle-orm/bun-sqlite";
import { integer, sqliteTable, text } from "drizzle-orm/sqlite-core";
import { drizzleProvider } from "./index";

class Job extends entityOf(
	blueprintOf((ctx) => ({
		tenantId: ctx.string,
		status: ctx.string,
		slug: ctx.optional.string,
		takenAt: ctx.optional.dateTime,
	})),
	{
		name: "Job",
		versioned: true,
		unique: ["slug"],
		change: ["status", "slug", "takenAt"],
	},
) {}

function open() {
	const sqlite = new Database(":memory:");
	// A tenant that compares loosely, and no unique index: what the provider adds.
	sqlite.run(
		"CREATE TABLE jobs (id TEXT PRIMARY KEY, createdAt TEXT, updatedAt TEXT, deletedAt TEXT, version INTEGER, tenantId TEXT COLLATE NOCASE, status TEXT, slug TEXT, takenAt TEXT)",
	);
	const sent: string[] = [];
	const provider = drizzleProvider({
		db: drizzle(sqlite, {
			logger: { logQuery: (query: string) => void sent.push(query) },
		}),
		tables: {
			Job: sqliteTable("jobs", {
				id: text("id").primaryKey(),
				createdAt: text("createdAt"),
				updatedAt: text("updatedAt"),
				deletedAt: text("deletedAt"),
				version: integer("version"),
				tenantId: text("tenantId"),
				status: text("status"),
				slug: text("slug"),
				takenAt: text("takenAt"),
			}),
		},
	});
	const Jobs = repositoryOf({
		entity: Job,
		actions: ["create", "patch", "findById"],
		provider,
	});
	const as = (value: unknown) =>
		({
			entity: Job,
			name: "Job",
			unique: ["id", "slug"],
			scope: { key: "tenantId", value },
			env: {},
		}) as unknown as RepositoryContext;
	return { sqlite, provider, Jobs, as, sent };
}
const NOW = "2026-12-22T10:00:00.000Z";

describe("patch over Drizzle", () => {
	it("is one conditional UPDATE that gives the row, with no read (#608)", async () => {
		const { Jobs, sent } = open();
		const { id } = await Jobs.create({ tenantId: "one", status: "queued" });
		sent.length = 0;
		const taken = await Jobs.patch(
			id,
			{ status: "running", takenAt: NOW },
			{ where: { status: "queued", takenAt: undefined } },
		);
		expect([taken?.status, taken?.takenAt, taken?.version]).toEqual([
			"running",
			NOW,
			2,
		]);
		expect(sent).toHaveLength(1);
		expect(sent[0]).toMatch(/^update .+ returning /);
		expect(
			await Jobs.patch(
				id,
				{ status: "running" },
				{ where: { status: "queued" } },
			),
		).toBeUndefined();
		expect((await Jobs.patch(id, { takenAt: null }))?.takenAt).toBeUndefined();
	});

	it("never writes the row of a tenant that only compares as equal (#608)", async () => {
		const { sqlite, provider, as } = open();
		sqlite.run(
			"INSERT INTO jobs (id, tenantId, status) VALUES ('a', 'acme', 'queued')",
		);
		for (const tenant of ["ACME", 1]) {
			expect(
				await provider.patch?.(as(tenant), "a", { status: "x" }),
			).toBeUndefined();
		}
		expect(sqlite.query("SELECT status FROM jobs").get()).toEqual({
			status: "queued",
		});
		expect(
			(await provider.patch?.(as("acme"), "a", { status: "x" }))?.status,
		).toBe("x");
	});

	it("checks a unique key in a table with no index of it, only for a row it would write (#608)", async () => {
		const { Jobs } = open();
		await Jobs.create({ tenantId: "one", status: "queued", slug: "s" });
		const { id } = await Jobs.create({ tenantId: "one", status: "queued" });
		const patch = (status: string) =>
			Jobs.patch(id, { slug: "s" }, { where: { status } });
		expect(await patch("done")).toBeUndefined();
		await expect(patch("queued")).rejects.toThrow(RepositoryUniqueViolation);
	});

	it("a key with no column is refused (#608)", async () => {
		const { provider, as } = open();
		for (const work of [
			() => provider.patch?.(as("one"), "a", { nope: 1 }),
			() => provider.patch?.(as("one"), "a", {}, { clear: ["nope"] }),
			() =>
				provider.patch?.(as("one"), "a", { status: "x" }, { absent: ["nope"] }),
		]) {
			await expect(work()).rejects.toThrow('"nope" has no column');
		}
	});
});
