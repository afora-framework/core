import { describe, expect, test } from "bun:test";
import { AuditEntry, aesGcmCipher, auditEntriesOf } from "../../experimental";
import {
	applicationOf,
	blueprintOf,
	entityOf,
	inMemoryProvider,
	repositoryOf,
	StdUseCases,
} from "../../index";

// biome-ignore lint/suspicious/noExplicitAny: applications declared by options
type Any = any;
const ctx = StdUseCases.context as Any;
const cipher = aesGcmCipher({
	keys: { a: btoa("k".repeat(32)) },
	current: "a",
});
const access = { scopes: ["audit:read"] };

describe("SEC-131: the entries of an entity that was renamed", () => {
	const build = (
		provider: Any,
		options: Any,
		field: Any = (c: Any) => ({ document: c.string }),
		others: Any = {},
	): Any => {
		class Person extends entityOf(
			blueprintOf((c) => ({ name: c.string, ...field(c) })),
			options,
		) {}
		const People = (repositoryOf as Any)({
			entity: Person,
			actions: ["create", "findMany"],
			audit: true,
		});
		const AuditEntries = auditEntriesOf();
		const app = (applicationOf as Any)({
			name: "people",
			provider,
			runtime: { cipher },
			entities: { [options.name]: Person, AuditEntry, ...others.entities },
			repositories: { People, AuditEntries, ...others.repositories },
			useCases: {
				Of: ctx.auditOf(AuditEntries, { name: "Of", entity: Person, access }),
				Log: ctx.auditLog(AuditEntries, { name: "Log", access }),
			},
			audit: { repository: AuditEntries },
		});
		return { Person, app };
	};
	const before = async () => {
		const provider = inMemoryProvider();
		const { app, Person } = build(provider, { name: "Person" });
		const { id } = await app.repositories.People.create(
			new Person({ name: "Ana", document: "111.222" }),
		);
		return { provider, id };
	};
	const told = async (app: Any, id: string) => ({
		of: (await app.useCases.Of.run({ id })).items,
		log: (await app.useCases.Log.run({})).items,
		read: await app.repositories.AuditEntries.findMany({}),
	});

	for (const [what, masked] of [
		["sensitive", { sensitive: ["document"] }],
		["encrypted", { encrypted: ["document"], acceptPlain: ["document"] }],
	] as const) {
		test(`hide what its heir declares ${what} (SEC-131)`, async () => {
			const { provider, id } = await before();
			const { app } = build(provider, {
				name: "Client",
				previousNames: ["Person"],
				...masked,
			});
			const { of, log, read } = await told(app, id);
			for (const items of [of, log, read]) {
				expect(items).toHaveLength(1);
				expect(items[0].entity).toBe("Person");
				expect(JSON.stringify(items)).not.toContain("111.222");
				expect(items[0].changes).toContainEqual({
					key: "document",
					hidden: ["document"],
				});
				expect(JSON.stringify(items)).toContain("Ana");
			}
		});
	}

	test("hide a key by the one it was renamed to (SEC-131)", async () => {
		const { provider, id } = await before();
		const { app } = build(
			provider,
			{ name: "Person", sensitive: ["paper"] },
			(c: Any) => ({ paper: c.string.with({ renamedFrom: "document" }) }),
		);
		const { of, log } = await told(app, id);
		expect(of[0].changes).toContainEqual({
			key: "document",
			hidden: ["document"],
		});
		expect(JSON.stringify(log)).not.toContain("111.222");
	});

	test("are of the entity that has the name now, when another took it (SEC-131)", async () => {
		const { provider, id } = await before();
		class Person extends entityOf(
			blueprintOf((c) => ({ document: c.string })),
			{ name: "Person", sensitive: ["document"] },
		) {}
		const Others = repositoryOf({ entity: Person, actions: ["findMany"] });
		const { app } = build(
			provider,
			{ name: "Client", previousNames: ["Person"] },
			undefined,
			{ entities: { Person }, repositories: { Others } },
		);
		const { of, log } = await told(app, id);
		expect(of).toEqual([]);
		expect(JSON.stringify(log)).not.toContain("111.222");
	});
});
