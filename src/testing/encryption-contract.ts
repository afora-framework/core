import type {
	IRepositoryProvider,
	RepositoryContext,
	RepositoryData,
} from "../adapters";
import { aesGcmCipher } from "../core/encryption/cipher";
import type { Cipher } from "../core/encryption/types/cipher.interface";
import {
	applicationOf,
	blueprintOf,
	entityOf,
	InvalidRepositoryData,
	RepositoryOf,
	repositoryOf,
} from "../index";
import type { ContractRunner } from "./provider-contract";

type Row = Record<string, unknown>;

/** What the cases of `encrypted` keys use of the provider contract. */
export interface EncryptionCases {
	readonly expect: ContractRunner["expect"];
	readonly it: (name: string, body: () => Promise<void>) => void;
	readonly makeProvider: () =>
		| IRepositoryProvider
		| Promise<IRepositoryProvider>;
	/** A row whose id an entity accepts. */
	readonly row: (overrides?: Row) => Row;
	readonly failure: (promise: Promise<unknown>) => Promise<unknown>;
}

/** Keys for these cases only: never use one that is written in a source file. */
const KEYS = {
	one: "AQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQE=",
	two: "AgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgI=",
};
const ONE = aesGcmCipher({ keys: { one: KEYS.one }, current: "one" });
const BOTH = aesGcmCipher({ keys: KEYS, current: "two" });
const TWO = aesGcmCipher({ keys: { two: KEYS.two }, current: "two" });

/** The context of the repository of `Accounts`, as the rows of these cases are written in clear with. */
function contextOf(): RepositoryContext {
	class Accounts extends entityOf(
		blueprintOf((ctx) => ({ email: ctx.string, name: ctx.string })),
		{ name: "Accounts" },
	) {}
	return {
		entity: Accounts,
		name: "AccountsRepository",
		unique: ["id", "email"],
		indexes: {},
		env: {},
	} as unknown as RepositoryContext;
}

/** The cases of the `encrypted` keys of an entity, over the entity `Accounts` with `name` encrypted (#197). */
export function encryptionCases(kit: EncryptionCases): void {
	const { expect, it, makeProvider, row, failure } = kit;

	/** The store under test, and what a repository with `cipher` reads and writes through. */
	const opened = (
		provider: IRepositoryProvider,
		cipher: Cipher,
		acceptPlain: readonly "name"[] = [],
	) => {
		class Accounts extends entityOf(
			blueprintOf((ctx) => ({ email: ctx.string, name: ctx.string })),
			{ name: "Accounts", encrypted: ["name"], acceptPlain },
		) {}
		class Repository extends RepositoryOf(
			repositoryOf({ entity: Accounts, actions: ["findMany"], provider }),
		) {
			get store(): IRepositoryProvider {
				return this.provider as IRepositoryProvider;
			}
		}
		const app = applicationOf({
			name: "contract",
			entities: { Accounts },
			repositories: { Accounts: new Repository() },
			runtime: { cipher },
		} as never) as unknown as {
			readonly repositories: { readonly Accounts: Repository };
			migrate(options: object): Promise<{
				entities: Record<
					string,
					{
						readonly upgraded: number;
						readonly upToDate: number;
						readonly invalid: readonly unknown[];
					}
				>;
			}>;
		};
		return { app, store: app.repositories.Accounts.store };
	};
	const fixture = async () => {
		const provider = await makeProvider();
		const context = contextOf();
		const stored = async (id: unknown): Promise<RepositoryData> =>
			(await provider.findOne(context, { where: { id } })) as RepositoryData;
		return { provider, context, stored };
	};
	const sealedWith = (value: unknown, keyId: string): boolean =>
		typeof value === "string" && value.startsWith(`afora:enc:1:${keyId}:`);
	const unreadable = async (read: Promise<unknown>): Promise<boolean> =>
		(await failure(read)) instanceof InvalidRepositoryData;

	it("an encrypted key is never stored in clear, and is read back as it was", async () => {
		for (const name of ["Ana", "", "ação 🙂", 7, { list: ["a", 1, null] }]) {
			const { provider, context, stored } = await fixture();
			const { store } = opened(provider, ONE);
			const data = row({ name });
			await store.insert(context, data);
			const first = (await stored(data.id)).name;
			expect(sealedWith(first, "one")).toBe(true);
			const where = { id: data.id };
			expect(await store.findOne(context, { where })).toEqual(data);
			expect(await store.findMany(context)).toEqual([data]);
			// The same value again gives another text.
			await store.update(context, data);
			const second = (await stored(data.id)).name;
			expect(sealedWith(second, "one") && second !== first).toBe(true);
			expect(await store.findOne(context, { where })).toEqual(data);
		}
	});

	/** One stored row, sealed by the first key. */
	const written = async () => {
		const made = await fixture();
		const { store } = opened(made.provider, ONE);
		const data = row({ name: "Ana", visits: 1 });
		await store.insert(made.context, data);
		return { ...made, store, data, id: data.id as string };
	};

	it("patch encrypts what it writes", async () => {
		const { provider, context, stored, store, data, id } = await written();
		if (provider.capabilities?.patch !== true) return;
		const patched = await store.patch?.(context, id, { name: "Bia" });
		expect(patched).toEqual({ ...data, name: "Bia" });
		expect(sealedWith((await stored(id)).name, "one")).toBe(true);
	});

	it("increment encrypts what it sets and creates", async () => {
		const { provider, context, stored, store, data, id } = await written();
		if (provider.capabilities?.atomic !== true) return;
		const added = await store.increment?.(
			context,
			id,
			{ visits: 1 },
			{ set: { name: "Cy" } },
		);
		expect(added).toEqual({ ...data, name: "Cy", visits: 2 });
		expect(sealedWith((await stored(id)).name, "one")).toBe(true);
		const other = row({ name: "Di", visits: 1 });
		await store.increment?.(
			context,
			other.id as string,
			{ visits: 1 },
			{ create: other },
		);
		expect(sealedWith((await stored(other.id)).name, "one")).toBe(true);
	});

	it("writeMany encrypts what it writes", async () => {
		const { provider, context, stored, store, id } = await written();
		if (provider.capabilities?.many !== true) return;
		await store.writeMany?.(
			context,
			{ where: { id } },
			{ set: { name: "Eva" }, limit: 10 },
		);
		expect(sealedWith((await stored(id)).name, "one")).toBe(true);
		const read = await store.findOne(context, { where: { id } });
		expect(read?.name).toBe("Eva");
	});

	it("a transaction encrypts what it writes", async () => {
		const { provider, context, stored } = await fixture();
		if (provider.capabilities?.transactions !== true) return;
		const { store } = opened(provider, ONE);
		const data = row({ name: "Ana" });
		const read = await store.transaction?.(async (child) => {
			await child.insert(context, data);
			return child.findOne(context, { where: { id: data.id } });
		});
		expect(read).toEqual(data);
		expect(sealedWith((await stored(data.id)).name, "one")).toBe(true);
	});

	it("a value in clear, or moved from another key, is refused", async () => {
		const { provider, context, stored } = await fixture();
		const { store } = opened(provider, ONE);
		const data = row({ name: "Ana" });
		const where = { id: data.id };
		await provider.insert(context, data);
		expect(await unreadable(store.findOne(context, { where }))).toBe(true);
		await store.update(context, data);
		const { name } = await stored(data.id);
		class Other extends entityOf(
			blueprintOf((ctx) => ({ email: ctx.string, name: ctx.string })),
			{ name: "Others", encrypted: ["email", "name"] },
		) {}
		class Others extends RepositoryOf(
			repositoryOf({ entity: Other, actions: ["findMany"], provider }),
		) {
			get store(): IRepositoryProvider {
				return this.provider as IRepositoryProvider;
			}
		}
		const app = applicationOf({
			name: "contract",
			entities: { Others: Other },
			repositories: { Others: new Others() },
			runtime: { cipher: ONE },
		} as never) as unknown as {
			readonly repositories: { readonly Others: Others };
		};
		// The rows of `Accounts`, as another entity would read them.
		await provider.update(context, { ...data, name });
		const others = app.repositories.Others.store;
		expect(await unreadable(others.findOne(context, { where }))).toBe(true);
	});

	it("a key is replaced: old rows are read, and app.migrate writes them with the new one", async () => {
		const { provider, context, stored } = await fixture();
		const rows = [row({ name: "Ana" }), row({ name: "Bia" })];
		const before = opened(provider, ONE);
		for (const data of rows) await before.store.insert(context, data);

		const { app, store } = opened(provider, BOTH);
		expect((await store.findMany(context)).map(({ name }) => name)).toEqual([
			"Ana",
			"Bia",
		]);
		const check = await app.migrate({ mode: "check" });
		expect(check.entities.Accounts?.upgraded).toBe(2);
		expect(sealedWith((await stored(rows[0]?.id)).name, "one")).toBe(true);
		await app.migrate({ mode: "apply", pageSize: 1 });
		for (const { id } of rows) {
			expect(sealedWith((await stored(id)).name, "two")).toBe(true);
		}
		const after = opened(provider, TWO);
		const again = await after.app.migrate({ mode: "check" });
		expect([
			again.entities.Accounts?.upToDate,
			again.entities.Accounts?.invalid.length,
		]).toEqual([2, 0]);
	});

	it("a table in clear is encrypted by app.migrate, with acceptPlain", async () => {
		const { provider, context, stored } = await fixture();
		const data = row({ name: "Ana" });
		await provider.insert(context, data);
		const refusing = await opened(provider, ONE).app.migrate({ mode: "apply" });
		expect(refusing.entities.Accounts?.invalid.length).toBe(1);
		expect((await stored(data.id)).name).toBe("Ana");

		const { app, store } = opened(provider, ONE, ["name"]);
		const where = { id: data.id };
		expect((await store.findOne(context, { where }))?.name).toBe("Ana");
		await app.migrate({ mode: "apply" });
		expect(sealedWith((await stored(data.id)).name, "one")).toBe(true);
		const strict = opened(provider, ONE);
		expect((await strict.store.findOne(context, { where }))?.name).toBe("Ana");
	});
}
