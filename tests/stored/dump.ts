/**
 * What the recorders of `recorders/<version>/` share: the refusal to record
 * anything but a published version once, and the text form of the three
 * stores. It imports no package, so it runs beside any version of them.
 */
import type { Database } from "bun:sqlite";
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, realpathSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { join, sep } from "node:path";

/** Why a recorder stops before it writes anything. */
function refuse(reason: string): never {
	console.error(`record refused: ${reason}`);
	process.exit(1);
}

/** A fixture folder is written once: a published one is never recorded again. */
export function refuseExisting(folder: string): void {
	if (existsSync(folder))
		refuse(`the fixtures of this version already exist: ${folder}`);
}

/**
 * Every `@afora/*` of `<here>/package.json` must be at `expected`, installed
 * under `<here>/node_modules`. Inside the repository a missing install would
 * resolve `@afora/core` to the source.
 */
export function assertPublished(here: string, expected: string): void {
	const { dependencies } = JSON.parse(
		readFileSync(join(here, "package.json"), "utf8"),
	) as { readonly dependencies: Record<string, string> };
	const installed = `${join(realpathSync(here), "node_modules")}${sep}`;
	for (const name of Object.keys(dependencies)) {
		if (!name.startsWith("@afora/")) continue;
		let manifest: string;
		try {
			manifest = realpathSync(
				Bun.resolveSync(`${name}/package.json`, realpathSync(here)),
			);
		} catch {
			refuse(`${name} is not installed under ${installed}`);
		}
		if (!manifest.startsWith(installed))
			refuse(`${name} resolves to ${manifest}, not under ${installed}`);
		const { version } = JSON.parse(readFileSync(manifest, "utf8")) as {
			readonly version: string;
		};
		if (version !== expected) refuse(`${name} is ${version}, not ${expected}`);
	}
}

// ── SQLite ──────────────────────────────────────────────────────────────────

export interface SqliteDump {
	/** Tables, in the order they were made. */
	readonly ddl: readonly string[];
	/** Rows by table, the shadow tables of a full-text index and `sqlite_sequence` included. */
	readonly rows: Readonly<Record<string, readonly Record<string, unknown>[]>>;
	/** Indexes and triggers, made after the rows so that no trigger fires on them. */
	readonly after: readonly string[];
}

const cell = (value: unknown): unknown =>
	value instanceof Uint8Array
		? { base64: Buffer.from(value).toString("base64") }
		: value;

/** The tables FTS5 makes for itself; the others beside them are made by a statement. */
export const FTS5_TABLES = ["data", "idx", "content", "docsize", "config"];

export function dumpSqlite(db: Database): SqliteDump {
	const objects = db
		.query("SELECT type, name, sql FROM sqlite_master ORDER BY rowid")
		.all() as { type: string; name: string; sql: string | null }[];
	const virtual = objects
		.filter((object) => object.sql?.startsWith("CREATE VIRTUAL TABLE"))
		.map((object) => object.name);
	// Made by its virtual table, not by a statement of its own.
	const shadow = (name: string) =>
		virtual.some((table) =>
			FTS5_TABLES.some((suffix) => name === `${table}_${suffix}`),
		);
	const ddl: string[] = [];
	const after: string[] = [];
	const rows: Record<string, Record<string, unknown>[]> = {};
	for (const { type, name, sql } of objects) {
		if (type === "table") {
			const made = sql as string;
			if (!name.startsWith("sqlite_") && !shadow(name)) ddl.push(made);
			if (virtual.includes(name)) continue;
			// `rowid` is what ties are ordered by, so it is recorded where there is one.
			const rowid = /WITHOUT\s+ROWID/i.test(made) ? "" : "rowid AS _rowid_, ";
			rows[name] = (
				db.query(`SELECT ${rowid}* FROM "${name}"`).all() as Record<
					string,
					unknown
				>[]
			).map((row) =>
				Object.fromEntries(
					Object.entries(row).map(([key, value]) => [key, cell(value)]),
				),
			);
		} else if (sql !== null) after.push(sql);
	}
	return { ddl, rows, after };
}

// ── Postgres ────────────────────────────────────────────────────────────────

export interface PostgresDump {
	/** Tables with their constraints, then the other indexes. */
	readonly ddl: readonly string[];
	/** Rows by table: every value as its text, `bytea` as base64. */
	readonly rows: Readonly<
		Record<string, readonly Record<string, string | null>[]>
	>;
	/** The type of each column, to cast its text back. */
	readonly types: Readonly<Record<string, Readonly<Record<string, string>>>>;
	/** What identity and serial sequences gave last. */
	readonly sequences: readonly string[];
}

/** `Bun.SQL`, as far as the dump uses it. */
interface Queries {
	unsafe(query: string): PromiseLike<Record<string, unknown>[]>;
}

/** The tables of the schema `public`: the database is the recorder's own. */
export async function dumpPostgres(db: Queries): Promise<PostgresDump> {
	const tables = await db.unsafe(
		"SELECT c.oid::text AS oid, c.relname AS name FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'public' AND c.relkind = 'r' ORDER BY c.oid",
	);
	const ddl: string[] = [];
	const indexes: string[] = [];
	const sequences: string[] = [];
	const rows: Record<string, Record<string, string | null>[]> = {};
	const types: Record<string, Record<string, string>> = {};
	for (const { oid, name } of tables as { oid: string; name: string }[]) {
		const columns = (await db.unsafe(
			`SELECT a.attname AS name, format_type(a.atttypid, a.atttypmod) AS type, a.attnotnull AS required, a.attidentity AS identity, a.attgenerated AS generated, co.collname AS collation, pg_get_expr(d.adbin, d.adrelid) AS fallback, pg_get_serial_sequence('"${name}"', a.attname) AS sequence FROM pg_attribute a LEFT JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum LEFT JOIN pg_collation co ON co.oid = a.attcollation AND co.collname <> 'default' WHERE a.attrelid = ${oid} AND a.attnum > 0 AND NOT a.attisdropped ORDER BY a.attnum`,
		)) as {
			name: string;
			type: string;
			required: boolean;
			identity: string;
			generated: string;
			collation: string | null;
			fallback: string | null;
			sequence: string | null;
		}[];
		const constraints = (await db.unsafe(
			`SELECT conname AS name, pg_get_constraintdef(oid) AS definition FROM pg_constraint WHERE conrelid = ${oid} AND contype IN ('p','u','c','f') ORDER BY conname`,
		)) as { name: string; definition: string }[];
		const lines = columns.map((column) => {
			const collation = column.collation
				? ` COLLATE "${column.collation}"`
				: "";
			const value = column.identity
				? ` GENERATED ${column.identity === "a" ? "ALWAYS" : "BY DEFAULT"} AS IDENTITY`
				: column.generated
					? ` GENERATED ALWAYS AS (${column.fallback}) STORED`
					: column.fallback
						? ` DEFAULT ${column.fallback}`
						: "";
			return `"${column.name}" ${column.type}${collation}${value}${column.required ? " NOT NULL" : ""}`;
		});
		for (const { name: constraint, definition } of constraints)
			lines.push(`CONSTRAINT "${constraint}" ${definition}`);
		ddl.push(`CREATE TABLE "${name}" (${lines.join(", ")})`);
		const own = (await db.unsafe(
			`SELECT pg_get_indexdef(i.indexrelid) AS definition FROM pg_index i WHERE i.indrelid = ${oid} AND NOT EXISTS (SELECT 1 FROM pg_constraint c WHERE c.conindid = i.indexrelid) ORDER BY i.indexrelid`,
		)) as { definition: string }[];
		indexes.push(...own.map((index) => index.definition));
		for (const column of columns) {
			if (column.sequence === null) continue;
			const [last] = await db.unsafe(
				`SELECT last_value::text AS value, is_called AS called FROM ${column.sequence}`,
			);
			sequences.push(
				`SELECT setval(pg_get_serial_sequence('"${name}"', '${column.name}'), ${last?.value}, ${last?.called})`,
			);
		}
		types[name] = Object.fromEntries(
			columns.map((column) => [column.name, column.type]),
		);
		const selected = columns
			.filter((column) => !column.generated)
			.map(({ name: column, type }) =>
				type === "bytea"
					? `encode("${column}", 'base64') AS "${column}"`
					: `"${column}"::text AS "${column}"`,
			);
		rows[name] = (
			(await db.unsafe(
				`SELECT ${selected.join(", ")} FROM "${name}" ORDER BY ctid`,
			)) as Record<string, string | null>[]
		).map((row) => ({ ...row }));
	}
	return { ddl: [...ddl, ...indexes], rows, types, sequences };
}

// ── DynamoDB ────────────────────────────────────────────────────────────────

export interface DynamoDbDump {
	/** What `CreateTable` needs, but the name and the billing. */
	readonly table: Readonly<Record<string, unknown>>;
	/** Every item as `AttributeValue`, by `pk` and `sk`; bytes as base64. */
	readonly items: readonly Record<string, unknown>[];
}

/** An `AttributeValue` as JSON: its bytes as base64. */
function attribute(value: unknown): unknown {
	if (value instanceof Uint8Array) return Buffer.from(value).toString("base64");
	if (Array.isArray(value)) return value.map(attribute);
	if (typeof value === "object" && value !== null)
		return Object.fromEntries(
			Object.entries(value).map(([key, item]) => [key, attribute(item)]),
		);
	return value;
}

/** `description` is the `Table` of `DescribeTable`, `items` those of a full `Scan`. */
export function dumpDynamoDb(
	description: Readonly<Record<string, unknown>>,
	items: readonly Record<string, unknown>[],
): DynamoDbDump {
	const { KeySchema, AttributeDefinitions, GlobalSecondaryIndexes } =
		description;
	const indexes = GlobalSecondaryIndexes as
		| readonly Record<string, unknown>[]
		| undefined;
	const key = (item: Record<string, unknown>) =>
		`${(item.pk as { S: string }).S}\u0000${(item.sk as { S: string }).S}`;
	return {
		table: {
			KeySchema,
			AttributeDefinitions,
			...(indexes && {
				GlobalSecondaryIndexes: indexes
					.map(({ IndexName, KeySchema, Projection }) => ({
						IndexName,
						KeySchema,
						Projection,
					}))
					.sort((a, b) =>
						String(a.IndexName).localeCompare(String(b.IndexName)),
					),
			}),
		},
		items: [...items]
			.sort((a, b) => (key(a) < key(b) ? -1 : 1))
			.map((item) => attribute(item) as Record<string, unknown>),
	};
}

// ── the folder of a version ─────────────────────────────────────────────────

export const sha256 = (bytes: string | Uint8Array): string =>
	createHash("sha256").update(bytes).digest("hex");

/** Writes `files` as JSON and the manifest with the sha256 of each. */
export async function writeFixtures(
	folder: string,
	about: { readonly version: string; readonly commit: string },
	recordedAt: Date,
	files: Readonly<Record<string, unknown>>,
): Promise<void> {
	refuseExisting(folder);
	await mkdir(folder, { recursive: true });
	const hashes: Record<string, string> = {};
	for (const [name, content] of Object.entries(files)) {
		const text = `${JSON.stringify(content, null, "\t")}\n`;
		hashes[name] = sha256(text);
		await writeFile(join(folder, name), text);
	}
	await writeFile(
		join(folder, "manifest.json"),
		`${JSON.stringify(
			{
				...about,
				recordedAt: recordedAt.toISOString(),
				clock: "system",
				files: hashes,
			},
			null,
			"\t",
		)}\n`,
	);
}

/** What differs between a fixture folder and its manifest; empty when nothing does. */
export function manifestProblems(folder: string): string[] {
	const { files } = JSON.parse(
		readFileSync(join(folder, "manifest.json"), "utf8"),
	) as { readonly files: Record<string, string> };
	const present = readdirSync(folder).filter(
		(name) => name !== "manifest.json",
	);
	const problems = present
		.filter((name) => files[name] === undefined)
		.map((name) => `${name}: not in the manifest`);
	for (const [name, hash] of Object.entries(files)) {
		if (!present.includes(name)) problems.push(`${name}: missing`);
		else if (sha256(readFileSync(join(folder, name))) !== hash)
			problems.push(`${name}: changed`);
	}
	return problems;
}
