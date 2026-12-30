import { problemOf, statusOf } from "../adapters";
import { silentLogger } from "../core/logger/logger";
import { catalogServiceOf } from "../core/use-case/service";
import {
	Exception,
	ExceptionLayers,
	type ServiceFactory,
	type ServiceScope,
} from "../index";
import type { ContractRunner } from "./provider-contract";

/**
 * One case of a kind of service: what every implementation of the kind
 * must do (a mailer sends, a geocoder finds), run against a fresh value.
 * `expect` is the one of the runner given to {@link serviceContract}.
 */
export interface ServiceContractCase<Value, Expect = ContractRunner["expect"]> {
	/** The name the runner reports the case under. */
	readonly name: string;
	run(service: Value, expect: Expect): unknown;
}

/** What {@link serviceContract} takes. */
export interface ServiceContractSettings<
	Value,
	Expect = ContractRunner["expect"],
> {
	/** Names the suite: `service contract (<name>)`. */
	readonly name?: string;
	/**
	 * The name the factory is listed under in the service catalog
	 * (`--services`). When given, a shared case checks that the factory is
	 * made by `serviceFactoryOf` with that name, so an application describes
	 * it as `{ kind: "catalog", use }` and extraction gives the same `use`.
	 */
	readonly use?: string;
	/** The key an application binds the service under, given to `create` as `scope.name`; `"service"` by default. */
	readonly key?: string;
	/**
	 * The factory under test, as an application would bind it in
	 * `services`: called once per value, sync or async.
	 */
	readonly create: ServiceFactory<Value>;
	/** The cases the kind of service declares. */
	readonly cases: readonly ServiceContractCase<Value, Expect>[];
	/**
	 * A call that makes the service fail (an address it refuses, a host it
	 * cannot reach), to check that what it throws carries the layer
	 * `service`. Without it, only the errors the cases meet are checked.
	 */
	readonly failure?: (service: Value) => unknown;
	/** What `create` gets besides a silent logger, no context and no principal. */
	readonly scope?: Partial<ServiceScope>;
}

const SERVICE = ExceptionLayers.Service as string;

/** How a thrown value reads in a message. */
const describeError = (error: unknown): string =>
	error instanceof Error
		? `${error.name}: ${error.message}`
		: `the value ${String(error)}`;

/** Whether `error` is an `Exception` that `statusOf` and the problem give as of the layer `service`. */
function isServiceError(error: unknown): boolean {
	if (!(error instanceof Exception)) return false;
	return problemOf(error, { status: statusOf(error) }).layer === SERVICE;
}

const LAYER_HINT = `an Exception of the layer "service": throw one (exceptionOf({ layer: ExceptionLayers.Service, ... })) or wrap the error with guard({ layer: ExceptionLayers.Service, source }, fn)`;

/** A failure of the contract, with a message that says what to do. */
class ContractFailure extends Error {
	override readonly name = "ServiceContractFailure";
}

/** Values a watched member is not wrapped into: data, not the service. */
const DATA = [
	Array,
	Date,
	Map,
	Set,
	RegExp,
	Promise,
	ArrayBuffer,
	Error,
] as const;

const isData = (value: object): boolean =>
	ArrayBuffer.isView(value) || DATA.some((type) => value instanceof type);

/**
 * The value seen by a case: the service, with every function it has (the
 * service itself when it is one, its methods and those of the objects it
 * holds, at any depth) watched, and every error they throw or reject with
 * recorded in `errors`. A method runs on the object that holds it, so
 * private fields work; the proxies stand over targets of their own, so a
 * frozen service works too. What a call returns is not watched.
 */
function watched<Value>(value: Value, errors: unknown[]): Value {
	const proxies = new WeakMap<object, object>();
	const reals = new WeakMap<object, object>();
	const record = (error: unknown): never => {
		errors.push(error);
		throw error;
	};
	const call = (
		fn: (...args: never[]) => unknown,
		self: unknown,
		args: unknown[],
	): unknown => {
		try {
			const result = Reflect.apply(fn, self, args) as unknown;
			return result instanceof Promise ? result.catch(record) : result;
		} catch (error) {
			return record(error);
		}
	};
	const wrap = (item: unknown, holder?: object): unknown => {
		if (typeof item === "function") {
			// A method is bound to its holder; a service that is a function to its caller.
			const key = holder === undefined ? item : undefined;
			if (key !== undefined && proxies.has(key)) return proxies.get(key);
			const proxy = new Proxy(() => {}, {
				apply: (_, self, args) =>
					call(
						item as (...args: never[]) => unknown,
						holder ??
							(typeof self === "object" && self !== null
								? (reals.get(self) ?? self)
								: self),
						args,
					),
				get: (_, prop) => wrap(Reflect.get(item, prop), item),
				has: (_, prop) => Reflect.has(item, prop),
			});
			if (key !== undefined) proxies.set(key, proxy);
			reals.set(proxy, item);
			return proxy;
		}
		if (typeof item !== "object" || item === null || isData(item)) {
			return item;
		}
		const known = proxies.get(item);
		if (known !== undefined) return known;
		const proxy = new Proxy(Object.create(null) as object, {
			get: (_, prop) => wrap(Reflect.get(item, prop, item), item),
			has: (_, prop) => Reflect.has(item, prop),
			ownKeys: () => Reflect.ownKeys(item),
			getOwnPropertyDescriptor: (_, prop) => {
				const descriptor = Reflect.getOwnPropertyDescriptor(item, prop);
				if (descriptor === undefined) return undefined;
				return "value" in descriptor
					? {
							...descriptor,
							value: wrap(descriptor.value, item),
							configurable: true,
						}
					: { ...descriptor, configurable: true };
			},
			getPrototypeOf: () => Reflect.getPrototypeOf(item),
			set: (_, prop, next) => Reflect.set(item, prop, next, item),
		});
		proxies.set(item, proxy);
		reals.set(proxy, item);
		return proxy;
	};
	return wrap(value) as Value;
}

/**
 * A contract test kit for services: runs the `cases` a kind of service
 * declares (each `{ name, run(service, expect) }`) against an
 * implementation, with the checks every service shares:
 *
 * - `create` may be sync or async, and gives a value;
 * - each call to `create` gives an independent value;
 * - nothing leaks between two values: every case passes again on a second one;
 * - an error it throws, from `create` or from the value, is an `Exception` of
 *   the layer `service` (or wrapped into one), so `statusOf` and the problem
 *   carry `layer: "service"`.
 *
 * A failure names its case and says what to change. Works with any runner
 * of the shape of `bun:test`, vitest or jest.
 *
 * @example
 * ```ts
 * import { describe, expect, it } from "bun:test";
 * import { serviceContract } from "@afora/core/testing";
 *
 * interface Mailer {
 * 	send(to: string): Promise<void>;
 * 	outbox(): readonly string[];
 * }
 *
 * const memoryMail = (): Mailer => {
 * 	const sent: string[] = [];
 * 	return { send: async (to) => void sent.push(to), outbox: () => [...sent] };
 * };
 *
 * serviceContract({ describe, it, expect }, {
 * 	name: "memoryMail",
 * 	create: memoryMail,
 * 	cases: [
 * 		{
 * 			name: "sends a mail to the outbox",
 * 			async run(mailer, expect) {
 * 				await mailer.send("ada@example.com");
 * 				expect(mailer.outbox()).toEqual(["ada@example.com"]);
 * 			},
 * 		},
 * 	],
 * });
 * ```
 */
export function serviceContract<
	Value,
	Runner extends ContractRunner = ContractRunner,
>(
	runner: Runner,
	settings: ServiceContractSettings<Value, Runner["expect"]>,
): void {
	const { describe, it, expect } = runner;
	const { create, cases, failure, use } = settings;
	const scope: ServiceScope = {
		name: settings.key ?? "service",
		context: undefined,
		principal: undefined,
		native: undefined,
		logger: silentLogger,
		environment: () => {
			throw new ContractFailure(
				"The contract gives no environment: pass scope.environment.",
			);
		},
		...settings.scope,
	};

	/** A fresh value; a failure that names `where` when `create` throws or gives nothing. */
	async function made(where: string): Promise<Value> {
		let value: Value;
		try {
			value = await create(scope);
		} catch (error) {
			if (!isServiceError(error)) {
				throw new ContractFailure(
					`"${where}": create threw ${describeError(error)}, which is not ${LAYER_HINT}.`,
				);
			}
			throw new ContractFailure(
				`"${where}": create threw ${describeError(error)}; it must give a value.`,
			);
		}
		if (value === undefined) {
			throw new ContractFailure(
				`"${where}": create gave undefined; it must give the value of the service.`,
			);
		}
		return value;
	}

	/**
	 * Runs `run` on `value`; a failure that names `where` for an error the
	 * service threw outside its layer, whether the case caught it or not.
	 */
	async function runOn(
		where: string,
		value: Value,
		run: (service: Value) => unknown,
	): Promise<void> {
		const errors: unknown[] = [];
		let thrown: { readonly error: unknown } | undefined;
		try {
			await run(watched(value, errors));
		} catch (error) {
			thrown = { error };
		} finally {
			const wrong = errors.find((error) => !isServiceError(error));
			if (wrong !== undefined) {
				// biome-ignore lint/correctness/noUnsafeFinally: the layer is what the case must report
				throw new ContractFailure(
					`"${where}": the service threw ${describeError(wrong)}, which is not ${LAYER_HINT}.`,
				);
			}
		}
		if (thrown !== undefined) throw thrown.error;
	}

	const title =
		settings.name === undefined
			? "service contract"
			: `service contract (${settings.name})`;
	describe(title, () => {
		describe("shared", () => {
			if (use !== undefined) {
				const where = `is described by the catalog as "${use}"`;
				it(where, () => {
					const described = catalogServiceOf(create);
					if (described === undefined) {
						throw new ContractFailure(
							`"${where}": create was not made by serviceFactoryOf, so an application describes the service as a factory written by hand; make it with serviceFactoryOf({ name: "${use}", options, create }).`,
						);
					}
					if (described.use !== use) {
						throw new ContractFailure(
							`"${where}": create is described as "${described.use}"; give serviceFactoryOf the name of its catalog entry, "${use}", or extraction writes a use the catalog does not have.`,
						);
					}
					expect(described.use).toBe(use);
				});
			}

			it("create gives a value, sync or async", async () => {
				const value = await made("create gives a value, sync or async");
				expect(value === undefined).toBe(false);
			});

			it("each call to create gives an independent value", async () => {
				const where = "each call to create gives an independent value";
				const first = await made(where);
				const second = await made(where);
				if (
					(typeof first === "object" && first !== null) ||
					typeof first === "function"
				) {
					if (first === second) {
						throw new ContractFailure(
							`"${where}": two calls to create gave the same value; make a new one per call.`,
						);
					}
				}
				expect(
					(typeof first === "object" && first !== null) ||
						typeof first === "function"
						? first === second
						: false,
				).toBe(false);
			});

			it("nothing leaks between two values", async () => {
				for (const { name, run } of cases) {
					const where = `nothing leaks between two values: ${name}`;
					await runOn(where, await made(where), (service) =>
						run(service, expect),
					);
					try {
						await runOn(where, await made(where), (service) =>
							run(service, expect),
						);
					} catch (error) {
						if (error instanceof ContractFailure) throw error;
						throw new ContractFailure(
							`"${name}" passes on a first value and fails on a second one made by create, so state leaks between values (${describeError(error)}).`,
						);
					}
				}
			});

			if (failure !== undefined) {
				it('an error it throws is an Exception of the layer "service"', async () => {
					const where =
						'an error it throws is an Exception of the layer "service"';
					const value = await made(where);
					let thrown: { error: unknown } | undefined;
					try {
						await failure(value);
					} catch (error) {
						thrown = { error };
					}
					if (thrown === undefined) {
						throw new ContractFailure(
							`"${where}": the failure given did not throw.`,
						);
					}
					if (!isServiceError(thrown.error)) {
						throw new ContractFailure(
							`"${where}": the service threw ${describeError(thrown.error)}, which is not ${LAYER_HINT}.`,
						);
					}
					expect(
						problemOf(thrown.error, { status: statusOf(thrown.error) }).layer,
					).toBe(SERVICE);
				});
			}
		});

		describe("cases", () => {
			for (const { name, run } of cases) {
				it(name, async () => {
					await runOn(name, await made(name), (service) =>
						run(service, expect),
					);
				});
			}
		});
	});
}
