import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import {
	applicationOf,
	blueprintOf,
	commandOf,
	entityOf,
	repositoryOf,
	useCaseOf,
} from "@afora/core";
import { aesGcmCipher } from "@afora/core/experimental";
import { SQL } from "bun";
import { drizzle } from "drizzle-orm/bun-sql";
import { integer, pgTable, text } from "drizzle-orm/pg-core";
import {
	COLUMNS,
	encryptedRowCases,
	watched,
} from "../../../tests/support/encrypted-rows";
import { createStatementsOf, type DdlDialect } from "./create-table";
import { drizzleProvider, drizzleTableOf } from "./index";

/** Runs when `AFORA_POSTGRES_URL` names a server, in a schema of its own. */
const url = process.env.AFORA_POSTGRES_URL;
const schema = `afora_encrypted_test_${process.pid}`;

const keyOf = (byte: number) =>
	Buffer.from(new Uint8Array(32).fill(byte)).toString("base64");
const first = aesGcmCipher({ keys: { a: keyOf(1) }, current: "a" });
const second = aesGcmCipher({
	keys: { b: keyOf(2), a: keyOf(1) },
	current: "b",
});

class Patient extends entityOf(
	blueprintOf((ctx) => ({
		name: ctx.string,
		document: ctx.string,
		weight: ctx.number,
		address: ctx.optionalOf(blueprintOf((c) => ({ city: c.string }))),
	})),
	{
		name: "Patient",
		versioned: true,
		change: ["name", "document", "weight"],
		encrypted: ["document", "weight", "address"],
	},
) {}
const Patients = repositoryOf({
	entity: Patient,
	actions: ["create", "update", "patch", "patchMany", "findById", "findMany"],
});
class Correct extends useCaseOf({
	name: "Correct",
	blueprint: blueprintOf((ctx) => ({
		id: ctx.string,
		document: ctx.string,
		fail: ctx.boolean,
	})),
	response: blueprintOf((ctx) => ({ was: ctx.string })),
	dependencies: { patients: Patients },
}) {
	override async execute({ patients = this.dependencies.patients } = {}) {
		const { id, document, fail } = this.input;
		const patient = await patients.findById(id, { lock: true });
		if (patient === undefined) throw new Error("No such patient");
		const was = patient.document;
		patient.change.document(document);
		await patients.update(patient);
		if (fail) throw new Error("undone");
		return { was };
	}
}

const rowsClient = url === undefined ? undefined : new SQL(url);
if (rowsClient !== undefined) {
	let made = 0;
	const names: string[] = [];
	afterAll(async () => {
		for (const name of names) await rowsClient.unsafe(`drop table "${name}"`);
		await rowsClient.close();
	});
	encryptedRowCases("Postgres", async () => {
		const name = `${schema}_${++made}`;
		names.push(name);
		const columns = ["createdAt", "updatedAt", "deletedAt", ...COLUMNS];
		await rowsClient.unsafe(
			`create table "${name}" (id text primary key, ${columns.map((column) => `"${column}" text`).join(", ")}, "$v" integer)`,
		);
		const Client = pgTable(name, {
			id: text("id").primaryKey(),
			...Object.fromEntries(columns.map((column) => [column, text(column)])),
			$v: integer("$v"),
		});
		return watched(
			drizzleProvider({
				db: drizzle({ client: rowsClient }),
				tables: { Client },
				schemaVersionColumn: "$v",
			} as never),
		);
	});
}

describe.skipIf(url === undefined)(
	"encrypted keys on a Postgres server",
	() => {
		let client: SQL;
		const tables = {
			Patient: drizzleTableOf(Patient, { dialect: "postgres" }),
		};
		const appWith = (cipher: typeof first) =>
			applicationOf({
				name: "clinic",
				provider: drizzleProvider({ db: drizzle({ client }), tables }),
				entities: { Patient },
				repositories: { Patients },
				useCases: { Correct },
				commands: {
					Desk: commandOf({
						name: "Desk",
						useCases: { correct: Correct },
						transaction: true,
					}),
				},
				runtime: { cipher },
			});
		const stored = async () =>
			(await client.unsafe("SELECT * FROM patient")) as Record<
				string,
				string
			>[];

		beforeAll(async () => {
			client = new SQL(
				url as string,
				{ max: 4, connection: { search_path: schema } } as never,
			);
			await client.unsafe(`CREATE SCHEMA ${schema}`);
			for (const statement of createStatementsOf(
				[tables.Patient],
				(drizzle({ client }) as unknown as { dialect: DdlDialect }).dialect,
				true,
			)) {
				await client.unsafe(statement);
			}
		});
		afterAll(async () => {
			await client.unsafe(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
			await client.close();
		});

		it("are ciphertext in the table and values in the entity, through a transaction, a lock and a new key (#197)", async () => {
			const app = appWith(first);
			await app.start();
			const { id } = await app.repositories.Patients.create({
				name: "Ana",
				document: "111.222",
				weight: 61.5,
				address: { city: "Recife" },
			});
			const correct = (document: string, fail = false) =>
				app.commands.Desk.run("correct", { id, document, fail });
			expect((await correct("333.444")).was).toBe("111.222");
			await correct("555.666", true).then(
				() => expect.unreachable(),
				() => undefined,
			);
			await app.repositories.Patients.patch(id, { weight: 62 });

			const [row] = await stored();
			expect(row?.name).toBe("Ana");
			for (const key of ["document", "weight", "address"]) {
				expect(row?.[key]).toMatch(/^afora:enc:1:a:[\w-]+$/);
			}
			const read = await app.repositories.Patients.findById(id);
			expect(read?.document).toBe("333.444");
			expect(read?.weight).toBe(62);
			expect(read?.address?.city).toBe("Recife");

			const next = appWith(second);
			expect((await next.repositories.Patients.findById(id))?.document).toBe(
				"333.444",
			);
			const report = await next.migrate({ mode: "apply" });
			expect(report.entities.Patient?.upgraded).toBe(1);
			expect((await stored())[0]?.document).toMatch(/^afora:enc:1:b:/);
			expect(
				(await next.migrate({ mode: "check" })).entities.Patient?.upToDate,
			).toBe(1);
			expect((await next.repositories.Patients.findById(id))?.weight).toBe(62);
		});
	},
);
