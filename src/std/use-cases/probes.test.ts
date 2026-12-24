import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { pingProvider } from "../../core/application/start";
import type { IRepositoryProvider } from "../../core/repository/types/repository.interface";
import {
	applicationOf,
	blueprintOf,
	commandOf,
	entityOf,
	healthCheckOf,
	inMemoryProvider,
	outputOf,
	providerFrom,
	providersOf,
	readinessCheckOf,
	repositoryOf,
	resetApplication,
	useCaseOf,
} from "../../index";

afterEach(() => resetApplication());

class Note extends entityOf(blueprintOf((ctx) => ({ name: ctx.string }))) {}
const Health = healthCheckOf({ name: "Health" });
const Ready = readinessCheckOf({ name: "Ready", timeoutMs: 50 });
const Probes = commandOf({
	name: "Probes",
	useCases: { health: Health, ready: Ready },
});
const Api = outputOf({
	name: "Api",
	commands: [Probes],
	access: { required: true },
});

const SECRET = "postgres://admin:hunter2@10.0.0.7:5432/app";

const pinging = (ping: () => Promise<void>): IRepositoryProvider => {
	const base = inMemoryProvider();
	return { ...base, ping } as IRepositoryProvider;
};

function appOf(providers: Record<string, () => Promise<void>>, name = "App") {
	const [main, ...rest] = Object.entries(providers);
	const storage = providersOf(
		Object.fromEntries(
			[main, ...rest].map((entry) => {
				const [key, ping] = entry as [string, () => Promise<void>];
				return [key, pinging(ping)];
			}),
		),
	);
	return applicationOf({
		name,
		providers: storage,
		provider: storage[(main as [string, unknown])[0]],
		repositories: {
			Notes: repositoryOf({ entity: Note, actions: ["count"] }),
		},
		entities: { Note },
		useCases: { Health, Ready },
		commands: { Probes },
		outputs: { Api },
	});
}

const call = async (app: ReturnType<typeof appOf>, id: string) => {
	const { chosenStatusOf } = await import("../../core/use-case/status");
	const operation = app.outputs.Api?.operations.find((op) => op.id === id);
	const value = await operation?.invoke({}, {});
	return {
		status: chosenStatusOf(value) ?? 200,
		body: JSON.parse(JSON.stringify(value)),
	};
};

describe("health and readiness", () => {
	test("GET /health and /ready are public, so access.required refuses neither (#680)", () => {
		expect(
			Api.operations.map((op) => [op.route?.method, op.route?.path]),
		).toEqual([
			["get", "/health"],
			["get", "/ready"],
		]);
	});

	test("health answers that the process is up without asking a provider (#680)", async () => {
		let asked = 0;
		const app = appOf({
			main: async () => {
				asked++;
				throw new Error(SECRET);
			},
		});
		await app.start();
		expect(await call(app, "Probes.health")).toEqual({
			status: 200,
			body: { status: "ok" },
		});
		expect(asked).toBe(0);
		await app.stop();
	});

	test("ready answers 200 when every provider answers (#680)", async () => {
		const app = appOf({ main: async () => {}, audit: async () => {} });
		await app.start();
		expect(await call(app, "Probes.ready")).toEqual({
			status: 200,
			body: { status: "ready", failed: [] },
		});
		await app.stop();
	});

	test("ready answers 503 with the name of the provider that failed, never its error (#680)", async () => {
		const app = appOf({
			main: async () => {},
			audit: async () => {
				throw new Error(SECRET);
			},
		});
		await app.start();
		const answer = await call(app, "Probes.ready");
		expect(answer).toEqual({
			status: 503,
			body: { status: "unavailable", failed: ["audit"] },
		});
		expect(JSON.stringify(answer)).not.toContain("hunter2");
		await app.stop();
	});

	test("a provider that hangs does not hang ready, and concurrent checks ask it once (#680)", async () => {
		let asked = 0;
		const app = appOf({
			main: () => {
				asked++;
				return new Promise<void>(() => {});
			},
		});
		await app.start();
		const answers = await Promise.all([
			call(app, "Probes.ready"),
			call(app, "Probes.ready"),
		]);
		for (const answer of answers) {
			expect(answer).toEqual({
				status: 503,
				body: { status: "unavailable", failed: ["main"] },
			});
		}
		expect(asked).toBe(1);
		await app.stop();
	});

	test("a ping that never settles is not asked again by later checks (#680)", async () => {
		let asked = 0;
		const app = appOf({
			main: () => {
				asked++;
				return new Promise<void>(() => {});
			},
		});
		await app.start();
		expect((await call(app, "Probes.ready")).status).toBe(503);
		// Past the time the result of a check is kept.
		await Bun.sleep(1100);
		expect((await call(app, "Probes.ready")).status).toBe(503);
		expect(asked).toBe(1);
		await app.stop();
	});

	test("checks within a second share one result (#680)", async () => {
		let asked = 0;
		const app = appOf({
			main: async () => {
				asked++;
			},
		});
		await app.start();
		await call(app, "Probes.ready");
		await call(app, "Probes.ready");
		expect(asked).toBe(1);
		await Bun.sleep(1100);
		await call(app, "Probes.ready");
		expect(asked).toBe(2);
		await app.stop();
	});

	test("ready answers 503 before start and after stop (#680)", async () => {
		const app = appOf({ main: async () => {} });
		expect((await call(app, "Probes.ready")).status).toBe(503);
		await app.start();
		await app.stop();
		expect(await call(app, "Probes.ready")).toEqual({
			status: 503,
			body: { status: "unavailable", failed: ["application"] },
		});
	});

	test("ready asks the provider a factory makes and one a repository declares (#680)", async () => {
		const own = pinging(async () => {
			throw new Error("down");
		});
		const Ready2 = readinessCheckOf({ name: "Ready" });
		const Only = commandOf({ name: "Probes", useCases: { ready: Ready2 } });
		const app = applicationOf({
			name: "Own",
			provider: providerFrom(() => pinging(async () => {})),
			entities: { Note },
			repositories: {
				Notes: repositoryOf({
					entity: Note,
					actions: ["count"],
					provider: own,
				}),
			},
			useCases: { Ready: Ready2 },
			commands: { Probes: Only },
		});
		await app.start();
		const Bound = app.useCases.Ready;
		const value = await new Bound({} as never).execute();
		expect(JSON.parse(JSON.stringify(value))).toEqual({
			status: "unavailable",
			failed: ["Notes"],
		});
		await app.stop();
	});

	test("ready reached as a dependency asks the providers too (#680)", async () => {
		const Inner = readinessCheckOf({ name: "Inner" });
		class Outer extends useCaseOf({
			name: "Outer",
			blueprint: blueprintOf(() => ({})),
			response: blueprintOf((ctx) => ({ status: ctx.string })),
			dependencies: { inner: Inner },
		}) {
			override async execute() {
				const answer = await this.dependencies.inner({});
				return { status: answer.status };
			}
		}
		const app = applicationOf({
			name: "Nested",
			provider: pinging(async () => {}),
			useCases: { Inner, Outer },
		});
		await app.start();
		const value = await new app.useCases.Outer({} as never).execute();
		expect(value).toMatchObject({ status: "ready" });
		await app.stop();
	});

	test("an option a probe does not take is refused (#680)", () => {
		expect(() => readinessCheckOf({ timeoutMs: 0 })).toThrow();
		expect(() => healthCheckOf({ limits: [] } as never)).toThrow();
	});
});

describe("a ping that never settles", () => {
	test("is abandoned after 30 s, and one new ping is sent (#680)", async () => {
		const settle: (() => void)[] = [];
		const provider = {
			ping: () => new Promise<void>((resolve) => settle.push(resolve)),
		} as unknown as IRepositoryProvider;
		// Elapsed time, which `configure({ clock })` must not freeze.
		let now = 0;
		const clock = spyOn(performance, "now").mockImplementation(() => now);
		const at = (seconds: number) => {
			now = seconds * 1000;
		};
		try {
			at(0);
			expect(await pingProvider(provider, 1)).toBe(false);
			at(29);
			expect(await pingProvider(provider, 1)).toBe(false);
			expect(settle).toHaveLength(1);
			at(30);
			const second = pingProvider(provider, 1000);
			expect(settle).toHaveLength(2);
			// The abandoned one settles late and leaves the new one alone.
			settle[0]?.();
			await Bun.sleep(1);
			const third = pingProvider(provider, 1000);
			expect(settle).toHaveLength(2);
			settle[1]?.();
			expect(await Promise.all([second, third])).toEqual([true, true]);
		} finally {
			clock.mockRestore();
		}
	});
});
