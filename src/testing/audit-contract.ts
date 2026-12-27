import { Type } from "typebox";
import { applicationOf } from "../core/application/application";
import type { AuditChange } from "../core/audit/types/audit.interface";
import { commandOf } from "../core/command/command";
import { aesGcmCipher } from "../core/encryption/cipher";
import { propertyOf } from "../core/property/property";
import { recordOf } from "../core/record/record";
import { overlaid } from "../core/repository/overlay";
import { repositoryOf } from "../core/repository/repository";
import type { IRepositoryProvider } from "../core/repository/types/repository.interface";
import { useCaseOf } from "../core/use-case/use-case";
import { AuditEntry, auditEntriesOf } from "../std/audit";
import { blueprintOf } from "../std/blueprint";
import { entityOf } from "../std/entity";
import type { ContractRunner } from "./provider-contract";

/** What {@link auditContract} takes besides the provider. */
export interface AuditContractOptions {
	/**
	 * `false` skips the cases of a write undone with its entry and of writes
	 * over many rows, for a provider without transactions. `true` by default.
	 */
	readonly transactions?: boolean;
}

class Token extends propertyOf({
	name: "token",
	schema: Type.String({ minLength: 1 }),
	default: "token",
	sensitive: true,
}) {}

class Card extends recordOf(
	blueprintOf((ctx) => ({ brand: ctx.string, number: ctx.string })),
	{ name: "AuditContractCard", sensitive: ["number"] },
) {}

/** The parent of the contract: its delete reaches the documents it holds. */
class AuditContractFolder extends entityOf(
	blueprintOf((ctx) => ({ label: ctx.string })),
	{ name: "AuditContractFolder", change: ["label"] },
) {}

/** What the cases of the contract write: a sensitive value at every depth, and an encrypted one. */
class AuditContractDoc extends entityOf(
	blueprintOf((ctx) => ({
		title: ctx.string,
		reads: ctx.integer,
		folderId: ctx.optionalOf(ctx.id),
		pin: ctx.string,
		vault: ctx.optionalOf(ctx.string),
		profile: ctx.optionalOf(
			blueprintOf((inner) => ({ city: inner.string, token: Token })),
		),
		devices: ctx.listOf(
			blueprintOf((inner) => ({ label: inner.string, token: Token })),
		),
		contact: ctx.variantOf("kind", {
			mail: blueprintOf((inner) => ({ address: inner.string, token: Token })),
			phone: blueprintOf((inner) => ({ line: inner.string })),
		}),
		card: Card,
		tokens: ctx.listOf(Token),
		extra: ctx.optionalOf(ctx.json),
	})),
	{
		name: "AuditContractDoc",
		sensitive: ["pin"],
		encrypted: ["vault"],
		change: [
			"title",
			"reads",
			"pin",
			"vault",
			"profile",
			"devices",
			"contact",
			"card",
			"tokens",
			"extra",
		],
	},
) {}

/** The entities the provider of {@link auditContract} stores. */
export const auditContractEntities = Object.freeze({
	AuditEntry,
	AuditContractDoc,
	AuditContractFolder,
});

const cipher = aesGcmCipher({
	keys: { a: btoa(String.fromCharCode(...new Uint8Array(32).fill(7))) },
	current: "a",
});

/** Every secret value holds it, so that one search finds any that got out. */
const SECRET = "s3cr3t";

const draft = (title: string, folderId?: string) => ({
	title,
	reads: 1,
	pin: `${SECRET}-pin`,
	vault: `${SECRET}-vault`,
	profile: { city: "Recife", token: `${SECRET}-profile` },
	devices: [{ label: "phone", token: `${SECRET}-device` }],
	contact: {
		kind: "mail" as const,
		address: "a@example.com",
		token: `${SECRET}-contact`,
	},
	card: { brand: "x", number: `${SECRET}-card` },
	tokens: [`${SECRET}-one`],
	...(folderId === undefined ? {} : { folderId }),
});

function build(provider: IRepositoryProvider, transaction: boolean) {
	const AuditEntries = auditEntriesOf();
	const Folders = repositoryOf({
		entity: AuditContractFolder,
		actions: ["create", "delete", "findById"],
		audit: true,
	});
	const Docs = repositoryOf({
		entity: AuditContractDoc,
		actions: [
			"create",
			"update",
			"delete",
			"patch",
			"increment",
			"patchMany",
			"incrementMany",
			"deleteMany",
			"findById",
			"findMany",
			"count",
		],
		parents: { folderId: { repository: Folders, onDelete: "cascade" } },
		audit: true,
	});
	const SoftDocs = repositoryOf({
		entity: AuditContractDoc,
		actions: ["delete", "restore", "deleteMany", "findById"],
		deletion: "soft",
		audit: true,
	});
	class Rename extends useCaseOf({
		name: "Rename",
		blueprint: blueprintOf((ctx) => ({
			id: ctx.string,
			title: ctx.string,
			fails: ctx.boolean,
		})),
		response: blueprintOf(() => ({})),
		dependencies: { Docs },
	}) {
		override async execute() {
			const { id, title, fails } = this.input;
			const doc = await this.dependencies.Docs.findById(id);
			if (doc === undefined) throw new Error("no such document");
			doc.change.title(title);
			await this.dependencies.Docs.update(doc);
			if (fails) throw new Error("undone");
			return {};
		}
	}
	/** Two writes of one document at once, in the transaction of the call. */
	class Both extends useCaseOf({
		name: "Both",
		blueprint: blueprintOf((ctx) => ({
			id: ctx.string,
			first: ctx.string,
			second: ctx.string,
			many: ctx.boolean,
		})),
		response: blueprintOf(() => ({})),
		dependencies: { Docs },
	}) {
		override async execute() {
			const { id, first, second, many } = this.input;
			const { Docs: docs } = this.dependencies;
			await Promise.all([
				docs.patch(id, { title: first }),
				many
					? docs.patchMany({ where: { id }, set: { title: second }, limit: 1 })
					: docs.patch(id, { title: second }),
			]);
			return {};
		}
	}
	/** A write whose failure the use case keeps to itself. */
	class Swallow extends useCaseOf({
		name: "Swallow",
		blueprint: blueprintOf((ctx) => ({ id: ctx.string, title: ctx.string })),
		response: blueprintOf(() => ({})),
		dependencies: { Docs },
	}) {
		override async execute() {
			const { id, title } = this.input;
			await this.dependencies.Docs.patch(id, { title }).catch(() => undefined);
			return {};
		}
	}
	return applicationOf({
		name: "audit-contract",
		provider,
		runtime: { cipher },
		records: { AuditContractCard: Card },
		entities: { ...auditContractEntities },
		repositories: { AuditEntries, Folders, Docs, SoftDocs },
		useCases: { Rename, Both, Swallow },
		commands: {
			Library: commandOf({
				name: "Library",
				useCases: { rename: Rename, both: Both, swallow: Swallow },
				transaction,
			}),
		},
		audit: { repository: AuditEntries },
	});
}

type App = ReturnType<typeof build>;

/** `provider`, which stores no entry while `isFailing` says so. */
const withoutLog = (
	provider: IRepositoryProvider,
	isFailing: () => boolean,
): IRepositoryProvider =>
	overlaid(provider, {
		insert: async (...args: Parameters<IRepositoryProvider["insert"]>) => {
			if (isFailing() && args[0].entity === AuditEntry) {
				throw new Error("the log is away");
			}
			return provider.insert(...args);
		},
		transaction: (
			run: (child: IRepositoryProvider) => Promise<unknown>,
			...rest: unknown[]
		) =>
			(provider.transaction as (...args: unknown[]) => Promise<unknown>).call(
				provider,
				(child: IRepositoryProvider) => run(withoutLog(child, isFailing)),
				...rest,
			),
	});

/** A value of so many levels, one object in another. */
const nested = (levels: number): object =>
	levels === 1 ? {} : { in: nested(levels - 1) };
/** With it before and after, an entry would not fit in a row of every store. */
const LARGE = 250_000;

/** One way to write a document, and the entries it leaves. */
interface Door {
	readonly name: string;
	/** Stores many rows in one transaction. */
	readonly isMany?: boolean;
	readonly run: (app: App, ids: readonly [string, string]) => Promise<unknown>;
	readonly entries: readonly {
		readonly action: string;
		readonly previous?: "none" | "held";
		readonly changes: readonly AuditChange[];
	}[];
	/** Those it leaves where no transaction holds the row it read, when they differ. */
	readonly unheld?: Door["entries"];
}

const update =
	(key: string, value: unknown) =>
	async (app: App, [id]: readonly [string, string]): Promise<unknown> => {
		const doc = (await app.repositories.Docs.findById(
			id,
		)) as unknown as AuditContractDoc;
		(doc.change as unknown as Record<string, (value: unknown) => unknown>)[
			key
		]?.(value);
		return app.repositories.Docs.update(doc as never);
	};

const shown = [
	{ key: "title", value: "one" },
	{ key: "reads", value: 1 },
	{ key: "pin" },
	{ key: "vault" },
	{ key: "profile", value: { city: "Recife" }, hidden: ["profile.token"] },
	{ key: "devices", value: [{ label: "phone" }], hidden: ["devices.token"] },
	{
		key: "contact",
		value: { kind: "mail", address: "a@example.com" },
		hidden: ["contact.token"],
	},
	{ key: "card", value: { brand: "x" }, hidden: ["card.number"] },
	{ key: "tokens" },
] as const;
/** Every key of a document, as it is told when it is created or deleted. */
const whole = (side: "before" | "after", title = "one"): AuditChange[] =>
	shown.map((change) =>
		"value" in change
			? {
					key: change.key,
					[side]: change.key === "title" ? title : change.value,
					...("hidden" in change ? { hidden: change.hidden } : {}),
				}
			: { key: change.key, hidden: [change.key] },
	);

const DOORS: readonly Door[] = [
	{
		name: "create",
		run: (app) => app.repositories.Docs.create(draft("one") as never),
		entries: [{ action: "create", previous: "held", changes: whole("after") }],
	},
	{
		name: "update",
		run: update("title", "new"),
		entries: [
			{
				action: "update",
				changes: [{ key: "title", before: "one", after: "new" }],
			},
		],
	},
	{
		name: "update of a sensitive key",
		run: update("pin", `${SECRET}-other`),
		entries: [{ action: "update", changes: [{ key: "pin", hidden: ["pin"] }] }],
	},
	{
		name: "update of an encrypted key",
		run: update("vault", `${SECRET}-other`),
		entries: [
			{ action: "update", changes: [{ key: "vault", hidden: ["vault"] }] },
		],
	},
	{
		name: "update of a sensitive key of a blueprint",
		run: update("profile", { city: "Recife", token: `${SECRET}-other` }),
		entries: [
			{
				action: "update",
				changes: [{ key: "profile", hidden: ["profile.token"] }],
			},
		],
	},
	{
		name: "update of a sensitive key in a list",
		run: update("devices", [{ label: "tablet", token: `${SECRET}-other` }]),
		entries: [
			{
				action: "update",
				changes: [
					{
						key: "devices",
						before: [{ label: "phone" }],
						after: [{ label: "tablet" }],
						hidden: ["devices.token"],
					},
				],
			},
		],
	},
	{
		name: "update to another variant",
		run: update("contact", { kind: "phone", line: "1" }),
		entries: [
			{
				action: "update",
				changes: [
					{
						key: "contact",
						before: { kind: "mail", address: "a@example.com" },
						after: { kind: "phone", line: "1" },
						hidden: ["contact.token"],
					},
				],
			},
		],
	},
	{
		name: "update of a sensitive key of a record",
		run: update("card", { brand: "x", number: `${SECRET}-other` }),
		entries: [
			{
				action: "update",
				changes: [{ key: "card", hidden: ["card.number"] }],
			},
		],
	},
	{
		name: "update of a list of sensitive values, without how many",
		run: update("tokens", [`${SECRET}-one`, `${SECRET}-two`]),
		entries: [
			{ action: "update", changes: [{ key: "tokens", hidden: ["tokens"] }] },
		],
	},
	{
		name: "update that changes nothing",
		run: update("title", "one"),
		entries: [],
		unheld: [{ action: "update", previous: "none", changes: whole("after") }],
	},
	{
		name: "patch that changes nothing",
		run: (app, [id]) =>
			app.repositories.Docs.patch(id as never, { title: "one" } as never),
		entries: [],
		unheld: [
			{
				action: "update",
				previous: "none",
				changes: [{ key: "title", after: "one" }],
			},
		],
	},
	{
		name: "patch of a large value, told without it,",
		run: async (app, [id]) => {
			for (const letter of ["a", "b"]) {
				await app.repositories.Docs.patch(
					id as never,
					{ title: letter.repeat(LARGE), reads: 1 } as never,
				);
			}
		},
		entries: ["one", "a"].map(() => ({
			action: "update",
			changes: [{ key: "title", tooLarge: true }],
		})),
	},
	{
		name: "patch of a deep value, told without it,",
		run: (app, [id]) =>
			app.repositories.Docs.patch(id as never, { extra: nested(28) } as never),
		entries: [
			{ action: "update", changes: [{ key: "extra", tooLarge: true }] },
		],
	},
	{
		name: "patch of a value as deep as an entry holds",
		run: (app, [id]) =>
			app.repositories.Docs.patch(id as never, { extra: nested(24) } as never),
		entries: [
			{
				action: "update",
				changes: [{ key: "extra", after: nested(24) as never }],
			},
		],
	},
	{
		name: "patch",
		run: (app, [id]) =>
			app.repositories.Docs.patch(id as never, { title: "new" } as never),
		entries: [
			{
				action: "update",
				changes: [{ key: "title", before: "one", after: "new" }],
			},
		],
	},
	{
		name: "increment",
		run: (app, [id]) =>
			app.repositories.Docs.increment(id as never, { reads: 2 } as never),
		entries: [
			{
				action: "update",
				previous: "none",
				changes: [{ key: "reads", after: 3, by: 2 }],
			},
		],
	},
	{
		name: "increment that creates the row",
		run: (app) =>
			app.repositories.Docs.increment(
				"01890000-0000-7000-8000-000000000001" as never,
				{ reads: 1 } as never,
				{ create: { ...draft("one"), reads: 0 } } as never,
			),
		entries: [{ action: "create", previous: "held", changes: whole("after") }],
	},
	{
		name: "delete",
		run: async (app, [id]) =>
			app.repositories.Docs.delete(
				(await app.repositories.Docs.findById(id as never)) as never,
			),
		entries: [{ action: "delete", changes: whole("before") }],
	},
	{
		name: "delete that keeps the row",
		run: async (app, [id]) =>
			app.repositories.SoftDocs.delete(
				(await app.repositories.SoftDocs.findById(id as never)) as never,
			),
		entries: [{ action: "delete", changes: [] }],
	},
	{
		name: "restore",
		run: async (app, [id]) => {
			const doc = await app.repositories.SoftDocs.findById(id as never);
			await app.repositories.SoftDocs.delete(doc as never);
			await app.repositories.SoftDocs.restore(doc as never);
		},
		entries: [
			{ action: "delete", changes: [] },
			{ action: "restore", changes: [] },
		],
	},
	{
		name: "patchMany",
		isMany: true,
		run: (app) =>
			app.repositories.Docs.patchMany({
				where: { reads: 1 },
				set: { title: "new" },
				limit: 5,
			} as never),
		entries: ["one", "two"].map((before) => ({
			action: "update",
			changes: [{ key: "title", before, after: "new" }],
		})),
	},
	{
		name: "incrementMany",
		isMany: true,
		run: (app) =>
			app.repositories.Docs.incrementMany({
				where: { title: "two" },
				by: { reads: 4 },
				limit: 5,
			} as never),
		entries: [
			{ action: "update", changes: [{ key: "reads", before: 1, by: 4 }] },
		],
	},
	{
		name: "deleteMany",
		isMany: true,
		run: (app) =>
			app.repositories.Docs.deleteMany({
				where: { reads: 1 },
				limit: 5,
			} as never),
		entries: ["one", "two"].map((title) => ({
			action: "delete",
			changes: whole("before", title),
		})),
	},
];

/**
 * Registers the behavior of the audit log over a provider: that each way to
 * write an entity of a repository with `audit: true` leaves one entry per
 * row, with no sensitive value at any depth, and that a write undone leaves
 * none. Pass the `describe`, `it` and `expect` of your runner and a factory
 * of fresh, empty providers (called once per case), which store
 * `auditContractEntities`.
 */
export function auditContract(
	{ describe, it, expect }: ContractRunner,
	makeProvider: () => IRepositoryProvider | Promise<IRepositoryProvider>,
	{ transactions = true }: AuditContractOptions = {},
): void {
	// A row is held, as it is read, where a transaction locks it.
	const previous = transactions ? "held" : "read";
	/** Two documents, and the entries stored from now on. */
	const start = async (
		transaction = false,
		wrap = (provider: IRepositoryProvider) => provider,
	) => {
		const provider = wrap(await makeProvider());
		const app = build(provider, transaction);
		const ids: string[] = [];
		for (const title of ["one", "two"]) {
			const doc = await app.repositories.Docs.create(draft(title) as never);
			ids.push((doc as unknown as { readonly id: string }).id);
		}
		const all = async () =>
			(
				await app.repositories.AuditEntries.findMany({
					orderBy: [{ key: "createdAt", direction: "asc" }],
				} as never)
			).map(
				(entry) =>
					(entry as unknown as AuditEntry).toJSON() as unknown as Readonly<
						Record<string, unknown>
					>,
			);
		const known = new Set((await all()).map(({ id }) => id));
		const added = async () => (await all()).filter(({ id }) => !known.has(id));
		return { app, added, all, ids: ids as [string, string] };
	};
	const doors = DOORS.filter(({ isMany }) => transactions || !isMany);

	describe("audit log", () => {
		for (const door of doors) {
			it(`${door.name} leaves its entries, without a sensitive value (#367)`, async () => {
				const { app, added, all, ids } = await start();
				await door.run(app, ids);
				const entries = await added();
				const sorted = (list: readonly unknown[]) =>
					list.map((item) => JSON.stringify(item)).sort();
				expect(
					sorted(
						entries.map(({ action, changes, previous: known }) => ({
							action,
							previous: known,
							changes: (changes as AuditChange[]).map(
								({ key, before, after, by, hidden, tooLarge }) => ({
									key,
									before,
									after,
									by,
									hidden,
									tooLarge,
								}),
							),
						})),
					),
				).toEqual(
					sorted(
						(transactions ? door.entries : (door.unheld ?? door.entries)).map(
							({ action, changes, previous: known }) => ({
								action,
								previous: known ?? previous,
								changes: changes.map(
									({ key, before, after, by, hidden, tooLarge }) => ({
										key,
										before,
										after,
										by,
										hidden,
										tooLarge,
									}),
								),
							}),
						),
					),
				);
				for (const entry of entries) {
					expect(entry.entity).toBe("AuditContractDoc");
					expect(entry.actor).toBe("system");
				}
				expect(JSON.stringify(await all()).includes(SECRET)).toBe(false);
			});
		}

		it("a delete of a parent leaves one entry for each row it reaches (#367)", async () => {
			const { app, added } = await start();
			const folder = (await app.repositories.Folders.create({
				label: "a",
			} as never)) as unknown as { readonly id: string };
			await app.repositories.Docs.create(draft("in", folder.id) as never);
			await app.repositories.Folders.delete(folder as never);
			const deleted = (await added()).filter(
				({ action }) => action === "delete",
			);
			expect(deleted.map(({ entity }) => entity).sort()).toEqual([
				"AuditContractDoc",
				"AuditContractFolder",
			]);
		});

		it("the entry of an operation names it and its use case (#367)", async () => {
			const { app, added, ids } = await start(transactions);
			await app.commands.Library.run("rename", {
				id: ids[0],
				title: "new",
				fails: false,
			});
			expect(
				(await added()).map(({ operation, useCase, actor, entityId }) => ({
					operation,
					useCase,
					actor,
					entityId,
				})),
			).toEqual([
				{
					operation: "Library.rename",
					useCase: "Rename",
					actor: "system",
					entityId: ids[0],
				},
			]);
		});

		if (!transactions) return;

		it("a transaction that rolls back leaves no entry (#367)", async () => {
			const { app, added, ids } = await start(true);
			let failed = false;
			try {
				await app.commands.Library.run("rename", {
					id: ids[0],
					title: "new",
					fails: true,
				});
			} catch {
				failed = true;
			}
			expect(failed).toBe(true);
			expect(await added()).toEqual([]);
			const doc = (await app.repositories.Docs.findById(
				ids[0] as never,
			)) as unknown as { readonly title: string };
			expect(doc.title).toBe("one");
		});

		for (const [name, first, second, many] of [
			["two writes", "two", "three", false],
			["a write and its opposite", "two", "one", false],
			["a write, and one over many rows", "two", "three", true],
		] as const) {
			it(`${name} of one row at once, in one transaction, are told one after the other (#367)`, async () => {
				const { app, added, ids } = await start(true);
				const [id] = ids;
				await app.commands.Library.run("both", { id, first, second, many });
				const doc = (await app.repositories.Docs.findById(
					id as never,
				)) as unknown as { readonly title: string };
				const steps = (await added()).map(({ changes, previous: known }) => {
					const [change] = changes as AuditChange[];
					expect(known).toBe("held");
					return `${change?.before} > ${change?.after}`;
				});
				const last = doc.title === second ? [first, second] : [second, first];
				expect(steps.sort()).toEqual(
					[`one > ${last[0]}`, `${last[0]} > ${last[1]}`].sort(),
				);
			});
		}

		it("a change whose entry was not stored is undone, whoever catches the error (#367)", async () => {
			let isFailing = false;
			const { app, added, ids } = await start(true, (provider) =>
				withoutLog(provider, () => isFailing),
			);
			const [id] = ids;
			isFailing = true;
			let failed = false;
			try {
				await app.commands.Library.run("swallow", { id, title: "new" });
			} catch {
				failed = true;
			}
			isFailing = false;
			expect(failed).toBe(true);
			expect(await added()).toEqual([]);
			const doc = (await app.repositories.Docs.findById(
				id as never,
			)) as unknown as { readonly title: string };
			expect(doc.title).toBe("one");
			await app.commands.Library.run("swallow", { id, title: "new" });
			expect((await added()).length).toBe(1);
		});

		it("a write refused leaves no entry (#367)", async () => {
			const { app, added } = await start();
			let failed = "";
			try {
				await app.repositories.Docs.patchMany({
					where: { reads: 1 },
					set: { title: "new" },
					limit: 1,
				} as never);
			} catch (error) {
				failed = (error as Error).name;
			}
			expect(failed).toBe("RepositoryLimitExceeded");
			expect(await added()).toEqual([]);
		});
	});
}
