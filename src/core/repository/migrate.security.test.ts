import { describe, expect, test } from "bun:test";
import {
	type RepositoryContext,
	type RepositoryData,
	SCHEMA_VERSION_KEY,
} from "../../adapters";
import {
	applicationOf,
	blueprintOf,
	entityOf,
	inMemoryProvider,
	repositoryOf,
	wrapProvider,
} from "../../index";
import { InvalidSchemaMigration } from "../application/exceptions";
import { HeldRow } from "./stored-row";
import type { IRepositoryProvider } from "./types/repository.interface";

const options = {
	name: "Wallet",
	schemaVersion: 2,
	change: ["owner"],
	upgrade: {
		// Reads another key than the one it gives.
		2: (data: Readonly<Record<string, unknown>>) => ({
			...data,
			label: `${data.owner}: ${data.amount ?? data.balance}`,
		}),
	},
} as const;
const shape = blueprintOf((ctx) => ({
	balance: ctx.integer.with({ renamedFrom: "amount" }),
	owner: ctx.string,
	label: ctx.string,
}));
class Wallet extends entityOf(shape, options) {}
class VersionedWallet extends entityOf(shape, {
	...options,
	versioned: true,
}) {}

/** The capabilities of a provider that compares no row in its `update`. */
const holding = Object.freeze({
	transactions: true,
	atomic: true,
	[HeldRow]: true,
});

const createdAt = "2026-01-01T00:00:00.000Z";
const deletedAt = "2026-01-02T00:00:00.000Z";
const [a, b, c, d, e, f] = ["a", "b", "c", "d", "e", "f"].map(
	(last) => `0190a1b2-c3d4-7e5f-8a9b-00000000000${last}`,
) as [string, string, string, string, string, string];
const ids = [a, b, c, d, e, f];

/**
 * An application over six rows of the old shape. `between` runs once, after
 * the page was read and before the first row of it is rewritten.
 */
async function setup(
	entity: typeof Wallet | typeof VersionedWallet,
	between: (provider: IRepositoryProvider, raw: RepositoryContext) => unknown,
	adapt: (provider: IRepositoryProvider) => IRepositoryProvider = (p) => p,
	stored: Readonly<Record<string, unknown>> = {},
) {
	const provider = inMemoryProvider();
	const calls: string[] = [];
	let raw: RepositoryContext | undefined;
	let ran = false;
	const watched = wrapProvider(adapt(provider), {
		async around({ operation, context }, next) {
			calls.push(operation);
			const result = await next();
			if (operation === "findMany" && !ran) {
				ran = true;
				await between(provider, context as RepositoryContext);
			}
			return result;
		},
	});
	const Wallets = repositoryOf({
		entity,
		actions: ["findMany", "findById", "increment", "update"],
	});
	const app = applicationOf({
		name: "bank",
		entities: { Wallet: entity },
		repositories: { Wallets },
		provider: watched,
	});
	raw = {
		entity,
		name: "WalletRepository",
		unique: ["id"],
		indexes: {},
		env: {},
	} as unknown as RepositoryContext;
	for (const id of ids)
		await provider.insert(raw, {
			id,
			createdAt,
			amount: 100,
			owner: "ana",
			...stored,
		});
	const rows = async () =>
		new Map(
			(
				await provider.findMany(raw as RepositoryContext, { withDeleted: true })
			).map((row) => [row.id, row]),
		);
	return { app, rows, calls };
}

const read = async (
	provider: IRepositoryProvider,
	raw: RepositoryContext,
	id: string,
) => (await provider.findOne(raw, { where: { id } })) as RepositoryData;

describe("SEC-105: a rewrite keeps what was written after its page was read", () => {
	for (const entity of [Wallet, VersionedWallet]) {
		const versioned = entity === VersionedWallet;
		const bump: Record<string, number> = versioned ? { version: 1 } : {};
		const next = versioned ? { version: 2 } : {};
		test(`in memory${versioned ? ", of a versioned entity" : ""}`, async () => {
			const between = async (
				provider: IRepositoryProvider,
				raw: RepositoryContext,
			) => {
				await provider.increment?.(raw, a, { amount: 50, ...bump });
				await provider.update(raw, {
					...(await read(provider, raw, b)),
					owner: "bia",
					...next,
				});
				await provider.update(raw, {
					...(await read(provider, raw, c)),
					deletedAt,
					...next,
				});
				await provider.remove(raw, d);
				// Already in the current shape.
				const { amount, ...rest } = await read(provider, raw, e);
				await provider.update(raw, {
					...rest,
					balance: 7,
					label: "own",
					[SCHEMA_VERSION_KEY]: 2,
					...next,
				});
			};
			const { app, rows } = await setup(entity, between, undefined, bump);
			const report = await app.migrate({ mode: "apply" });
			const stored = await rows();
			expect(stored.get(a)).toMatchObject({
				balance: 150,
				label: "ana: 150",
			});
			expect(stored.get(b)).toMatchObject({
				balance: 100,
				owner: "bia",
				label: "bia: 100",
			});
			expect(stored.get(c)).toMatchObject({ balance: 100, deletedAt });
			expect(stored.has(d)).toBe(false);
			expect(stored.get(e)).toMatchObject({ balance: 7, label: "own" });
			expect(stored.get(f)).toMatchObject({ balance: 100 });
			for (const row of stored.values()) {
				expect(row[SCHEMA_VERSION_KEY]).toBe(2);
				expect(row).not.toHaveProperty("amount");
			}
			expect(report.entities.Wallet).toMatchObject({
				scanned: 5,
				upgraded: 4,
				upToDate: 1,
				invalid: [],
			});
		});
	}

	test("a row stored before its entity was versioned is compared itself", async () => {
		// Its first increment gives it version 1, the one it was read as.
		const { app, rows } = await setup(VersionedWallet, (provider, raw) =>
			provider.increment?.(raw, a, { amount: 50, version: 1 }),
		);
		await app.migrate({ mode: "apply" });
		expect((await rows()).get(a)).toMatchObject({ balance: 150, version: 1 });
	});

	test("with a provider whose transactions hold a row", async () => {
		const { app, rows, calls } = await setup(
			Wallet,
			async (provider, raw) => {
				await provider.increment?.(raw, a, { amount: 50 });
				await provider.remove(raw, b);
			},
			(provider) => ({
				...provider,
				capabilities: holding,
			}),
		);
		await app.migrate({ mode: "apply" });
		const stored = await rows();
		expect(stored.get(a)).toMatchObject({ balance: 150 });
		expect(stored.size).toBe(5);
		// The page, then for each row the read that holds it and its write.
		expect(calls.filter((call) => call === "findMany")).toHaveLength(1);
		calls.length = 0;
		await app.migrate({ mode: "apply" });
		expect(calls).toEqual(["findMany"]);
	});

	test("without either, a versioned row with no version stored is written while it has none", async () => {
		const { app, rows } = await setup(
			VersionedWallet,
			async (provider, raw) =>
				provider.update(raw, {
					...(await read(provider, raw, a)),
					amount: 150,
					version: 2,
				}),
			(provider) => ({
				...provider,
				capabilities: { transactions: true, versioning: true },
			}),
		);
		await app.migrate({ mode: "apply" });
		expect((await rows()).get(a)).toMatchObject({ balance: 150, version: 2 });
	});

	for (const compares of [true, false])
		test(`an upgrade step may edit what a row holds, ${compares ? "in memory" : "in a transaction that holds it"}`, async () => {
			class Page extends entityOf(
				blueprintOf((ctx) => ({ meta: ctx.json })),
				{
					name: "Page",
					schemaVersion: 2,
					upgrade: {
						2: (data) => {
							const { meta } = data as { meta: Record<string, unknown[]> };
							meta.tags?.push("new");
							meta.locale = [];
							return { ...data };
						},
					},
				},
			) {}
			const memory = inMemoryProvider();
			const provider: IRepositoryProvider = compares
				? memory
				: {
						...memory,
						capabilities: holding,
					};
			const raw = {
				entity: Page,
				name: "PageRepository",
				unique: ["id"],
				indexes: {},
				env: {},
			} as unknown as RepositoryContext;
			await memory.insert(raw, { id: a, createdAt, meta: { tags: ["old"] } });
			const app = applicationOf({
				name: "site",
				entities: { Page },
				repositories: {
					Pages: repositoryOf({ entity: Page, actions: ["findMany"] }),
				},
				provider,
			});
			await app.migrate({ mode: "apply" });
			expect(await memory.findMany(raw)).toMatchObject([
				{ meta: { tags: ["old", "new"], locale: [] } },
			]);
		});

	test("without either, a row removed meanwhile is left out and the rest is written", async () => {
		const { app, rows } = await setup(
			Wallet,
			(provider, raw) => provider.remove(raw, a),
			(provider) => ({ ...provider, capabilities: {} }),
		);
		const report = await app.migrate({ mode: "apply" });
		expect(report.entities.Wallet).toMatchObject({ scanned: 5, upgraded: 5 });
		expect((await rows()).size).toBe(5);
	});

	test("rows in the current shape take no other query", async () => {
		const { app, calls } = await setup(Wallet, () => {});
		await app.migrate({ mode: "apply" });
		calls.length = 0;
		await app.migrate({ mode: "apply" });
		expect(calls).toEqual(["findMany"]);
	});

	test("a row that never stops changing ends the run with an error that names it", async () => {
		let writes = 0;
		const { app } = await setup(
			Wallet,
			() => {},
			(provider) => ({
				...provider,
				async update(context, data, options) {
					writes += 1;
					await provider.increment?.(context, data.id as string, { amount: 1 });
					return provider.update(context, data, options);
				},
			}),
		);
		const failed = await app.migrate({ mode: "apply" }).catch((error) => error);
		expect(failed).toBeInstanceOf(InvalidSchemaMigration);
		expect(failed.message).toContain(`The row "${a}" changed`);
		expect(writes).toBe(100);
	});
});
