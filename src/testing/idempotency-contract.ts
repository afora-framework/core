import { applicationOf } from "../core/application/application";
import { IdempotencyWaitKey } from "../core/application/idempotency";
import { commandOf } from "../core/command/command";
import { compileRoutes } from "../core/output/http";
import { outputOf } from "../core/output/output";
import type { HttpRequest } from "../core/output/types/http.interface";
import type {
	OperationCallOptions,
	OperationDescriptor,
} from "../core/output/types/output.interface";
import { repositoryOf } from "../core/repository/repository";
import type { IRepositoryProvider } from "../core/repository/types/repository.interface";
import { useCaseOf } from "../core/use-case/use-case";
import { blueprintOf } from "../std/blueprint";
import { entityOf } from "../std/entity";
import { IdempotencyKey, idempotencyKeysOf } from "../std/idempotency";
import { manualClock } from "./clock";
import type { ContractRunner } from "./provider-contract";

/** What {@link idempotencyContract} takes besides the provider. */
export interface IdempotencyContractOptions {
	/**
	 * `false` skips the cases of an answer written in the transaction of a
	 * call, for a provider without them. `true` by default.
	 */
	readonly transactions?: boolean;
}

/** What the operations of the contract write: the provider stores it, as it stores `IdempotencyKey`. */
export class IdempotencyContractOrder extends entityOf(
	blueprintOf((ctx) => ({ item: ctx.string, pin: ctx.string })),
	{ name: "IdempotencyContractOrder", sensitive: ["pin"] },
) {}

const KEY = "0f5c2a9e-7a31-4a55-9d0c-3b8f1c1d2e4f";
const LEASE = 60_000;

async function failure(promise: Promise<unknown>): Promise<unknown> {
	try {
		await promise;
	} catch (error) {
		return (error as { readonly name?: string }).name;
	}
	return undefined;
}

/** A promise settled from outside. */
function gate() {
	let open!: () => void;
	const passed = new Promise<void>((resolve) => {
		open = resolve;
	});
	return { open, passed };
}

/**
 * Registers the behavior of `idempotent` operations over a provider: that a
 * call repeated with its key changes nothing and gets the first answer, also
 * from two instances at once, and that a key is freed by a failure or a lost
 * process. Pass the `describe`, `it` and `expect` of your runner and a
 * factory of fresh, empty providers (called once per case), which store the
 * entities `IdempotencyKey` and `IdempotencyContractOrder`. Time is a `manualClock`.
 */
export function idempotencyContract(
	runner: ContractRunner,
	makeProvider: () => IRepositoryProvider | Promise<IRepositoryProvider>,
	options: IdempotencyContractOptions = {},
): void {
	const { describe, expect } = runner;

	type Hook = (item: string) => unknown;
	/** An instance of the application, over `provider`. */
	const instanceOf = (
		provider: IRepositoryProvider,
		settings: {
			readonly transaction: boolean;
			readonly clock?: ReturnType<typeof manualClock>;
			/** Runs in the use case, after its write. */
			readonly after?: Hook;
			readonly wait?: (ms: number) => Promise<void>;
		},
	) => {
		const { transaction, clock = manualClock(), after, wait } = settings;
		const Orders = repositoryOf({
			entity: IdempotencyContractOrder,
			actions: ["create", "count"],
		});
		const IdempotencyKeys = idempotencyKeysOf();
		let runs = 0;
		class Place extends useCaseOf({
			name: "Place",
			blueprint: blueprintOf((ctx) => ({ item: ctx.string })),
			response: blueprintOf(() => ({ order: IdempotencyContractOrder })),
			dependencies: { Orders },
			idempotent: true,
			route: { method: "post", path: "/orders", status: 201 },
		}) {
			override async execute() {
				runs++;
				const order = new IdempotencyContractOrder({
					item: this.input.item,
					pin: "1234",
				});
				await this.dependencies.Orders.create(order);
				await after?.(this.input.item);
				return { order };
			}
		}
		const Shop = commandOf({
			name: "Shop",
			useCases: { place: Place },
			transaction,
		});
		const Api = outputOf({ name: "Api", commands: [Shop] });
		const app = applicationOf({
			name: "idempotency-contract",
			provider,
			runtime: { clock },
			entities: { IdempotencyContractOrder, IdempotencyKey },
			repositories: { Orders, IdempotencyKeys },
			useCases: { Place },
			commands: { Shop },
			outputs: { Api },
			idempotency: {
				repository: IdempotencyKeys,
				[IdempotencyWaitKey]: async (ms: number) => {
					clock.advance(ms);
					await wait?.(ms);
					// Lets the call that holds the key go on.
					await new Promise((resolve) => setTimeout(resolve, 0));
				},
			} as never,
		});
		const { operations } = app.outputs.Api;
		const operation = operations[0] as OperationDescriptor;
		const [route] = compileRoutes(
			operations,
			{},
			{ output: { name: "Api", statuses: {} } },
			{ source: "contract" },
		).routes;
		/** The status and the body a client gets over HTTP. */
		const post = async (item: string, key: string | null = KEY) => {
			const request: HttpRequest = {
				header: (name) =>
					name === "content-type"
						? "application/json"
						: name === "idempotency-key"
							? (key ?? undefined)
							: undefined,
				param: () => undefined,
				query: () => ({}),
				text: async () => JSON.stringify({ item }),
			};
			const result = await route?.handle(request);
			return { status: result?.status, body: result?.body };
		};
		return {
			clock,
			post,
			place: (item: string, call: OperationCallOptions = {}) =>
				operation.invoke({ item }, { idempotencyKey: KEY, ...call }),
			orders: () => app.repositories.Orders.count(),
			runs: () => runs,
		};
	};

	/** The cases that hold with a transaction and without one. */
	const shared = (transaction: boolean) => {
		runner.it(
			"answers a repeated call with what it answered, and changes nothing (#371)",
			async () => {
				const shop = instanceOf(await makeProvider(), { transaction });
				const first = await shop.post("tea");
				expect(first.status).toBe(201);
				expect(String(first.body).includes("1234")).toBe(false);
				expect(await shop.post("tea")).toEqual(first);
				expect(shop.runs()).toBe(1);
				expect(await shop.orders()).toBe(1);
				// Without a key, or with another one, it is another call.
				await shop.post("tea", null);
				await shop.post("tea", "another-key-of-the-same-client");
				expect(await shop.orders()).toBe(3);
			},
		);

		runner.it(
			"two instances at once write once and give equal answers (#371)",
			async () => {
				const provider = await makeProvider();
				const clock = manualClock();
				// The one that runs is slow, so the others do wait. Their waits
				// take the time they count, or the limit of them would pass in an
				// instant and a 409, true by that clock, would end a slow winner.
				const sleep = (ms: number) =>
					new Promise<void>((resolve) => setTimeout(resolve, ms));
				const after = () => sleep(100);
				const settings = { transaction, clock, after, wait: sleep };
				const one = instanceOf(provider, settings);
				const two = instanceOf(provider, settings);
				const answers = await Promise.all([
					one.post("tea"),
					two.post("tea"),
					one.post("tea"),
					two.post("tea"),
				]);
				expect(answers.map(({ status }) => status)).toEqual([
					201, 201, 201, 201,
				]);
				expect(new Set(answers.map(({ body }) => body)).size).toBe(1);
				expect(await one.orders()).toBe(1);
			},
		);

		runner.it("a key sent with another input is refused (#371)", async () => {
			const shop = instanceOf(await makeProvider(), { transaction });
			await shop.post("tea");
			expect((await shop.post("coffee")).status).toBe(422);
			expect(await shop.orders()).toBe(1);
		});

		runner.it("a failure frees the key, for any input (#371)", async () => {
			let fails = true;
			const shop = instanceOf(await makeProvider(), {
				transaction,
				after: () => {
					if (fails) throw new Error("the card was refused");
				},
			});
			expect((await shop.post("tea")).status).toBe(500);
			const written = await shop.orders();
			expect(written).toBe(transaction ? 0 : 1);
			fails = false;
			expect((await shop.post("coffee")).status).toBe(201);
			expect(shop.runs()).toBe(2);
		});

		runner.it("an answer is kept for the retention (#371)", async () => {
			const shop = instanceOf(await makeProvider(), { transaction });
			await shop.post("tea");
			shop.clock.advance(86_400_000 - 1);
			await shop.post("tea");
			expect(shop.runs()).toBe(1);
			shop.clock.advance(1);
			expect((await shop.post("coffee")).status).toBe(201);
			expect(shop.runs()).toBe(2);
		});

		runner.it("the key of another principal is not seen (#371)", async () => {
			const shop = instanceOf(await makeProvider(), { transaction });
			const as = (subject: string) =>
				shop.place("tea", { principal: { subject, scopes: [] } });
			await as("ana");
			await as("bia");
			await as("ana");
			expect(shop.runs()).toBe(2);
		});
	};

	describe("idempotent operations", () => {
		shared(false);

		runner.it(
			"a call waits for the one that holds its key, and is then refused (#371)",
			async () => {
				const provider = await makeProvider();
				const clock = manualClock();
				const { open, passed } = gate();
				const reached = gate();
				const one = instanceOf(provider, {
					transaction: false,
					clock,
					after: () => {
						reached.open();
						return passed;
					},
				});
				const two = instanceOf(provider, { transaction: false, clock });
				const held = one.place("tea");
				await reached.passed;
				expect(await failure(two.place("tea"))).toBe("IdempotencyKeyInUse");
				// Another input is refused at once.
				expect(await failure(two.place("coffee"))).toBe("IdempotencyKeyReused");
				// One that waits gets the answer as soon as there is one.
				const three = instanceOf(provider, {
					transaction: false,
					clock,
					wait: async () => open(),
				});
				const waiting = three.place("tea");
				await held;
				await waiting;
				expect([one.runs(), two.runs(), three.runs()]).toEqual([1, 0, 0]);
			},
		);

		runner.it("a process that died frees its key (#371)", async () => {
			const provider = await makeProvider();
			const clock = manualClock();
			const { open, passed } = gate();
			const reached = gate();
			const lost = instanceOf(provider, {
				transaction: false,
				clock,
				after: () => {
					reached.open();
					return passed;
				},
			});
			const other = instanceOf(provider, { transaction: false, clock });
			const held = lost.place("tea");
			await reached.passed;
			clock.advance(LEASE);
			await other.place("tea");
			expect(other.runs()).toBe(1);
			// The one that was only slow does not replace the answer.
			const stored = JSON.stringify(await other.place("tea"));
			open();
			await held;
			expect(JSON.stringify(await other.place("tea"))).toBe(stored);
			expect(other.runs()).toBe(1);
		});
	});

	if (options.transactions === false) return;
	describe("idempotent operations in a transaction", () => {
		shared(true);

		runner.it(
			"a call that lost its key to another one undoes its change (#371)",
			async () => {
				const provider = await makeProvider();
				const clock = manualClock();
				const other = instanceOf(provider, { transaction: true, clock });
				let first = true;
				// Slow to begin its transaction: its lease ends before.
				const slow = new Proxy(provider, {
					get(target, member) {
						const value = Reflect.get(target, member, target);
						if (typeof value !== "function") return value;
						if (member !== "transaction") return value.bind(target);
						return async (run: never) => {
							if (first) {
								first = false;
								clock.advance(LEASE);
								await other.place("tea");
							}
							return value.call(target, run);
						};
					},
				});
				const one = instanceOf(slow, { transaction: true, clock });
				expect(await failure(one.place("tea"))).toBe("IdempotencyKeyInUse");
				expect([one.runs(), other.runs()]).toEqual([1, 1]);
				expect(await other.orders()).toBe(1);
				await one.place("tea");
				expect(await other.orders()).toBe(1);
			},
		);
	});
}
