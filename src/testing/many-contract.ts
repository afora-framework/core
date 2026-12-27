import type {
	IRepositoryProvider,
	RepositoryData,
} from "../core/repository/types/repository.interface";
import type { PatchCases } from "./patch-contract";

type WriteMany = NonNullable<IRepositoryProvider["writeMany"]>;

/** The cases of `writeMany`, for a provider that advertises `many` (#664). */
export function manyCases(
	kit: Pick<
		PatchCases,
		"expect" | "makeProvider" | "contextOf" | "scopedContextsOf" | "row" | "has"
	> & { readonly it: PatchCases["it"] },
): void {
	const { expect, makeProvider, row, has } = kit;

	const writeOf = (provider: IRepositoryProvider): WriteMany => {
		if (!provider.writeMany) {
			throw new Error(
				"the provider advertises many but does not have writeMany",
			);
		}
		return provider.writeMany.bind(provider);
	};
	const it = (
		name: string,
		body: (provider: IRepositoryProvider, write: WriteMany) => Promise<void>,
	) =>
		kit.it(`${name} (#664)`, async () => {
			const provider = await makeProvider();
			if (provider.capabilities?.many !== true) return;
			await body(provider, writeOf(provider));
		});
	const context = kit.contextOf();
	const namesOf = async (provider: IRepositoryProvider) =>
		(await provider.findMany(context, { withDeleted: true, withExpired: true }))
			.map(({ name, visits }: RepositoryData) => `${name} ${visits}`)
			.sort();
	const where = { name: "a" };

	it("writeMany stores, clears, adds and removes in every row that matches", async (provider, write) => {
		for (const name of ["a", "a", "b"]) {
			await provider.insert(context, row({ name, age: 7, visits: 1 }));
		}
		expect(
			await write(
				context,
				{ where },
				{ limit: 2, deltas: { visits: 2 }, clear: ["age"] },
			),
		).toEqual({ count: 2 });
		expect(await namesOf(provider)).toEqual(["a 3", "a 3", "b 1"]);
		const [first] = await provider.findMany(context, { where });
		expect(first?.age).toBe(undefined);
		expect(
			await write(context, { where }, { limit: 5, set: { name: "c" } }),
		).toEqual({ count: 2 });
		expect(await write(context, { where }, { limit: 5, remove: true })).toEqual(
			{ count: 0 },
		);
		expect(
			await write(
				context,
				{ where: { name: "c" } },
				{ limit: 5, remove: true },
			),
		).toEqual({ count: 2 });
		expect(await namesOf(provider)).toEqual(["b 1"]);
	});

	it("writeMany past its limit writes none, and gives undefined", async (provider, write) => {
		for (let index = 0; index < 3; index++) {
			await provider.insert(context, row({ name: "a", visits: 1 }));
		}
		for (const change of [
			{ set: { name: "b" } },
			{ deltas: { visits: 1 } },
			{ remove: true },
		]) {
			expect(await write(context, { where }, { limit: 2, ...change })).toBe(
				undefined,
			);
		}
		expect(await namesOf(provider)).toEqual(["a 1", "a 1", "a 1"]);
	});

	it("writeMany that takes a number out of its bounds writes none, and says which", async (provider, write) => {
		for (const visits of [1, 5]) {
			await provider.insert(context, row({ name: "a", visits }));
		}
		const add = (visits: number, bounds: object = {}) =>
			write(
				context,
				{ where },
				{
					limit: 5,
					deltas: { visits },
					bounds: { visits: { minimum: 0, maximum: 9, ...bounds } },
				},
			);
		const none = { count: 0, outside: ["visits"] };
		expect(await add(-2)).toEqual(none);
		expect(await add(5)).toEqual(none);
		expect(await add(-1, { exclusiveMinimum: 0 })).toEqual(none);
		expect(await add(4, { exclusiveMaximum: 9 })).toEqual(none);
		expect(await namesOf(provider)).toEqual(["a 1", "a 5"]);
		expect(await add(-1)).toEqual({ count: 2 });
		expect(await namesOf(provider)).toEqual(["a 0", "a 4"]);
	});

	it("writeMany leaves out what a read does", async (provider, write) => {
		const now = "2026-01-01T00:00:00.000Z";
		await provider.insert(context, row({ name: "a", visits: 1 }));
		await provider.insert(
			context,
			row({ name: "a", visits: 2, deletedAt: "2025-01-01T00:00:00.000Z" }),
		);
		const expires = has(provider, "expiry");
		if (expires) {
			await provider.insert(
				context,
				row({ name: "a", visits: 3, expiresAt: "2025-01-01T00:00:00.000Z" }),
			);
		}
		const expiring = expires
			? { ...context, expiry: { key: "expiresAt" } }
			: context;
		expect(
			await write(
				expiring,
				{ where, ...(expires ? { now } : {}) },
				{ limit: 1, set: { name: "b" } },
			),
		).toEqual({ count: 1 });
		expect(await namesOf(provider)).toEqual([
			...["a 2", ...(expires ? ["a 3"] : [])],
			"b 1",
		]);
	});

	it("writeMany of many calls at once writes each row once", async (provider, write) => {
		for (let index = 0; index < 8; index++) {
			await provider.insert(context, row({ name: "a", visits: 1 }));
		}
		const given = await Promise.all(
			["b", "c", "d", "e"].map((name) =>
				write(context, { where }, { limit: 8, set: { name } }),
			),
		);
		expect(given.reduce((sum, one) => sum + (one?.count ?? 0), 0)).toBe(8);
	});

	it("writeMany never reaches the rows of another tenant", async (provider, write) => {
		if (!has(provider, "scopes")) return;
		const of = kit.scopedContextsOf();
		for (const tenantId of ["one", "two"]) {
			await provider.insert(of(tenantId), row({ tenantId, name: "a" }));
		}
		for (const change of [{ set: { name: "b" } }, { remove: true }]) {
			expect(
				await write(
					of("one"),
					{ where: { tenantId: "two" } },
					{ limit: 5, ...change },
				),
			).toEqual({ count: 0 });
		}
		expect(
			await write(of("one"), { where }, { limit: 1, remove: true }),
		).toEqual({ count: 1 });
		expect(await provider.count(of("two"), { where })).toBe(1);
	});

	it("writeMany in a transaction that fails is undone", async (provider) => {
		if (!has(provider, "transactions") || !provider.transaction) return;
		await provider.insert(context, row({ name: "a", visits: 1 }));
		await provider
			.transaction(async (tx) => {
				await writeOf(tx)(context, { where }, { limit: 1, remove: true });
				throw new Error("undo");
			})
			.catch(() => {});
		expect(await namesOf(provider)).toEqual(["a 1"]);
	});
}
