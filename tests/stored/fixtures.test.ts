// biome-ignore-all lint/suspicious/noExplicitAny: rows of a fixture have no types
import { afterAll, describe, expect, it } from "bun:test";
import { readdirSync } from "node:fs";
import { cp, mkdir, rm, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { manifestProblems } from "./dump";

const here = import.meta.dirname;
const root = join(here, "../..");
const fixtures = join(here, "fixtures");
const scratch = join(here, `.tmp-${process.pid}`);
const versions = readdirSync(fixtures);

afterAll(() => rm(scratch, { recursive: true, force: true }));

const run = (script: string) => {
	const { exitCode, stderr } = Bun.spawnSync([process.execPath, script], {
		cwd: join(script, ".."),
	});
	return { exitCode, stderr: stderr.toString() };
};

describe("fixtures of published versions", () => {
	it("a published fixture matches its manifest (#696)", async () => {
		expect(versions).toContain("27.0.0");
		expect(versions).toContain("27.1.0-rc.4");
		for (const version of versions)
			expect(manifestProblems(join(fixtures, version))).toEqual([]);

		// The control: one byte, one file more and one less, in a copy.
		const copy = join(scratch, "copy");
		await cp(join(fixtures, "27.0.0"), copy, { recursive: true });
		const held = await Bun.file(join(copy, "held.json")).text();
		await writeFile(join(copy, "held.json"), held.replace("Ana", "Ann"));
		await rm(join(copy, "sqlite.json"));
		await writeFile(join(copy, "extra.json"), "{}");
		expect(manifestProblems(copy).sort()).toEqual([
			"extra.json: not in the manifest",
			"held.json: changed",
			"sqlite.json: missing",
		]);
	});

	it("beta 7 fixture holds every repository shape (#696)", async () => {
		expect(versions).toContain("27.2.0-beta.7");
		const read = (file: string) =>
			Bun.file(join(fixtures, "27.2.0-beta.7", file)).json();
		const [sqlite, postgres, dynamodb, held] = await Promise.all(
			["sqlite.json", "postgres.json", "dynamodb.json", "held.json"].map(read),
		);
		const entities = ["users", "posts", "vouchers", "notes", "docs", "tickets"];
		for (const dump of [sqlite, postgres]) {
			// Entity rows, the counters of sequences and the journal.
			for (const table of [...entities, "afora_sequences", "afora_migrations"])
				expect(dump.rows[table]?.length).toBeGreaterThan(0);
			// Folded text, words, and a secret under each of the two keys.
			const docs = dump.rows.docs as Record<string, string>[];
			expect(docs).toHaveLength(4);
			for (const doc of docs) {
				expect(doc.title_folded).toBeTruthy();
				expect(doc.title_words).toBeTruthy();
			}
			expect(docs.map((doc) => doc.secret?.split(":")[3]).sort()).toEqual([
				"stored-a",
				"stored-a",
				"stored-b",
				"stored-b",
			]);
		}
		// The indexes: of the folded text, and of the search of each engine.
		expect(sqlite.ddl.join("\n")).toContain("USING fts5");
		expect(sqlite.after.join("\n")).toContain("CREATE TRIGGER");
		expect(postgres.ddl.join("\n")).toContain("USING gin (to_tsvector");
		expect(postgres.sequences).toHaveLength(1);

		const items = dynamodb.items as Record<string, { S?: string }>[];
		for (const prefix of ["E#", "U#", "T#", "S#"])
			expect(items.some((item) => item.pk?.S?.startsWith(prefix))).toBe(true);
		expect(items.some((item) => item.gsi1pk && item.gsi1sk)).toBe(true);
		expect(items.some((item) => item.gsi2pk)).toBe(true);

		expect(Object.keys(held.lock.entities).sort()).toEqual([
			"Doc",
			"Note",
			"Post",
			"Ticket",
			"User",
			"Voucher",
		]);
		for (const store of [held.sqlite, held.postgres, held.dynamodb]) {
			const { p1, p2 } = store.docs;
			for (const project of [p1, p2]) {
				expect(project.items).toHaveLength(2);
				expect(project.deletedHighest).toBe(3);
				expect(project.startsWithSao).toHaveLength(2);
				expect(project.cursor.after).toBeTruthy();
				expect(project.cursor.ids).toHaveLength(1);
			}
			for (const cursor of store.cursors) {
				expect(cursor.after).toBeTruthy();
				expect(cursor.ids.length).toBeGreaterThan(0);
			}
		}
	});

	/** The columns of the work tables that no row has a value in. */
	const neverSet = (rows: Record<string, Record<string, unknown>[]>) =>
		Object.entries(rows)
			.filter(([table]) => table.startsWith("w_"))
			.flatMap(([table, each]) =>
				Object.keys(each[0] ?? {})
					.filter((column) => each.every((row) => row[column] === null))
					.map((column) => `${table}.${column}`),
			)
			.sort();

	/**
	 * Those that may stay so: no row of these entities is soft deleted, and no
	 * row of some is ever updated.
	 */
	const NEVER_SET = [
		"w_audit.deletedAt",
		"w_audit.updatedAt",
		"w_deliveries.deletedAt",
		"w_devices.deletedAt",
		"w_devices.updatedAt",
		"w_email_links.deletedAt",
		"w_endpoints.deletedAt",
		"w_factors.deletedAt",
		"w_idempotency.deletedAt",
		"w_identities.deletedAt",
		"w_identities.updatedAt",
		"w_invitations.deletedAt",
		"w_keys.deletedAt",
		"w_links.deletedAt",
		"w_members.deletedAt",
		"w_members.updatedAt",
		"w_readers.deletedAt",
		"w_readers.updatedAt",
		"w_users.deletedAt",
		"w_workspaces.deletedAt",
		"w_workspaces.updatedAt",
	];

	it("beta 7 fixture holds each state (#696)", async () => {
		const read = (file: string) =>
			Bun.file(join(fixtures, "27.2.0-beta.7", file)).json();
		const held = await read("held.json");
		for (const store of ["sqlite", "postgres", "dynamodb"] as const) {
			const sql = store !== "dynamodb";
			const { rows, items } = await read(`work-${store}.json`);
			const { accounts, delivery } = held.work[store];
			const states = new Set(delivery.deliveries.map((row: any) => row.status));
			expect([...states].sort()).toEqual(
				["dead", "done", ...(sql ? ["held"] : []), "pending"].sort(),
			);
			// Each value of an enum of afora that a row can be in.
			const found = (list: readonly any[], key: string) =>
				[...new Set(list.map((row) => row[key]))].sort();
			expect(found(delivery.deliveries, "kind")).toEqual(
				sql ? ["job", "publish", "subscription"] : ["job"],
			);
			expect(found(delivery.audit, "actor")).toEqual([
				"anonymous",
				"caller",
				"system",
			]);
			expect(found(delivery.audit, "action")).toEqual([
				"create",
				"delete",
				"restore",
				...(sql ? ["update"] : []),
			]);
			expect(delivery.audit.length).toBeGreaterThan(0);
			expect(delivery.endpoints).toHaveLength(1);
			for (const value of [
				accounts.ana.refreshToken,
				accounts.bia.openChallenge,
				accounts.reset.open,
				accounts.link.open.token,
				accounts.apiKey,
				...(sql ? [accounts.invite.open] : []),
			])
				expect(typeof value === "string" && value.length > 0).toBe(true);
			expect(accounts.bia.recoveryCodes.length).toBeGreaterThan(1);
			if (sql) {
				for (const table of [
					"w_deliveries",
					"w_idempotency",
					"w_audit",
					"w_endpoints",
					"w_devices",
					"w_factors",
					"w_links",
					"w_email_links",
					"w_identities",
					"w_keys",
					"w_members",
					"w_invitations",
				])
					expect(rows[table]?.length).toBeGreaterThan(0);
				expect(found(rows.w_idempotency, "status")).toEqual([
					"done",
					"running",
				]);
				expect(neverSet(rows)).toEqual(NEVER_SET);
			} else expect(items.length).toBeGreaterThan(0);
		}
	});

	it("the recorder refuses an existing version (#696)", () => {
		for (const version of versions) {
			const { exitCode, stderr } = run(
				join(here, "recorders", version, "record.ts"),
			);
			expect(exitCode).toBe(1);
			expect(stderr).toContain("already exist");
		}
	});

	it("the recorder refuses the source of the repository (#696)", async () => {
		// A copy with no fixtures beside it, inside the repository.
		const recorder = join(scratch, "recorders", "27.0.0");
		await mkdir(recorder, { recursive: true });
		await cp(join(here, "dump.ts"), join(scratch, "dump.ts"));
		for (const file of ["record.ts", "package.json", "tsconfig.json"])
			await cp(join(here, "recorders", "27.0.0", file), join(recorder, file));

		// Nothing installed: `@afora/core` resolves to this repository.
		const bare = run(join(recorder, "record.ts"));
		expect(bare.exitCode).toBe(1);
		expect(bare.stderr).toContain("record refused: @afora/core");

		// Installed, but as a link to the source.
		await mkdir(join(recorder, "node_modules/@afora"), { recursive: true });
		await symlink(root, join(recorder, "node_modules/@afora/core"));
		const linked = run(join(recorder, "record.ts"));
		expect(linked.exitCode).toBe(1);
		expect(linked.stderr).toMatch(/record refused: @afora\/core resolves to/);
		expect(await Bun.file(join(scratch, "fixtures")).exists()).toBe(false);
	});
});
