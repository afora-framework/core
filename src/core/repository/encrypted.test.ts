import { describe, expect, test } from "bun:test";
import { Type } from "typebox";
import { DeliveryIndexes, outboxEvents } from "../../experimental";
import {
	applicationOf,
	blueprintOf,
	commandOf,
	type EventDefinition,
	Exception,
	entityOf,
	eventOf,
	InvalidRepositoryData,
	InvalidRepositoryDeclaration,
	InvalidRepositoryQuery,
	inMemoryProvider,
	propertyOf,
	publishEvents,
	repositoryOf,
	useCaseOf,
} from "../../index";
import { Delivery, deliveriesOf } from "../../std/delivery";
import { memoryPublisher } from "../../testing/index";
import { aesGcmCipher } from "../encryption/cipher";
import type { Cipher } from "../encryption/types/cipher.interface";
import type {
	IRepositoryProvider,
	RepositoryContext,
	RepositoryData,
} from "./types/repository.interface";

const keyOf = (byte: number) =>
	Buffer.from(new Uint8Array(32).fill(byte)).toString("base64");
const CIPHER = aesGcmCipher({ keys: { a: keyOf(1) }, current: "a" });
const SEALED = /^afora:enc:1:a:[A-Za-z0-9_-]+$/;

/** A provider that keeps every row it was asked to write, and gives its rows as stored. */
function watchedProvider() {
	const provider = inMemoryProvider();
	const contexts = new Map<string, RepositoryContext>();
	const written: unknown[] = [];
	const seeing = (target: IRepositoryProvider): IRepositoryProvider =>
		new Proxy(target, {
			get(inner, member) {
				const value = Reflect.get(inner, member);
				if (typeof value !== "function") return value;
				if (member === "transaction") {
					return (
						run: (child: IRepositoryProvider) => Promise<unknown>,
						...rest: unknown[]
					) =>
						value.call(
							inner,
							(child: IRepositoryProvider) => run(seeing(child)),
							...rest,
						);
				}
				return (context: RepositoryContext, ...args: unknown[]) => {
					if (context?.name !== undefined) contexts.set(context.name, context);
					written.push(args);
					return value.call(inner, context, ...args);
				};
			},
		});
	return {
		provider: seeing(provider),
		/** Everything the store was given, as text. */
		seen: () => JSON.stringify(written),
		rows: async (name: string): Promise<readonly RepositoryData[]> =>
			provider.findMany(contexts.get(name) as RepositoryContext, {
				withDeleted: true,
			}),
		write: async (name: string, data: RepositoryData) =>
			provider.update(contexts.get(name) as RepositoryContext, data),
	};
}

const failureOf = async (promise: Promise<unknown>): Promise<Exception> => {
	try {
		await promise;
	} catch (error) {
		expect(error).toBeInstanceOf(Exception);
		return error as Exception;
	}
	throw new Error("Expected a failure");
};

/** All an error says of itself, its causes, details and trace included. */
const toldBy = (error: unknown): string => {
	const seen = new Set<unknown>();
	const read = (value: unknown): string => {
		if (typeof value !== "object" || value === null) return String(value);
		if (seen.has(value)) return "";
		seen.add(value);
		return Reflect.ownKeys(value)
			.map((key) => read(Reflect.get(value, key)))
			.join("\n");
	};
	return `${read(error)}\n${JSON.stringify(error)}\n${Bun.inspect(error)}`;
};

class Patient extends entityOf(
	blueprintOf((ctx) => ({
		clinic: ctx.string,
		name: ctx.string,
		document: ctx.string,
		visits: ctx.integer,
		notes: ctx.optionalOf(ctx.string),
		address: ctx.optionalOf(blueprintOf((c) => ({ city: c.string }))),
	})),
	{
		name: "Patient",
		change: ["name", "document", "visits", "notes"],
		encrypted: ["document", "notes", "address"],
		versioned: true,
	},
) {}

const ACTIONS = [
	"create",
	"update",
	"delete",
	"restore",
	"findById",
	"findManyByName",
	"findMany",
	"findPage",
	"findCursor",
	"forEachPage",
	"exists",
	"count",
	"aggregate",
	"increment",
	"patch",
	"patchMany",
	"incrementMany",
	"deleteMany",
] as const;

const clinicOf = (cipher: Cipher = CIPHER) => {
	const store = watchedProvider();
	const Patients = repositoryOf({
		entity: Patient,
		actions: ACTIONS,
		deletion: "soft",
	});
	const app = applicationOf({
		name: "clinic",
		provider: store.provider,
		entities: { Patient },
		repositories: { Patients },
		runtime: { cipher },
	});
	return { ...store, app, patients: app.repositories.Patients };
};
const ANA = {
	clinic: "north",
	name: "Ana",
	document: "111.222",
	notes: "allergic",
	address: { city: "Recife" },
	visits: 1,
};
const SECRETS = ["111.222", "allergic", "Recife"];

const Anything = propertyOf({ name: "Anything", schema: Type.BigInt() });

describe("a repository of an entity with encrypted keys", () => {
	test("every write stores them encrypted, and every read gives them back (#197)", async () => {
		const { patients, rows, seen } = clinicOf();
		const ana = await patients.create(ANA);
		expect(ana.document).toBe("111.222");
		const [row] = await rows("PatientRepository");
		expect(row?.document).toMatch(SEALED);
		expect(row?.notes).toMatch(SEALED);
		expect(row?.address).toMatch(SEALED);
		expect(row?.name).toBe("Ana");

		const read = async () => (await patients.findById(ana.id)) as Patient;
		const found = await read();
		expect([found.document, found.notes, found.address?.city]).toEqual(SECRETS);
		found.change.document("333.444");
		await patients.update(found);
		expect((await read()).document).toBe("333.444");
		const patched = await patients.patch(ana.id, { document: "555.666" });
		expect(patched?.document).toBe("555.666");
		expect((await patients.increment(ana.id, { visits: 2 })).document).toBe(
			"555.666",
		);
		await patients.patchMany({
			where: { clinic: "north" },
			set: { notes: "777.888" },
			limit: 10,
		});
		await patients.incrementMany({
			where: { clinic: "north" },
			by: { visits: 1 },
			limit: 10,
		});
		const last = await read();
		expect([last.document, last.notes, last.visits]).toEqual([
			"555.666",
			"777.888",
			4,
		]);
		// A cleared key is left without a value.
		await patients.patch(ana.id, { notes: null });
		expect((await rows("PatientRepository"))[0]?.notes).toBeUndefined();

		await patients.delete(await read());
		await patients.restore(ana.id);
		expect((await read()).document).toBe("555.666");
		for (const secret of [...SECRETS, "333.444", "555.666", "777.888"]) {
			expect(seen()).not.toContain(secret);
		}
	});

	test("lists, pages, cursors and walks give them back (#197)", async () => {
		const { patients } = clinicOf();
		for (const [index, name] of ["Ana", "Bia", "Cid"].entries()) {
			await patients.create({ ...ANA, name, document: `doc-${index}` });
		}
		const documents = ["doc-0", "doc-1", "doc-2"];
		const of = (list: readonly { readonly document: string }[]) =>
			list.map(({ document }) => document);
		const orderBy = [{ key: "name", direction: "asc" }] as const;
		expect(of(await patients.findMany({ orderBy }))).toEqual(documents);
		expect(of(await patients.findManyByName("Bia"))).toEqual(["doc-1"]);
		const page = await patients.findPage({ orderBy, limit: 2 });
		expect(of(page.items)).toEqual(documents.slice(0, 2));
		const first = await patients.findCursor({ orderBy, limit: 2 });
		const second = await patients.findCursor({
			orderBy,
			limit: 2,
			after: first.next as string,
		});
		expect(of([...first.items, ...second.items])).toEqual(documents);
		const walked: string[] = [];
		await patients.forEachPage({ limit: 2 }, async (items) => {
			walked.push(...of(items));
		});
		expect(walked.sort()).toEqual(documents);
		expect(await patients.count({ where: { name: "Ana" } })).toBe(1);
	});

	test("a transaction and a lock read and write them (#197)", async () => {
		const { provider, rows, seen } = watchedProvider();
		const Patients = repositoryOf({
			entity: Patient,
			actions: ACTIONS,
			deletion: "soft",
		});
		class Move extends useCaseOf({
			name: "Move",
			blueprint: blueprintOf((ctx) => ({ id: ctx.string })),
			response: blueprintOf((ctx) => ({ was: ctx.string })),
			dependencies: { patients: Patients },
		}) {
			override async execute({ patients = this.dependencies.patients } = {}) {
				const patient = (await patients.findById(this.input.id, {
					lock: true,
				})) as Patient;
				const was = patient.document;
				patient.change.document("moved-secret");
				await patients.update(patient);
				return { was };
			}
		}
		const app = applicationOf({
			name: "clinic",
			provider,
			entities: { Patient },
			repositories: { Patients },
			useCases: { Move },
			commands: {
				Clinic: commandOf({
					name: "Clinic",
					useCases: { move: Move },
					transaction: true,
				}),
			},
			runtime: { cipher: CIPHER },
		});
		const { id } = await app.repositories.Patients.create(ANA);
		const { was } = await app.commands.Clinic.run("move", { id });
		expect(was).toBe("111.222");
		expect((await app.repositories.Patients.findById(id))?.document).toBe(
			"moved-secret",
		);
		expect((await rows("PatientRepository"))[0]?.document).toMatch(SEALED);
		expect(seen()).not.toContain("moved-secret");
	});

	test("an entity read by reference or by include has them, and a scoped one too (#197)", async () => {
		const { provider, rows, seen } = watchedProvider();
		class Visit extends entityOf(
			blueprintOf((ctx) => ({ clinic: ctx.string, patient: Patient })),
			{ name: "Visit" },
		) {}
		const Patients = repositoryOf({
			entity: Patient,
			actions: ["create", "findMany"],
			scope: { key: "clinic", context: "clinic" },
		});
		const Visits = repositoryOf({
			entity: Visit,
			actions: ["create", "findMany"],
			relations: [Patients],
			scope: { key: "clinic", context: "clinic" },
		});
		class See extends useCaseOf({
			name: "See",
			blueprint: blueprintOf(() => ({})),
			context: blueprintOf((ctx) => ({ clinic: ctx.string })),
			response: blueprintOf((ctx) => ({ documents: ctx.listOf(ctx.string) })),
			dependencies: { patients: Patients, visits: Visits },
		}) {
			override async execute({
				patients = this.dependencies.patients,
				visits = this.dependencies.visits,
			} = {}) {
				const { clinic: _, ...ana } = ANA;
				const patient = await patients.create(ana);
				await visits.create({ patient });
				const [visit] = await visits.findMany();
				const [direct] = await patients.findMany();
				return {
					documents: [visit?.patient.document, direct?.document] as string[],
				};
			}
		}
		const app = applicationOf({
			name: "clinic",
			provider,
			entities: { Patient, Visit },
			repositories: { Patients, Visits },
			useCases: { See },
			commands: {
				Clinic: commandOf({ name: "Clinic", useCases: { see: See } }),
			},
			runtime: { cipher: CIPHER },
		});
		const { documents } = await app.commands.Clinic.run(
			"see",
			{},
			{ context: { clinic: "north" } },
		);
		expect([...documents]).toEqual(["111.222", "111.222"]);
		expect((await rows("PatientRepository"))[0]?.document).toMatch(SEALED);
		expect(seen()).not.toContain("111.222");
	});

	test("without encrypted keys the provider is the one it was given (#197)", () => {
		class Clinic extends entityOf(
			blueprintOf((ctx) => ({ name: ctx.string })),
			{ name: "Clinic" },
		) {}
		const provider = inMemoryProvider();
		const Clinics = repositoryOf({
			entity: Clinic,
			actions: ["findMany"],
			provider,
		});
		expect((Clinics as unknown as { provider: unknown }).provider).toBe(
			provider,
		);
	});
});

describe("what the store cannot read is refused", () => {
	const reasonOf = (settings: object): string => {
		try {
			repositoryOf({ entity: Patient, actions: ["create"], ...settings });
		} catch (error) {
			expect(error).toBeInstanceOf(InvalidRepositoryDeclaration);
			return (error as Error).message;
		}
		throw new Error("Expected the repository to be refused");
	};

	test("at declaration: indexes, text, scope, parents and findManyBy (#197)", () => {
		expect(reasonOf({ indexes: { by: { where: ["document"] } } })).toContain(
			"encrypted",
		);
		expect(
			reasonOf({ indexes: { by: { where: [], orderBy: "document" } } }),
		).toContain("sensitive");
		expect(reasonOf({ text: ["document"] })).toContain("sensitive");
		expect(
			reasonOf({ scope: { key: "document", context: "document" } }),
		).toContain("encrypted");
		expect(reasonOf({ actions: ["findManyByDocument"] })).toContain(
			"encrypted",
		);
		class Clinic extends entityOf(
			blueprintOf((ctx) => ({ name: ctx.string })),
			{ name: "Clinic" },
		) {}
		const Clinics = repositoryOf({ entity: Clinic, actions: ["create"] });
		expect(
			reasonOf({
				parents: { document: { repository: Clinics, onDelete: "cascade" } },
			}),
		).toContain("encrypted");
	});

	test("in a query: where, or, orderBy, aggregate, increment and the condition of a patch (#197)", async () => {
		const { patients } = clinicOf();
		const { id } = await patients.create(ANA);
		const refused = async (call: Promise<unknown>) => {
			const error = await failureOf(call);
			expect(error).toBeInstanceOf(InvalidRepositoryQuery);
			expect(error.message).toMatch(/encrypted|sensitive/);
			expect(toldBy(error)).not.toContain("111.222");
		};
		const document = "111.222";
		await refused(patients.findMany({ where: { document } }));
		await refused(
			patients.findMany({ where: { document: { in: [document] } } }),
		);
		await refused(
			patients.findMany({ where: { or: [{ name: "x" }, { document }] } }),
		);
		await refused(patients.exists({ where: { document } }));
		await refused(patients.count({ where: { document } }));
		await refused(
			patients.findMany({ orderBy: [{ key: "document", direction: "asc" }] }),
		);
		await refused(patients.patch(id, { name: "x" }, { where: { document } }));
		await refused(
			patients.deleteMany({ where: { document }, limit: 1 } as never),
		);
		await refused(
			patients.aggregate({ by: ["document"], give: { n: "count" } } as never),
		);
	});

	test("a number that is encrypted takes no increment (#197)", async () => {
		class Account extends entityOf(
			blueprintOf((ctx) => ({ balance: ctx.integer, visits: ctx.integer })),
			{
				name: "Account",
				change: ["balance", "visits"],
				encrypted: ["balance"],
			},
		) {}
		const app = applicationOf({
			name: "bank",
			entities: { Account },
			repositories: {
				Accounts: repositoryOf({
					entity: Account,
					actions: ["create", "increment", "incrementMany"],
				}),
			},
			runtime: { cipher: CIPHER },
		});
		const { Accounts } = app.repositories;
		const { id } = await Accounts.create({ balance: 10, visits: 1 });
		expect(
			(await failureOf(Accounts.increment(id, { balance: 1 }))).message,
		).toContain('"balance"');
		await failureOf(
			Accounts.incrementMany({ where: {}, by: { balance: 1 }, limit: 5 }),
		);
		expect((await Accounts.increment(id, { visits: 1 })).balance).toBe(10);
	});

	test("in a query a class writes by hand (#197)", async () => {
		const { patients } = clinicOf();
		const { provider, context } = patients as unknown as {
			provider: IRepositoryProvider;
			context: RepositoryContext;
		};
		const where = { document: "111.222" };
		await patients.create(ANA);
		for (const call of [
			() => provider.findMany(context, { where }),
			() => provider.findOne(context, { where: { or: [where] } }),
			() => provider.count(context, { where }),
			() =>
				provider.findMany(context, {
					orderBy: [{ key: "document", direction: "asc" }],
				}),
			() => provider.increment?.(context, "x", { document: 1 }),
			() => provider.patch?.(context, "x", {}, { where }),
			() => provider.patch?.(context, "x", {}, { absent: ["document"] }),
		]) {
			expect(await failureOf(call() as Promise<unknown>)).toBeInstanceOf(
				InvalidRepositoryQuery,
			);
		}
	});
});

describe("a stored value that does not open", () => {
	test("is a rejected row, and nothing tells the value, the stored text or the key (#197)", async () => {
		const { patients, rows, write } = clinicOf();
		const { id } = await patients.create(ANA);
		const [row] = (await rows("PatientRepository")) as [RepositoryData];
		const sealed = row.document as string;
		for (const document of [
			"plain-secret",
			`${sealed.slice(0, -4)}AAAA`,
			// That of another key of the same row.
			row.notes,
			sealed.replace(":a:", ":gone:"),
			"afora:enc:9:a:AAAA",
		]) {
			await write("PatientRepository", { ...row, document });
			const error = await failureOf(patients.findById(id));
			expect(error).toBeInstanceOf(InvalidRepositoryData);
			const told = toldBy(error);
			expect(told).toContain('"document" of Patient');
			for (const secret of [document as string, keyOf(1), ...SECRETS]) {
				expect(told).not.toContain(secret);
			}
		}
	});

	test("a cipher that fails is told without what it said (#197)", async () => {
		const failing: Cipher = {
			...CIPHER,
			encrypt: async (plain) => {
				throw new TypeError(`cannot send ${new TextDecoder().decode(plain)}`);
			},
		};
		const { patients, rows } = clinicOf(failing);
		const error = await failureOf(patients.create(ANA));
		expect(error.name).toBe("CipherFailed");
		expect(error.message).toContain("TypeError");
		for (const secret of SECRETS) expect(toldBy(error)).not.toContain(secret);
		expect(await rows("PatientRepository").catch(() => [])).toEqual([]);
	});
});

describe("app.migrate", () => {
	const two = aesGcmCipher({
		keys: { b: keyOf(2), a: keyOf(1) },
		current: "b",
	});

	test("follows a renamed key and a renamed entity (#197)", async () => {
		const store = watchedProvider();
		class Person extends entityOf(
			blueprintOf((ctx) => ({ doc: ctx.string })),
			{ name: "Person", encrypted: ["doc"] },
		) {}
		const old = applicationOf({
			name: "clinic",
			provider: store.provider,
			entities: { Person },
			repositories: {
				People: repositoryOf({ entity: Person, actions: ["create"] }),
			},
			runtime: { cipher: CIPHER },
		});
		const { id } = await old.repositories.People.create({ doc: "111.222" });

		class Client extends entityOf(
			blueprintOf((ctx) => ({
				document: ctx.string.with({ renamedFrom: "doc" }),
			})),
			{ name: "Client", encrypted: ["document"], previousNames: ["Person"] },
		) {}
		const app = applicationOf({
			name: "clinic",
			provider: store.provider,
			entities: { Client },
			repositories: {
				Clients: repositoryOf({ entity: Client, actions: ["findById"] }),
			},
			runtime: { cipher: two },
		});
		const report = await app.migrate({ mode: "apply", destructive: true });
		expect(report.entities.Client?.movedFromPreviousNames).toBe(1);
		expect((await app.repositories.Clients.findById(id))?.document).toBe(
			"111.222",
		);
		const [row] = await store.rows("ClientRepository");
		expect(row?.document).toMatch(/^afora:enc:1:b:/);
		const again = await app.migrate({ mode: "check" });
		expect(again.entities.Client?.upToDate).toBe(1);
		expect(store.seen()).not.toContain("111.222");
	});

	test("an upgrade step reads a key the entity had in clear, and never stores it so (#197)", async () => {
		const store = watchedProvider();
		class V1 extends entityOf(
			blueprintOf((ctx) => ({ full: ctx.string })),
			{ name: "Client", encrypted: ["full"] },
		) {}
		const before = applicationOf({
			name: "clinic",
			provider: store.provider,
			entities: { Client: V1 },
			repositories: {
				Clients: repositoryOf({ entity: V1, actions: ["create"] }),
			},
			runtime: { cipher: CIPHER },
		});
		const { id } = await before.repositories.Clients.create({
			full: "Ana Lima",
		});
		class V2 extends entityOf(
			blueprintOf((ctx) => ({ first: ctx.string })),
			{
				name: "Client",
				encrypted: ["first"],
				schemaVersion: 2,
				upgrade: {
					2: (data) => ({
						...data,
						first: String(data.full).split(" ")[0],
					}),
				},
			},
		) {}
		const app = applicationOf({
			name: "clinic",
			provider: store.provider,
			entities: { Client: V2 },
			repositories: {
				Clients: repositoryOf({ entity: V2, actions: ["findById"] }),
			},
			runtime: { cipher: CIPHER },
		});
		expect((await app.repositories.Clients.findById(id))?.first).toBe("Ana");
		await app.migrate({ mode: "apply" });
		const [kept] = await store.rows("ClientRepository");
		expect(kept?.first).toMatch(SEALED);
		expect(kept?.full).toMatch(SEALED);
		await app.migrate({ mode: "apply", destructive: true });
		expect((await store.rows("ClientRepository"))[0]?.full).toBeUndefined();
		expect(store.seen()).not.toContain("Lima");
	});

	test("lists the rows it cannot read, and rewrites the others (#197)", async () => {
		const { patients, rows, write, provider } = clinicOf();
		const good = await patients.create(ANA);
		const bad = await patients.create({ ...ANA, name: "Bia" });
		const row = (await rows("PatientRepository")).find(
			({ id }) => id === bad.id,
		) as RepositoryData;
		await write("PatientRepository", { ...row, document: "plain-secret" });
		const Patients = repositoryOf({
			entity: Patient,
			actions: ["findById"],
			provider,
		});
		const app = applicationOf({
			name: "clinic",
			entities: { Patient },
			repositories: { Patients },
			runtime: { cipher: two },
		});
		const report = await app.migrate({ mode: "apply" });
		const told = report.entities.Patient;
		expect(told?.upgraded).toBe(1);
		expect(told?.invalid.map(({ id }) => id)).toEqual([bad.id]);
		expect(JSON.stringify(told)).not.toContain("plain-secret");
		const after = await rows("PatientRepository");
		expect(after.find(({ id }) => id === bad.id)?.document).toBe(
			"plain-secret",
		);
		expect(after.find(({ id }) => id === good.id)?.document).toMatch(
			/^afora:enc:1:b:/,
		);
	});
});

describe("the copies of an entity", () => {
	for (const [name, policy] of [
		["publishEvents", publishEvents],
		["outboxEvents", outboxEvents],
	] as const) {
		test(`an event through ${name} has them masked, in the store and where it is published (#197)`, async () => {
			const { provider, seen } = watchedProvider();
			const broker = memoryPublisher();
			class Person extends entityOf(
				blueprintOf((ctx) => ({ name: ctx.string, document: ctx.string })),
				{
					name: "Person",
					encrypted: ["document"],
					onCreate: () => Created,
				},
			) {}
			const Created: EventDefinition = eventOf("PersonCreated", Person);
			const People = repositoryOf({ entity: Person, actions: ["create"] });
			const Deliveries = deliveriesOf();
			const app = applicationOf({
				name: "clinic",
				provider,
				entities: { Person, Delivery },
				repositories: { People, Deliveries },
				commands: {
					Desk: commandOf({
						name: "Desk",
						useCases: (ctx) => ({ add: ctx.create(People) }),
						transaction: true,
						events: policy({ publisher: "broker", topic: "people" }),
					}),
				},
				publishers: { broker },
				delivery: { repository: Deliveries },
				runtime: { cipher: CIPHER },
			});
			const answer = await app.commands.Desk.run("add", {
				name: "Ana",
				document: "111.222",
			});
			await app.deliveries.drain();
			expect(broker.published.length).toBe(1);
			expect(JSON.stringify(broker.published)).toContain("Ana");
			expect(JSON.stringify(broker.published)).not.toContain("111.222");
			expect(JSON.stringify(answer)).not.toContain("111.222");
			expect(seen()).not.toContain("111.222");
		});
	}

	test("an event cannot copy one into a key that is not sensitive (#197)", () => {
		class Person extends entityOf(
			blueprintOf((ctx) => ({ document: ctx.string })),
			{ name: "Person", encrypted: ["document"] },
		) {}
		expect(() =>
			eventOf("PersonCreated", Person, {
				payload: blueprintOf((ctx) => ({ document: ctx.string })),
			}),
		).toThrow("sensitive");
	});

	test("the payload of a stored delivery is encrypted by an entity of its own (#197)", async () => {
		const { provider, rows, seen } = watchedProvider();
		const broker = memoryPublisher();
		class Kept extends entityOf(
			blueprintOf((ctx) => ({
				kind: ctx.enumOf(["publish", "subscription", "job"]),
				queue: ctx.string,
				target: ctx.string,
				status: ctx.enumOf(["pending", "held", "done", "dead"]),
				dueAt: ctx.dateTime,
				attempts: ctx.integer,
				payload: ctx.json,
				key: ctx.optionalOf(ctx.string),
				next: ctx.optionalOf(ctx.id),
				claimedBy: ctx.optionalOf(ctx.string),
				lastError: ctx.optionalOf(ctx.string),
			})),
			{
				name: "Delivery",
				versioned: true,
				unique: ["key"],
				change: ["status", "dueAt", "attempts", "claimedBy", "lastError"],
				encrypted: ["payload"],
			},
		) {}
		const Deliveries = repositoryOf({
			entity: Kept,
			actions: [
				"findById",
				"findByKey",
				"findMany",
				"count",
				"explain",
				"create",
				"update",
				"delete",
			],
			indexes: DeliveryIndexes,
			scans: "reject",
			deletion: "hard",
		});
		class Person extends entityOf(
			blueprintOf((ctx) => ({ name: ctx.string })),
			{ name: "Person", onCreate: () => Created },
		) {}
		const Created: EventDefinition = eventOf("PersonCreated", Person);
		const People = repositoryOf({ entity: Person, actions: ["create"] });
		const app = applicationOf({
			name: "clinic",
			provider,
			entities: { Person, Delivery: Kept },
			repositories: { People, Deliveries },
			commands: {
				Desk: commandOf({
					name: "Desk",
					useCases: (ctx) => ({ add: ctx.create(People) }),
					transaction: true,
					events: outboxEvents({ publisher: "broker", topic: "people" }),
				}),
			},
			publishers: { broker },
			delivery: { repository: Deliveries as never },
			runtime: { cipher: CIPHER },
		});
		await app.commands.Desk.run("add", { name: "Ana" });
		expect((await rows("DeliveryRepository"))[0]?.payload).toMatch(SEALED);
		await app.deliveries.drain();
		expect(JSON.stringify(broker.published)).toContain("Ana");
		expect(seen()).not.toContain("PersonCreated");
	});
});

test("a value that is not JSON is refused, and nothing is stored (#197)", async () => {
	class Shape extends entityOf(
		blueprintOf(() => ({ ratio: Anything })),
		{ name: "Shape", encrypted: ["ratio"] },
	) {}
	const store = watchedProvider();
	const app = applicationOf({
		name: "shapes",
		provider: store.provider,
		entities: { Shape },
		repositories: {
			Shapes: repositoryOf({ entity: Shape, actions: ["create"] }),
		},
		runtime: { cipher: CIPHER },
	});
	const error = await failureOf(
		app.repositories.Shapes.create({ ratio: 10n } as never),
	);
	expect(error.name).toBe("ValueNotEncrypted");
	expect(store.seen()).toBe("[]");
});
