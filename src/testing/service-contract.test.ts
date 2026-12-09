import { describe, expect, it } from "bun:test";
import { serviceFactoryOf } from "../adapters";
import {
	ExceptionLayers,
	exceptionOf,
	guard,
	type ServiceScope,
} from "../index";
import type { ContractRunner } from "./provider-contract";
import { type ServiceContractCase, serviceContract } from "./service-contract";

/** What a mail service of the catalog gives a use case. */
interface Mailer {
	send(to: string): Promise<void>;
	outbox(): readonly string[];
}

const InvalidAddress = exceptionOf({
	layer: ExceptionLayers.Service,
	name: "InvalidAddress",
	message: "The address is not valid.",
});

/** The cases of the mail kind: what every mailer must do. */
const MAIL_CASES: readonly ServiceContractCase<Mailer>[] = [
	{
		name: "sends a mail to the outbox",
		async run(mailer, expect) {
			await mailer.send("ada@example.com");
			expect(mailer.outbox()).toEqual(["ada@example.com"]);
		},
	},
	{
		name: "refuses an address without @",
		async run(mailer, expect) {
			const error = await mailer.send("nobody").then(
				() => undefined,
				(caught: unknown) => caught,
			);
			expect(error === undefined).toBe(false);
			expect(mailer.outbox()).toEqual([]);
		},
	},
];

/** An in-memory mailer: its own outbox per value, a `Service` exception for a bad address. */
const memoryMailer = (): Mailer => {
	const sent: string[] = [];
	return {
		async send(to) {
			if (!to.includes("@")) {
				throw new InvalidAddress({ source: "memoryMail" });
			}
			sent.push(to);
		},
		outbox: () => [...sent],
	};
};

interface Outcome {
	readonly name: string;
	readonly error?: string;
}

/**
 * A runner that records every case instead of running it under `bun:test`,
 * so a test can read which ones fail and why.
 */
async function outcomesOf(
	contract: (runner: ContractRunner) => void,
): Promise<Outcome[]> {
	const cases: { name: string; body: () => unknown }[] = [];
	const path: string[] = [];
	contract({
		describe(name, body) {
			path.push(name);
			body();
			path.pop();
		},
		it(name, body) {
			cases.push({ name: [...path, name].join(" > "), body });
		},
		expect: expect as unknown as ContractRunner["expect"],
	});
	const outcomes: Outcome[] = [];
	for (const { name, body } of cases) {
		try {
			await body();
			outcomes.push({ name });
		} catch (error) {
			outcomes.push({
				name,
				error: error instanceof Error ? error.message : String(error),
			});
		}
	}
	return outcomes;
}

const failed = (outcomes: readonly Outcome[]) =>
	outcomes.filter((outcome) => outcome.error !== undefined);

describe("serviceContract (#313)", () => {
	// The kit run under bun:test itself, as a service package would.
	serviceContract(
		{ describe, it, expect },
		{ name: "memoryMail", create: memoryMailer, cases: MAIL_CASES },
	);

	it("passes for an in-memory service, sync or async, with the cases of its kind and the shared ones (#313)", async () => {
		for (const create of [memoryMailer, async () => memoryMailer()]) {
			const outcomes = await outcomesOf((runner) =>
				serviceContract(runner, { create, cases: MAIL_CASES }),
			);
			expect(failed(outcomes)).toEqual([]);
			const names = outcomes.map((outcome) => outcome.name);
			for (const name of [
				"sends a mail to the outbox",
				"refuses an address without @",
				"create gives a value, sync or async",
				"each call to create gives an independent value",
				"nothing leaks between two values",
			]) {
				expect(names.some((found) => found.endsWith(name))).toBe(true);
			}
		}
	});

	it("passes for a service that wraps the error of a library into a Service exception (#313)", async () => {
		const wrapping = (): Mailer => {
			const mailer = memoryMailer();
			return {
				send: (to) =>
					guard(
						{ layer: ExceptionLayers.Service, source: "smtp" },
						async () => {
							if (!to.includes("@")) throw new Error("550 mailbox unavailable");
							return mailer.send(to);
						},
					),
				outbox: mailer.outbox,
			};
		};
		const outcomes = await outcomesOf((runner) =>
			serviceContract(runner, { create: wrapping, cases: MAIL_CASES }),
		);
		expect(failed(outcomes)).toEqual([]);
	});

	it("fails, naming the case, for a service that throws a plain Error (#313)", async () => {
		const plain = (): Mailer => {
			const mailer = memoryMailer();
			return {
				async send(to) {
					if (!to.includes("@")) throw new Error("bad address");
					return mailer.send(to);
				},
				outbox: mailer.outbox,
			};
		};
		const outcomes = await outcomesOf((runner) =>
			serviceContract(runner, { create: plain, cases: MAIL_CASES }),
		);
		const failures = failed(outcomes);
		expect(failures.map((failure) => failure.name)).toContain(
			"service contract > cases > refuses an address without @",
		);
		const failure = failures.find((found) =>
			found.name.endsWith("refuses an address without @"),
		);
		expect(failure?.error).toContain("refuses an address without @");
		expect(failure?.error).toContain('layer "service"');
		expect(failure?.error).toContain("bad address");
	});

	it("fails, naming the case, for a service that shares state between calls (#313)", async () => {
		const sent: string[] = [];
		const shared = (): Mailer => ({
			async send(to) {
				if (!to.includes("@")) {
					throw new InvalidAddress({ source: "sharedMail" });
				}
				sent.push(to);
			},
			outbox: () => [...sent],
		});
		const outcomes = await outcomesOf((runner) =>
			serviceContract(runner, { create: shared, cases: MAIL_CASES }),
		);
		const failures = failed(outcomes);
		const leak = failures.find((found) =>
			found.name.endsWith("nothing leaks between two values"),
		);
		expect(leak?.error).toContain("sends a mail to the outbox");

		// The same value every call is not independent either.
		const single = memoryMailer();
		const same = await outcomesOf((runner) =>
			serviceContract(runner, { create: () => single, cases: [] }),
		);
		expect(failed(same).map((failure) => failure.name)).toContain(
			"service contract > shared > each call to create gives an independent value",
		);
	});

	it("fails, naming the case, for an async factory that rejects without a Service layer (#313)", async () => {
		const rejecting = async (): Promise<Mailer> => {
			throw new Error("connection refused");
		};
		const outcomes = await outcomesOf((runner) =>
			serviceContract(runner, { create: rejecting, cases: MAIL_CASES }),
		);
		const failure = failed(outcomes).find((found) =>
			found.name.endsWith("create gives a value, sync or async"),
		);
		expect(failure?.error).toContain("create");
		expect(failure?.error).toContain('layer "service"');
		expect(failure?.error).toContain("connection refused");
	});

	it("checks the error a failing call gives: statusOf and the problem carry the layer service (#313)", async () => {
		const failing = {
			name: "fails",
			run: (mailer: Mailer) => mailer.send("nobody"),
		};
		const good = await outcomesOf((runner) =>
			serviceContract(runner, {
				create: memoryMailer,
				cases: [],
				failure: failing.run,
			}),
		);
		expect(failed(good)).toEqual([]);
		expect(
			good.some((outcome) =>
				outcome.name.endsWith(
					'an error it throws is an Exception of the layer "service"',
				),
			),
		).toBe(true);

		const quiet = await outcomesOf((runner) =>
			serviceContract(runner, {
				create: memoryMailer,
				cases: [],
				failure: (mailer) => mailer.send("ada@example.com"),
			}),
		);
		expect(failed(quiet)[0]?.error).toContain("did not throw");
	});

	it("checks that the factory is described by the catalog name it is listed under (#313)", async () => {
		const builder = (name: string) =>
			serviceFactoryOf({ name, create: memoryMailer });
		const named = await outcomesOf((runner) =>
			serviceContract(runner, {
				use: "memoryMail",
				create: builder("memoryMail"),
				cases: MAIL_CASES,
			}),
		);
		expect(failed(named)).toEqual([]);
		expect(
			named.some((outcome) =>
				outcome.name.endsWith('is described by the catalog as "memoryMail"'),
			),
		).toBe(true);

		const mismatch = await outcomesOf((runner) =>
			serviceContract(runner, {
				use: "memoryMail",
				create: builder("smtp"),
				cases: [],
			}),
		);
		const wrong = failed(mismatch)[0];
		expect(wrong?.name).toEndWith(
			'is described by the catalog as "memoryMail"',
		);
		expect(wrong?.error).toContain('"smtp"');

		const undescribed = await outcomesOf((runner) =>
			serviceContract(runner, {
				use: "memoryMail",
				create: memoryMailer,
				cases: [],
			}),
		);
		expect(failed(undescribed)[0]?.error).toContain("serviceFactoryOf");
	});

	it("works with a frozen service (#313)", async () => {
		const frozen = (): Mailer => Object.freeze(memoryMailer());
		const outcomes = await outcomesOf((runner) =>
			serviceContract(runner, { create: frozen, cases: MAIL_CASES }),
		);
		expect(failed(outcomes)).toEqual([]);

		const plain = (): Mailer =>
			Object.freeze({
				async send(to: string) {
					if (!to.includes("@")) throw new Error("bad address");
				},
				outbox: () => [],
			});
		const caught = await outcomesOf((runner) =>
			serviceContract(runner, { create: plain, cases: MAIL_CASES }),
		);
		expect(
			failed(caught).find((found) =>
				found.name.endsWith("refuses an address without @"),
			)?.error,
		).toContain('layer "service"');
	});

	it("sees a plain Error thrown by a service that is a function (#313)", async () => {
		type Geocode = (place: string) => Promise<{ lat: number }>;
		const geocoder = (): Geocode => async (place) => {
			if (place === "") throw new Error("empty place");
			return { lat: 1 };
		};
		const outcomes = await outcomesOf((runner) =>
			serviceContract(runner, {
				create: geocoder,
				cases: [
					{
						name: "refuses an empty place",
						async run(geocode, expect) {
							const error = await geocode("").catch((e: unknown) => e);
							expect(error === undefined).toBe(false);
						},
					},
				],
			}),
		);
		expect(
			failed(outcomes).find((found) =>
				found.name.endsWith("refuses an empty place"),
			)?.error,
		).toContain("empty place");
	});

	it("sees a plain Error thrown by a nested member (#313)", async () => {
		interface Client {
			readonly client: { send(to: string): void };
		}
		const nested = (): Client => ({
			client: {
				send(to) {
					if (!to.includes("@")) throw new Error("nested refusal");
				},
			},
		});
		const outcomes = await outcomesOf((runner) =>
			serviceContract(runner, {
				create: nested,
				cases: [
					{
						name: "refuses through its client",
						run(service, expect) {
							let thrown = false;
							try {
								service.client.send("nobody");
							} catch {
								thrown = true;
							}
							expect(thrown).toBe(true);
						},
					},
				],
			}),
		);
		expect(
			failed(outcomes).find((found) =>
				found.name.endsWith("refuses through its client"),
			)?.error,
		).toContain("nested refusal");
	});

	it("gives the layer message for a plain Error the case does not catch (#313)", async () => {
		const plain = (): Mailer => ({
			async send() {
				throw new Error("uncaught refusal");
			},
			outbox: () => [],
		});
		const outcomes = await outcomesOf((runner) =>
			serviceContract(runner, {
				create: plain,
				cases: [
					{
						name: "sends",
						run: (mailer) => mailer.send("ada@example.com"),
					},
				],
			}),
		);
		const error = failed(outcomes).find((found) =>
			found.name.endsWith("sends"),
		)?.error;
		expect(error).toContain('layer "service"');
		expect(error).toContain("uncaught refusal");
	});

	it("gives create the binding key as scope.name, not the suite name (#313)", async () => {
		const names: string[] = [];
		const create = (scope: ServiceScope) => {
			names.push(scope.name);
			return memoryMailer();
		};
		await outcomesOf((runner) =>
			serviceContract(runner, { name: "memoryMail suite", create, cases: [] }),
		);
		await outcomesOf((runner) =>
			serviceContract(runner, { key: "mail", create, cases: [] }),
		);
		expect(new Set(names)).toEqual(new Set(["service", "mail"]));
	});
});
