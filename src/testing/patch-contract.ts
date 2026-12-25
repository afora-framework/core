import { RepositoryUniqueViolation } from "../core/repository/exceptions";
import type {
	IRepositoryProvider,
	RepositoryContext,
	RepositoryData,
} from "../core/repository/types/repository.interface";
import type { ContractRunner } from "./provider-contract";

type Row = Record<string, unknown>;
type Patch = NonNullable<IRepositoryProvider["patch"]>;

/** What the cases of `patch` use of the provider contract. */
export interface PatchCases {
	readonly expect: ContractRunner["expect"];
	/** An `it` that runs when the provider advertises `patch`. */
	readonly it: (name: string, body: () => Promise<void>) => void;
	readonly makeProvider: () =>
		| IRepositoryProvider
		| Promise<IRepositoryProvider>;
	readonly contextOf: () => RepositoryContext;
	/** The contexts of a scoped entity, by tenant; without one, of every tenant. */
	readonly scopedContextsOf: () => (tenant?: string) => RepositoryContext;
	readonly row: (overrides?: Row) => Row;
	readonly failure: (promise: Promise<unknown>) => Promise<unknown>;
	/** Whether the provider honors a capability, as the options or it say. */
	readonly has: (
		provider: IRepositoryProvider,
		capability: "expiry" | "scopes" | "transactions" | "versioning",
	) => boolean;
	/** Whether `patch` may change a unique key. */
	readonly uniqueKeys: boolean;
}

/** The cases of an atomic, conditional `patch` (#608). */
export function patchCases(kit: PatchCases): void {
	const { expect, it, makeProvider, row, failure, has } = kit;

	const fixture = async (given: Row = {}) => {
		const provider = await makeProvider();
		const context = kit.contextOf();
		const data = row(given);
		await provider.insert(context, data);
		return {
			provider,
			context,
			data,
			id: data.id as string,
			patch: patchOf(provider),
			stored: () =>
				provider.findOne(context, {
					where: { id: data.id },
					withDeleted: true,
				}),
		};
	};
	const patchOf = (provider: IRepositoryProvider): Patch => {
		if (!provider.patch) {
			throw new Error("the provider advertises patch but does not have it");
		}
		return provider.patch.bind(provider);
	};

	it("patch stores the keys given, clears others and gives the row", async () => {
		const { patch, context, data, id, stored } = await fixture({
			name: "Ana",
			age: 30,
			visits: 2,
		});
		const { age: _age, ...rest } = data;
		const expected = { ...rest, name: "Bia" };
		expect(
			await patch(context, id, { name: "Bia" }, { clear: ["age"] }),
		).toEqual(expected);
		expect(await stored()).toEqual(expected);
		// Clearing what has no value, and storing what had none.
		expect(await patch(context, id, { age: 5 }, { clear: ["n"] })).toEqual({
			...expected,
			age: 5,
		});
	});

	it("patch of an unknown id gives undefined and stores nothing", async () => {
		const { provider, patch, context } = await fixture();
		expect(await patch(context, "missing", { name: "Bia" })).toBe(undefined);
		expect(await provider.count(context)).toBe(1);
	});

	it("patch writes only a row that matches where and absent", async () => {
		const { patch, context, data, id, stored } = await fixture({
			name: "queued",
			visits: 2,
		});
		const refused = [
			{ where: { name: "running" } },
			{ where: { name: { in: ["running", "done"] } } },
			{ where: { name: { in: [] } } },
			{ where: { name: "queued", visits: 3 } },
			{ where: { age: 30 } },
			{ absent: ["visits"] },
			{ where: { name: "queued" }, absent: ["age", "visits"] },
		];
		for (const options of refused) {
			expect(await patch(context, id, { name: "taken" }, options)).toBe(
				undefined,
			);
		}
		expect(await stored()).toEqual(data);
		const taken = await patch(
			context,
			id,
			{ name: "running" },
			{
				where: { name: { in: ["failed", "queued"] }, visits: 2 },
				absent: ["age"],
			},
		);
		expect(taken).toEqual({ ...data, name: "running" });
	});

	it("concurrent patches of different keys keep both", async () => {
		const { patch, context, data, id, stored } = await fixture({ name: "Ana" });
		await Promise.all([
			patch(context, id, { name: "Bia" }),
			patch(context, id, { age: 31 }),
			patch(context, id, { visits: 7 }),
		]);
		expect(await stored()).toEqual({
			...data,
			name: "Bia",
			age: 31,
			visits: 7,
		});
	});

	it("of N concurrent patches from one value to another, one gives the row", async () => {
		const { patch, context, id, stored } = await fixture({ name: "queued" });
		const given = await Promise.all(
			Array.from({ length: 10 }, (_, age) =>
				patch(
					context,
					id,
					{ name: "running", age },
					{ where: { name: "queued" } },
				),
			),
		);
		const won = given.filter((data) => data !== undefined);
		expect(won.length).toBe(1);
		expect(await stored()).toEqual(won[0] as RepositoryData);
	});

	it("patch adds 1 to the version, a row with none counting as 1", async () => {
		const { provider, patch, context, id } = await fixture({ version: 3 });
		if (!has(provider, "versioning")) return;
		const versioned = { versioned: true };
		const given = await patch(context, id, { name: "Bia" }, versioned);
		expect(given?.version).toBe(4);
		const old = row();
		await provider.insert(context, old);
		const next = await patch(
			context,
			old.id as string,
			{ name: "Bia" },
			versioned,
		);
		expect(next?.version).toBe(2);
	});

	it("a soft-deleted row is not patched", async () => {
		const { patch, context, data, id, stored } = await fixture({
			deletedAt: "2024-01-01T00:00:00.000Z",
		});
		expect(await patch(context, id, { name: "Bia" })).toBe(undefined);
		expect(await stored()).toEqual(data);
	});

	it("an expired row is not patched", async () => {
		const provider = await makeProvider();
		if (!has(provider, "expiry")) return;
		const now = "2026-06-01T12:00:00.000Z";
		const context = {
			...kit.contextOf(),
			expiry: { key: "expiresAt" },
		} as RepositoryContext;
		const patch = patchOf(provider);
		const gone = row({ expiresAt: now });
		const live = row({ expiresAt: "2026-06-01T13:00:00.000Z" });
		const forever = row();
		for (const data of [gone, live, forever]) {
			await provider.insert(context, data);
		}
		const patched = (data: Row) =>
			patch(context, data.id as string, { name: "Bia" }, { now });
		expect(await patched(gone)).toBe(undefined);
		expect((await patched(live))?.name).toBe("Bia");
		expect((await patched(forever))?.name).toBe("Bia");
	});

	if (kit.uniqueKeys) {
		it("patch to a unique value of another row throws and stores nothing", async () => {
			const { provider, patch, context, data, id, stored } = await fixture();
			const other = row();
			await provider.insert(context, other);
			const error = await failure(patch(context, id, { email: other.email }));
			expect(error instanceof RepositoryUniqueViolation).toBe(true);
			expect(await stored()).toEqual(data);
		});
	}

	it("a row of another tenant is never patched", async () => {
		const provider = await makeProvider();
		if (!has(provider, "scopes")) return;
		const of = kit.scopedContextsOf();
		const patch = patchOf(provider);
		const own = row({ tenantId: "one" });
		const other = row({ tenantId: "two" });
		await provider.insert(of("one"), own);
		await provider.insert(of("two"), other);
		const id = other.id as string;
		const set = { name: "taken" };
		expect(await patch(of("one"), id, set)).toBe(undefined);
		expect(
			await patch(of("one"), id, set, { where: { tenantId: "two" } }),
		).toBe(undefined);
		expect(await provider.findOne(of("two"), { where: { id } })).toEqual(other);
		expect((await patch(of("one"), own.id as string, set))?.name).toBe("taken");
		// Without a value, as app.migrate has it, it reaches every tenant.
		expect((await patch(of(), id, set))?.name).toBe("taken");
	});

	it("a patch in a transaction that fails is undone", async () => {
		const { provider, context, data, id, stored } = await fixture();
		if (!has(provider, "transactions") || !provider.transaction) return;
		const undo = new Error("undo");
		let patched: RepositoryData | undefined;
		let seen: RepositoryData | undefined;
		const error = await failure(
			provider.transaction(async (tx) => {
				patched = await patchOf(tx)(context, id, { name: "Bia" });
				seen = await tx.findOne(context, { where: { id } });
				throw undo;
			}),
		);
		expect(error).toBe(undo);
		expect(patched).toEqual({ ...data, name: "Bia" });
		expect(seen).toEqual({ ...data, name: "Bia" });
		expect(await stored()).toEqual(data);
	});

	it("a patch in a transaction that commits is stored, one that matches nothing included", async () => {
		const { provider, context, data, id, stored } = await fixture({
			name: "queued",
		});
		if (!has(provider, "transactions") || !provider.transaction) return;
		const where = { name: "queued" };
		const given = await provider.transaction(async (tx) => [
			await patchOf(tx)(context, id, { name: "running" }, { where }),
			await patchOf(tx)(context, id, { name: "taken" }, { where }),
		]);
		const expected = { ...data, name: "running" };
		expect(given).toEqual([expected, undefined]);
		expect(await stored()).toEqual(expected);
	});
}
