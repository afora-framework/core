import { describe, expect, test } from "bun:test";
import type { IRepositoryProvider } from "../../src/adapters";
import { aesGcmCipher } from "../../src/experimental";
import {
	applicationOf,
	blueprintOf,
	commandOf,
	entityOf,
	repositoryOf,
	useCaseOf,
} from "../../src/index";

// What becomes of an encrypted value as its entity changes: one rule, for
// every store. Whatever is opened is sealed or dropped before a write, what
// does not open reaches no step, and no text a user writes locks a row.

// biome-ignore lint/suspicious/noExplicitAny: entities of any shape over one table
type Any = any;
type Row = Readonly<Record<string, unknown>>;

/** An empty store of the entity `Client`, whose keys are all optional texts. */
export interface EncryptedStore {
	readonly provider: IRepositoryProvider;
	/** The rows as they are stored. */
	rows(): Promise<readonly Row[]>;
}

const keyOf = (byte: number) =>
	btoa(String.fromCharCode(...new Uint8Array(32).fill(byte)));
const A = aesGcmCipher({ keys: { a: keyOf(1) }, current: "a" });
const B = aesGcmCipher({ keys: { b: keyOf(2) }, current: "b" });
const AB = aesGcmCipher({ keys: { b: keyOf(2), a: keyOf(1) }, current: "b" });

/** The columns the cases use, besides those of every entity. */
export const COLUMNS = ["n", "sec", "note", "memo", "old", "doc", "document"];

/** `provider`, with the rows of the last repository that called it. */
export function watched(provider: IRepositoryProvider): EncryptedStore {
	let context: Any;
	const seeing = (target: IRepositoryProvider): IRepositoryProvider =>
		new Proxy(target, {
			get(inner, member) {
				const value = Reflect.get(inner, member);
				if (typeof value !== "function") return value;
				if (member === "transaction") {
					return (run: (child: Any) => unknown, ...rest: unknown[]) =>
						value.call(inner, (child: Any) => run(seeing(child)), ...rest);
				}
				return (...args: Any[]) => {
					if (args[0]?.name === "ClientRepository") context = args[0];
					return value.apply(inner, args);
				};
			},
		});
	return {
		provider: seeing(provider),
		rows: async () => [
			...(await provider.findMany(context, { withDeleted: true })),
		],
	};
}

/** The entity `Client` with `keys` (a text each, or its `renamedFrom`), over `store`. */
function clientsOf(
	{ provider }: EncryptedStore,
	keys: Readonly<Record<string, string | null>>,
	options: Any,
	cipher: Any,
	more: Any = {},
) {
	const Client = entityOf(
		blueprintOf((ctx: Any) =>
			Object.fromEntries(
				Object.entries(keys).map(([key, renamedFrom]) => [
					key,
					renamedFrom === null
						? ctx.optional.string
						: ctx.optional.string.with({ renamedFrom }),
				]),
			),
		) as Any,
		{ name: "Client", change: Object.keys(keys), ...options },
	) as Any;
	const Clients = repositoryOf({
		entity: Client,
		deletion: "soft",
		actions: [
			"create",
			"findById",
			"findMany",
			"update",
			"delete",
			"restore",
			// A row of an older version is read first.
			...(options.upgrade === undefined ? ["patch"] : []),
			...(options.upgrade === undefined &&
			typeof provider.writeMany === "function"
				? ["patchMany"]
				: []),
		],
	} as Any) as Any;
	const app = applicationOf({
		name: "clinic",
		provider,
		entities: { Client },
		repositories: { Clients },
		...more(Clients),
		runtime: { cipher },
	} as Any) as Any;
	return {
		app,
		all: app.repositories.Clients,
		migrate: async (destructive = false) =>
			(await app.migrate({ mode: "apply", destructive })).entities.Client,
	};
}
const nothing = () => ({});

const told = async (promise: Promise<unknown>): Promise<string> => {
	try {
		await promise;
	} catch (error) {
		const parts: string[] = [];
		for (let at = error as Any; at; at = at.cause) parts.push(at.message);
		return parts.join(" <- ");
	}
	return "it did not fail";
};

const SEALED = /^afora:enc:1:[ab]:/;
/** Texts anyone may write: not of the form of an encrypted value, and of it. */
const LOOKALIKES = ["afora:enc:hello", "afora:enc:1:a:AAAA", "afora:enc:9:x:y"];

const bump = { 2: (data: Any) => ({ ...data, n: `${data.n}!` }) };

/** The cases, over the empty stores `storeOf` gives. */
export function encryptedRowCases(
	name: string,
	storeOf: () => Promise<EncryptedStore>,
): void {
	describe(`the rows of an entity whose encrypted keys change, on ${name}`, () => {
		test("a text that looks encrypted moves with its key, and locks no row (#197)", async () => {
			const store = await storeOf();
			const v1 = clientsOf(
				store,
				{ note: null, sec: null },
				{ encrypted: ["sec"] },
				A,
				nothing,
			);
			const ids = new Map<string, string>();
			for (const note of ["hi", ...LOOKALIKES]) {
				ids.set(note, (await v1.all.create({ note, sec: "s" })).id);
			}
			const v2 = clientsOf(
				store,
				{ memo: "note", sec: null },
				{ encrypted: ["sec"] },
				A,
				nothing,
			);
			const memos = async () =>
				(await v2.all.findMany()).map(({ memo }: Any) => memo).sort();
			const expected = ["hi", ...LOOKALIKES].sort();
			expect(await memos()).toEqual(expected);
			expect((await v2.migrate()).invalid).toEqual([]);
			expect(await memos()).toEqual(expected);
			expect((await store.rows()).map(({ memo }) => memo).sort()).toEqual(
				expected,
			);
			const id = ids.get("afora:enc:hello");
			expect((await v2.all.patch(id, { memo: "x" })).memo).toBe("x");
			await v2.all.delete(id);
		});

		test("a text that looks encrypted, in a key that is gone, passes a step (#197)", async () => {
			const store = await storeOf();
			const v1 = clientsOf(
				store,
				{ note: null, n: null, sec: null },
				{ encrypted: ["sec"] },
				A,
				nothing,
			);
			for (const note of LOOKALIKES) {
				await v1.all.create({ note, n: "1", sec: "s" });
			}
			const v2 = clientsOf(
				store,
				{ n: null, sec: null },
				{ encrypted: ["sec"], schemaVersion: 2, upgrade: bump },
				A,
				nothing,
			);
			expect((await v2.all.findMany()).map(({ n }: Any) => n)).toEqual([
				"1!",
				"1!",
				"1!",
			]);
			expect((await v2.migrate()).invalid).toEqual([]);
			expect((await store.rows()).map(({ note }) => note).sort()).toEqual(
				[...LOOKALIKES].sort(),
			);
		});

		test("a step that does not read a key whose encryption key is gone passes it on (#197)", async () => {
			const store = await storeOf();
			const v1 = clientsOf(
				store,
				{ old: null, n: null, sec: null },
				{ encrypted: ["old", "sec"] },
				A,
				nothing,
			);
			const { id } = await v1.all.create({ old: "o", n: "1" });
			const before = (await store.rows())[0]?.old;
			expect(before).toMatch(SEALED);
			const step = (upgrade: object) =>
				clientsOf(
					store,
					{ n: null, sec: null },
					{ encrypted: ["sec"], schemaVersion: 2, upgrade },
					B,
					nothing,
				);
			const reading = step({
				2: (data: Any) => ({ ...data, n: `${data.old}` }),
			});
			const failure = await told(reading.all.findById(id));
			expect(failure).toContain('The stored "old" of Client cannot be read');
			expect(failure).not.toContain(String(before));
			expect((await reading.migrate()).invalid).toHaveLength(1);

			// Built from nothing too: the store loses no value without destructive.
			const fresh = step({
				2: (data: Any) => ({ id: data.id, createdAt: data.createdAt, n: "2" }),
			});
			expect((await fresh.all.findById(id)).n).toBe("2");
			const v2 = step(bump);
			expect((await v2.all.findById(id)).n).toBe("1!");
			expect(await v2.migrate()).toMatchObject({ upgraded: 1, invalid: [] });
			expect((await store.rows())[0]).toMatchObject({ n: "1!", old: before });
			expect((await v2.migrate(true)).invalid).toEqual([]);
			expect((await store.rows())[0]?.old ?? null).toBeNull();
		});

		test("a restore keeps sealed what was, and in clear what was (#197)", async () => {
			const store = await storeOf();
			const clear = clientsOf(
				store,
				{ old: null, n: null, sec: null },
				{ encrypted: ["sec"] },
				A,
				nothing,
			);
			const sealed = clientsOf(
				store,
				{ old: null, n: null, sec: null },
				{ encrypted: ["sec", "old"] },
				A,
				nothing,
			);
			const v2 = clientsOf(
				store,
				{ n: null, sec: null },
				{ encrypted: ["sec"] },
				A,
				nothing,
			);
			for (const [from, old, n] of [
				[sealed, "afora:enc:SECRET", "1"],
				[sealed, "secret", "2"],
				[clear, "CLEAR", "3"],
			] as const) {
				const { id } = await from.all.create({ old, n });
				await from.all.delete(id);
				// Without a step nor a renamed key, the entity refuses the key it does
				// not have, once the row is written.
				await told(v2.all.restore(id));
			}
			const rows = Object.fromEntries(
				(await store.rows()).map((row) => [String(row.n), row.old]),
			);
			// A store may leave out a key its entity does not have.
			if (rows["3"] === undefined || rows["3"] === null) return;
			expect(rows["1"]).toMatch(SEALED);
			expect(rows["2"]).toMatch(SEALED);
			expect(rows["3"]).toBe("CLEAR");
		});

		test("an old name left beside the new one refuses no row (#197)", async () => {
			const store = await storeOf();
			const v1 = clientsOf(
				store,
				{ doc: null, sec: null },
				{ encrypted: ["doc", "sec"] },
				A,
				nothing,
			);
			const { id } = await v1.all.create({ doc: "one", sec: "s" });
			const both = clientsOf(
				store,
				{ doc: null, document: null, sec: null },
				{ encrypted: ["doc", "sec"] },
				A,
				nothing,
			);
			await both.all.patch(id, { document: "public" });
			const doc = (await store.rows())[0]?.doc;
			const renamed = { document: "doc", sec: null };
			const v2 = clientsOf(store, renamed, { encrypted: ["sec"] }, A, nothing);
			expect((await v2.all.findById(id)).document).toBe("public");
			expect((await v2.migrate()).invalid).toEqual([]);
			expect((await store.rows())[0]?.doc).toMatch(SEALED);

			// Without the new one, its value would move there in clear.
			const pending = await v1.all.create({ doc: "não é", sec: "s" });
			expect(await told(v2.all.findById(pending.id))).toContain(
				'"document" now, which is not in encrypted',
			);
			expect((await v2.migrate()).invalid).toHaveLength(1);
			await v1.all.delete(pending.id);
			expect(JSON.stringify(await store.rows())).not.toContain("não é");

			// Beside an encrypted one, and its encryption key gone.
			const v3 = clientsOf(
				store,
				renamed,
				{ encrypted: ["document"], acceptPlain: ["document"] },
				B,
				nothing,
			);
			expect((await v3.all.findById(id)).document).toBe("public");
			await v3.migrate();
			const row = (await store.rows()).find((stored) => stored.id === id);
			expect(row?.doc).toBe(doc);
			expect(row?.document).toMatch(/^afora:enc:1:b:/);
		});

		test("many rows changed at once, and a transaction undone, leave them sealed (#197)", async () => {
			const store = await storeOf();
			const v1 = clientsOf(
				store,
				{ doc: null, old: null, n: null, sec: null },
				{ encrypted: ["doc", "old", "sec"] },
				A,
				nothing,
			);
			const ids: string[] = [];
			for (const n of ["1", "2", "3"]) {
				const made = await v1.all.create({ doc: `d${n}`, old: `o${n}`, n });
				ids.push(made.id);
			}
			const v2 = clientsOf(
				store,
				{ document: "doc", n: null, sec: null },
				{ encrypted: ["document", "sec"] },
				AB,
				(Clients: Any) => {
					if (store.provider.capabilities?.transactions !== true) return {};
					class Undone extends useCaseOf({
						name: "Undone",
						blueprint: blueprintOf((ctx) => ({ id: ctx.string })),
						response: blueprintOf((ctx) => ({ done: ctx.boolean })),
						dependencies: { clients: Clients as Any },
					}) {
						override async execute(): Promise<{ done: boolean }> {
							const { clients } = this.dependencies as Any;
							await clients.patch(this.input.id, { document: "lost" });
							throw new Error("undone");
						}
					}
					return {
						commands: {
							Change: commandOf({
								name: "Change",
								transaction: true,
								useCases: { undone: Undone },
							} as Any),
						},
					};
				},
			);
			const run = v2.app.commands.Change;
			if (run !== undefined) {
				const before = await store.rows();
				expect(await told(run.run("undone", { id: ids[0] }))).toContain(
					"undone",
				);
				expect(await store.rows()).toEqual([...before]);
			}
			expect((await v2.migrate()).invalid).toEqual([]);
			const many = typeof v2.all.patchMany === "function";
			if (many)
				await v2.all.patchMany({
					where: { n: "1" },
					set: { sec: "all" },
					limit: 10,
				});
			const rows = await store.rows();
			expect(rows).toHaveLength(3);
			for (const row of rows) {
				expect(row.document).toMatch(/^afora:enc:1:b:/);
				if (row.old != null) expect(row.old).toMatch(/^afora:enc:1:b:/);
				if (row.doc != null) expect(row.doc).toMatch(SEALED);
			}
			expect(
				(await v2.all.findMany())
					.map((row: Any) => [row.document, row.sec])
					.sort(),
			).toEqual([
				["d1", many ? "all" : undefined],
				["d2", undefined],
				["d3", undefined],
			]);
		});
	});
}
