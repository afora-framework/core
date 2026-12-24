import { commandOf } from "../../core/command/command";
import { repositoryOf } from "../../core/repository/repository";
import type { IRepositoryProvider } from "../../core/repository/types/repository.interface";
import { useCaseOf } from "../../core/use-case/use-case";
import { blueprintOf } from "../../std/blueprint";
import { Account, Note, Page, Ticket } from "./entities";
import {
	interrupted,
	meeting,
	refusedOnlyBy,
	same,
	succeeded,
	together,
} from "./support";
import type { Guarantee } from "./types";

const UNIQUE = "RepositoryUniqueViolation";
const CONFLICT = "RepositoryConcurrencyConflict";
const ROUNDS = 8;

const accountsOf = (provider: IRepositoryProvider) =>
	repositoryOf({
		entity: Account,
		provider,
		actions: [
			"create",
			"findById",
			"findMany",
			"count",
			"update",
			"increment",
			"patch",
		],
	});
const ticketsOf = (provider: IRepositoryProvider) =>
	repositoryOf({
		entity: Ticket,
		provider,
		actions: ["create", "findMany", "count"],
	});

const account = (name: string, balance = 0) => ({
	email: `${name}@example.com`,
	handle: name,
	balance,
	pin: "4321",
});

const Nothing = blueprintOf(() => ({}));

/** One call that runs `work` over `provider`, in a transaction when `transaction`. */
async function call<Result>(
	provider: IRepositoryProvider,
	transaction: boolean,
	work: (provider: IRepositoryProvider) => Promise<Result>,
): Promise<Result> {
	if (!transaction) return work(provider);
	if (!provider.transaction)
		throw new Error("The provider has no transaction.");
	return provider.transaction(work);
}

/** A command that moves 1 from an account to another, and fails after both writes when asked. */
function bankOf(provider: IRepositoryProvider, transaction: boolean) {
	const Accounts = accountsOf(provider);
	class Move extends useCaseOf({
		name: "GuaranteeMove",
		blueprint: blueprintOf((ctx) => ({
			from: ctx.string,
			to: ctx.string,
			fails: ctx.boolean,
		})),
		response: Nothing,
		dependencies: { accounts: Accounts },
	}) {
		override async execute({ accounts } = this.dependencies) {
			const { from, to, fails } = this.input;
			await accounts.increment(from, { balance: -1 });
			if (fails) throw new Error("refused halfway");
			await accounts.increment(to, { balance: 1 });
			return {};
		}
	}
	return commandOf({
		name: "GuaranteeBank",
		useCases: { move: Move },
		transaction,
	});
}

export const storageGuarantees: readonly Guarantee[] = [
	{
		id: "unique-keys",
		states: "Two entities never hold the same value of a unique key.",
		docs: "repositories.md",
		checks: [
			{
				id: "race",
				kind: "concurrency",
				holds: "Of many creates of one email at once, one is stored.",
				careless: "looks for the value, then creates",
				async run({ provider, callers, careless }) {
					const Accounts = accountsOf(provider);
					const meet = meeting(callers);
					const results = await together(callers, async (n) => {
						if (!careless) {
							return Accounts.create({ ...account("ana"), handle: `ana-${n}` });
						}
						const where = { handle: "ana" };
						const taken = await Accounts.count({ where });
						await meet();
						if (taken > 0) return undefined;
						return Accounts.create({ ...account(`ana-${n}`), handle: "ana" });
					});
					refusedOnlyBy(results, UNIQUE);
					const where = careless
						? { handle: "ana" }
						: { email: "ana@example.com" };
					same("rows with the value", await Accounts.count({ where }), 1);
				},
			},
			{
				id: "lost-answer",
				kind: "failure",
				holds: "A create whose answer was lost, sent again, leaves one entity.",
				careless: "sends it again with nothing unique in it",
				async run({ provider, careless }) {
					const create = (over: IRepositoryProvider, n: number) =>
						accountsOf(over).create({
							...account(careless ? `ana-${n}` : "ana"),
							handle: "ana",
						});
					await interrupted(
						provider,
						{ at: "after-commit", as: "error" },
						(faulty) => create(faulty, 1),
					);
					refusedOnlyBy(await together(1, () => create(provider, 2)), UNIQUE);
					const where = { handle: "ana" };
					same("accounts", await accountsOf(provider).count({ where }), 1);
				},
			},
		],
	},
	{
		id: "atomic-counters",
		states: "`increment` loses none of the calls made at once.",
		docs: "use-cases.md#counters",
		needs: ["atomic"],
		checks: [
			{
				id: "race",
				kind: "concurrency",
				holds: "The stored number is the sum of every call.",
				careless: "reads the number, adds to it and writes it back",
				async run({ provider, callers, careless }) {
					const Accounts = accountsOf(provider);
					const { id } = await Accounts.create(account("ana"));
					const meet = meeting(callers);
					succeeded(
						await together(callers, async () => {
							if (!careless) return Accounts.increment(id, { balance: 1 });
							const read = await Accounts.findById(id);
							await meet();
							if (!read) throw new Error("The account is gone.");
							read.change.balance(read.balance + 1);
							return Accounts.update(read);
						}),
					);
					same("balance", (await Accounts.findById(id))?.balance, callers);
				},
			},
			{
				id: "first-use",
				kind: "concurrency",
				holds: "Counters that many calls create at once count each of them.",
				careless: "looks for the counter, then creates it or adds to it",
				async run({ provider, callers, careless }) {
					const Accounts = accountsOf(provider);
					const stored: (number | undefined)[] = [];
					// The first moments of a row are short: one round alone may miss them.
					for (let round = 0; round < ROUNDS; round++) {
						const create = account(`ana-${round}`);
						const { id } = new Account(create);
						const meet = meeting(callers);
						const results = await together(callers, async () => {
							if (!careless) {
								return Accounts.increment(id, { balance: 1 }, { create });
							}
							const read = await Accounts.findById(id);
							await meet();
							return read
								? Accounts.increment(id, { balance: 1 })
								: Accounts.create(
										new Account({ ...create, balance: 1, id } as never),
									);
						});
						if (careless) refusedOnlyBy(results, UNIQUE);
						else succeeded(results);
						stored.push((await Accounts.findById(id))?.balance);
					}
					same(
						"balances",
						stored,
						stored.map(() => callers),
					);
				},
			},
		],
	},
	{
		id: "conditional-patch",
		states:
			"Of many `patch` calls that ask for the same `where`, only the first writes.",
		docs: "repositories.md",
		needs: ["patch", "atomic"],
		checks: [
			{
				id: "race",
				kind: "concurrency",
				holds: "One caller took the row, and it is the one stored in it.",
				careless: "reads the row, compares it and writes it",
				async run({ provider, callers, careless }) {
					const Accounts = accountsOf(provider);
					const { id } = await Accounts.create(account("free"));
					const meet = meeting(callers);
					const taken = succeeded(
						await together(callers, async (n) => {
							const holder = `caller-${n}`;
							if (!careless) {
								const set = { handle: "taken", holder };
								const got = await Accounts.patch(id, set, {
									where: { handle: "free" },
								});
								if (!got) return [];
							} else {
								const read = await Accounts.findById(id);
								await meet();
								if (read?.handle !== "free") return [];
								read.change.handle("taken");
								read.change.holder(holder);
								await Accounts.update(read);
							}
							// What each caller does with what it took is stored too.
							await Accounts.create(account(holder));
							return [holder];
						}),
					).flat();
					const holder = (await Accounts.findById(id))?.holder;
					same("callers that took it", taken, [holder]);
					same("accounts", await Accounts.count(), 2);
				},
			},
		],
	},
	{
		id: "versions",
		states:
			"An update of a versioned entity never overwrites a change it did not read.",
		docs: "repositories.md",
		needs: ["versioning"],
		checks: [
			{
				id: "race",
				kind: "concurrency",
				holds:
					"With every caller reading the same version and trying again when refused, the change of each one is stored.",
				careless: "stores the entity it read, without a version",
				async run({ provider, callers, careless }) {
					const meet = meeting(callers);
					const names = Array.from({ length: callers }, (_, n) => `c${n}`);
					let stored: string | undefined;
					if (careless) {
						const Accounts = accountsOf(provider);
						const { id } = await Accounts.create(account("-"));
						await together(callers, async (n) => {
							const read = await Accounts.findById(id);
							await meet();
							if (!read) return;
							read.change.handle(`${read.handle} c${n}`);
							await Accounts.update(read);
						});
						stored = (await Accounts.findById(id))?.handle;
					} else {
						const Pages = repositoryOf({
							entity: Page,
							provider,
							actions: ["create", "findById", "update"],
						});
						const { id } = await Pages.create({ marks: "-" });
						succeeded(
							await together(callers, async (n) => {
								for (let attempt = 0; attempt < callers * 20; attempt++) {
									const read = await Pages.findById(id);
									if (attempt === 0) await meet();
									if (!read) throw new Error("The page is gone.");
									read.change.marks(`${read.marks} c${n}`);
									const [result] = await together(1, () => Pages.update(read));
									if (result?.status === "fulfilled") return;
									refusedOnlyBy([result as never], CONFLICT);
								}
								throw new Error("The change was refused too many times.");
							}),
						);
						const page = await Pages.findById(id);
						same("version", page?.version, callers + 1);
						stored = page?.marks;
					}
					const marks = (stored ?? "").split(" ").slice(1);
					same("stored changes", marks.sort(), names.sort());
				},
			},
		],
	},
	{
		id: "sequences",
		states: "Two creates never get the same number of a sequence.",
		docs: "repositories.md#sequences",
		needs: ["sequences"],
		limits: "repositories.md#sequences",
		checks: [
			{
				id: "race",
				kind: "concurrency",
				holds: "Creates at once are numbered from 1, with none repeated.",
				careless: "takes the highest number stored, plus 1",
				async run({ provider, callers, careless }) {
					const Tickets = ticketsOf(provider);
					const eventId = "race";
					const meet = meeting(callers);
					succeeded(
						await together(callers, async () => {
							if (!careless) return Tickets.create({ eventId });
							const sold = await Tickets.findMany({ where: { eventId } });
							await meet();
							const label = Math.max(0, ...sold.map((t) => t.label ?? 0)) + 1;
							return Tickets.create({ eventId, label });
						}),
					);
					const stored = await Tickets.findMany({ where: { eventId } });
					const numbers = stored
						.map(({ label, number }) => (careless ? label : number) ?? 0)
						.sort((a, b) => a - b);
					same(
						"numbers",
						numbers,
						Array.from({ length: callers }, (_, n) => n + 1),
					);
				},
			},
			{
				id: "undone",
				kind: "failure",
				needs: ["transactions"],
				holds: "A create undone before its commit leaves no gap.",
				careless: "takes the number outside of the transaction",
				async run({ provider, careless }) {
					const { id } = await accountsOf(provider).create(account("counter"));
					const eventId = "undone";
					const sell = async (over: IRepositoryProvider) => {
						const label = careless
							? (await accountsOf(provider).increment(id, { balance: 1 }))
									.balance
							: undefined;
						await call(over, true, (inside) =>
							ticketsOf(inside).create({
								eventId,
								...(label === undefined ? {} : { label }),
							}),
						);
					};
					await sell(provider);
					await interrupted(provider, { at: "before-commit" }, sell);
					await sell(provider);
					const stored = await ticketsOf(provider).findMany({
						where: { eventId },
					});
					const numbers = stored
						.map(({ label, number }) => (careless ? label : number) ?? 0)
						.sort((a, b) => a - b);
					same("numbers", numbers, [1, 2]);
				},
			},
		],
	},
	{
		id: "tenants",
		states:
			"A call in one tenant neither reads nor changes the rows of another.",
		docs: "repositories.md#tenants",
		needs: ["scopes"],
		checks: [
			{
				id: "race",
				kind: "concurrency",
				holds:
					"With both tenants writing to the rows of the other at once, each one holds only its own changes, and the same unique value in both.",
				careless: "takes the tenant from what the caller sent",
				async run({ provider, callers, careless }) {
					const actions = ["create", "findById", "update", "delete"] as const;
					const scope = { key: "tenantId", context: "tenantId" } as const;
					const Scoped = repositoryOf({
						entity: Note,
						provider,
						actions,
						scope,
					});
					const All = repositoryOf({
						entity: Note,
						provider,
						actions: ["findMany"],
					});
					const inTenant = blueprintOf((ctx) => ({ tenantId: ctx.string }));
					class Write extends useCaseOf({
						name: "GuaranteeWrite",
						blueprint: blueprintOf((ctx) => ({ slug: ctx.string })),
						context: inTenant,
						response: blueprintOf((ctx) => ({ id: ctx.string })),
						dependencies: { notes: Scoped },
					}) {
						override async execute({ notes } = this.dependencies) {
							const { tenantId } = this.context;
							const { id } = await notes.create({
								slug: this.input.slug,
								ownerId: tenantId,
								text: `of ${tenantId}`,
							} as never);
							return { id };
						}
					}
					class Reach extends useCaseOf({
						name: "GuaranteeReach",
						blueprint: blueprintOf((ctx) => ({
							id: ctx.string,
							remove: ctx.boolean,
						})),
						context: inTenant,
						response: blueprintOf((ctx) => ({ reached: ctx.boolean })),
						dependencies: { notes: Scoped },
					}) {
						override async execute({ notes } = this.dependencies) {
							const note = await notes.findById(this.input.id);
							if (!note) return { reached: false };
							if (this.input.remove) await notes.delete(note);
							else {
								note.change.text(`changed by ${this.context.tenantId}`);
								await notes.update(note);
							}
							return { reached: true };
						}
					}
					const Notes = commandOf({
						name: "GuaranteeNotes",
						useCases: { write: Write, reach: Reach },
						context: inTenant,
					});
					const tenants = ["a", "b"];
					const written = succeeded(
						await together(callers * 2, (n) =>
							Notes.run(
								"write",
								{ slug: `note-${n >> 1}` },
								{ context: { tenantId: tenants[n % 2] as string } },
							),
						),
					);
					succeeded(
						await together(written.length, (n) => {
							const { id } = written[n] as { id: string };
							const tenantId = tenants[(careless ? n : n + 1) % 2] as string;
							const input = { id, remove: n % 4 > 1 };
							return Notes.run("reach", input, { context: { tenantId } });
						}),
					);
					const stored = (await All.findMany())
						.map(({ tenantId, slug, text }) => `${tenantId} ${slug} ${text}`)
						.sort();
					const expected = tenants
						.flatMap((tenant) =>
							Array.from(
								{ length: callers },
								(_, n) => `${tenant} note-${n} of ${tenant}`,
							),
						)
						.sort();
					same("notes", stored, expected);
				},
			},
		],
	},
	{
		id: "transactions",
		states:
			"With `transaction: true`, the writes of a call are all kept or none is.",
		docs: "commands.md",
		needs: ["transactions", "atomic"],
		limits: "../packages/dynamodb/README.md#capabilities",
		checks: [
			{
				id: "race",
				kind: "concurrency",
				holds:
					"With half of the calls refused after their first write, the store has the writes of the others alone.",
				careless: "runs the command without a transaction",
				async run({ provider, callers, careless }) {
					const Accounts = accountsOf(provider);
					const from = await Accounts.create(account("from", 100));
					const to = await Accounts.create(account("to", 0));
					const Bank = bankOf(provider, !careless);
					await together(callers, (n) =>
						Bank.run("move", { from: from.id, to: to.id, fails: n % 2 === 1 }),
					);
					const moved = Math.ceil(callers / 2);
					const stored = [
						(await Accounts.findById(from.id))?.balance,
						(await Accounts.findById(to.id))?.balance,
					];
					same("balances", stored, [100 - moved, moved]);
				},
			},
			{
				id: "stopped-halfway",
				kind: "failure",
				holds: "A process that stops between two writes leaves neither.",
				careless: "runs the command without a transaction",
				async run({ provider, careless }) {
					const Accounts = accountsOf(provider);
					const from = await Accounts.create(account("from", 100));
					const to = await Accounts.create(account("to", 0));
					const input = { from: from.id, to: to.id, fails: false };
					const move = (over: IRepositoryProvider) =>
						bankOf(over, !careless).run("move", input);
					await interrupted(provider, { at: "mid-batch" }, move);
					const balances = async () => [
						(await Accounts.findById(from.id))?.balance,
						(await Accounts.findById(to.id))?.balance,
					];
					same("balances", await balances(), [100, 0]);
					// The call made again after the restart is not held by the first.
					await move(provider);
					same("balances after a new call", await balances(), [99, 1]);
				},
			},
		],
	},
	{
		id: "limits",
		states: "A limit holds when many calls reach it at once.",
		docs: "use-cases.md#counters",
		needs: ["atomic"],
		limits: "repositories.md#lock-a-row",
		checks: [
			{
				id: "counted",
				kind: "concurrency",
				holds:
					"With a counter that is added to first and compared after, the store has exactly as many tickets as the limit.",
				careless: "counts the tickets, then creates one",
				async run({ provider, callers, careless }) {
					const Accounts = accountsOf(provider);
					const Tickets = ticketsOf(provider);
					const { id } = await Accounts.create(account("event"));
					const limit = Math.ceil(callers / 3);
					const where = { eventId: id };
					const meet = meeting(callers);
					succeeded(
						await together(callers, async () => {
							let sold: number;
							if (careless) {
								sold = (await Tickets.count({ where })) + 1;
								await meet();
							} else {
								sold = (await Accounts.increment(id, { balance: 1 })).balance;
							}
							if (sold <= limit) await Tickets.create({ eventId: id });
						}),
					);
					same("tickets", await Tickets.count({ where }), limit);
				},
			},
			{
				id: "locked",
				kind: "concurrency",
				needs: ["transactions", "locks"],
				holds:
					"With the row the limit belongs to read with `lock`, the store has exactly as many tickets as the limit.",
				careless: "counts and creates without holding the row",
				async run({ provider, callers, careless }) {
					const { id } = await accountsOf(provider).create(account("event"));
					const limit = Math.ceil(callers / 3);
					const where = { eventId: id };
					const meet = meeting(callers);
					class Buy extends useCaseOf({
						name: "GuaranteeBuy",
						blueprint: Nothing,
						response: Nothing,
						dependencies: {
							events: accountsOf(provider),
							tickets: ticketsOf(provider),
						},
					}) {
						override async execute({ events, tickets } = this.dependencies) {
							await events.findById(id, careless ? {} : { lock: true });
							const sold = await tickets.count({ where });
							if (careless) await meet();
							if (sold < limit) await tickets.create({ eventId: id });
							return {};
						}
					}
					const Office = commandOf({
						name: "GuaranteeOffice",
						useCases: { buy: Buy },
						transaction: !careless,
					});
					succeeded(await together(callers, () => Office.run("buy", {})));
					same("tickets", await ticketsOf(provider).count({ where }), limit);
				},
			},
			{
				id: "stopped-halfway",
				kind: "failure",
				needs: ["transactions"],
				holds:
					"A process that stops between the counter and the ticket does not spend a place.",
				careless: "adds to the counter without a transaction",
				async run({ provider, careless }) {
					const { id } = await accountsOf(provider).create(account("event"));
					const buy = (over: IRepositoryProvider) =>
						call(over, !careless, async (inside) => {
							await accountsOf(inside).increment(id, { balance: 1 });
							await ticketsOf(inside).create({ eventId: id });
						});
					await interrupted(provider, { at: "mid-batch" }, buy);
					await buy(provider);
					const counted = (await accountsOf(provider).findById(id))?.balance;
					const where = { eventId: id };
					const tickets = await ticketsOf(provider).count({ where });
					same("counter and tickets", [counted, tickets], [1, 1]);
				},
			},
		],
	},
];
