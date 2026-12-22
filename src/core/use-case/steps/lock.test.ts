import { describe, expect, test } from "bun:test";
import {
	applicationOf,
	blueprintOf,
	commandOf,
	ExceptionLayers,
	entityOf,
	exceptionOf,
	InvalidApplicationDeclaration,
	InvalidCommandDeclaration,
	InvalidRepositoryDeclaration,
	InvalidRepositoryQuery,
	inMemoryProvider,
	providerFrom,
	repositoryOf,
	useCaseOf,
} from "../../../index";
import { spyProvider } from "../../../testing";
import type { IRepositoryProvider } from "../../repository/types/repository.interface";
import { invalidStep, RUNNERS, usersRepository } from "./steps.fixtures";

const LimitReached = exceptionOf({
	layer: ExceptionLayers.UseCase,
	name: "LimitReached",
	message: "The limit was reached.",
});

class Owner extends entityOf(
	blueprintOf((ctx) => ({ tenantId: ctx.string, email: ctx.string })),
	{ name: "Owner", unique: ["email"] },
) {}
class Space extends entityOf(
	blueprintOf((ctx) => ({ ownerId: ctx.string })),
	{
		name: "Space",
	},
) {}

/** The memory, without the capability. */
const unlocked = (): IRepositoryProvider => {
	const provider = inMemoryProvider();
	const { locks: _locks, ...capabilities } = provider.capabilities ?? {};
	return {
		...provider,
		capabilities,
		transaction: (run) =>
			(provider.transaction as NonNullable<typeof provider.transaction>)((tx) =>
				run({ ...tx, capabilities }),
			),
	};
};

const setup = (provider?: IRepositoryProvider) => {
	const over = provider === undefined ? {} : { provider };
	const Owners = repositoryOf({
		entity: Owner,
		actions: ["findById", "findByEmail", "findManyByTenantId", "create"],
		...over,
	});
	const Spaces = repositoryOf({
		entity: Space,
		actions: ["create", "count"],
		...over,
	});
	return { Owners, Spaces };
};

const held = [
	{ find: "owners.findById", args: ["$input.id"], lock: true, as: "owner" },
	{ ensure: "exists", value: "$owner", error: LimitReached },
	{
		find: "spaces.count",
		args: [{ where: { ownerId: "$owner.id" } }],
		as: "used",
	},
	{ ensure: "lessThan", value: "$used", other: 3, error: LimitReached },
	{ build: Space, values: { ownerId: "$owner.id" }, as: "space" },
	{ create: "spaces", value: "$space" },
	{ return: {} },
];

const reason = (run: () => unknown): string => {
	try {
		run();
	} catch (error) {
		return (error as Error).message;
	}
	return "nothing thrown";
};

describe.each(RUNNERS)("lock, on %s", (_, { stepsCase }) => {
	const addSpace = (repositories: ReturnType<typeof setup>) =>
		stepsCase({
			name: "AddSpace",
			blueprint: blueprintOf((ctx) => ({ id: ctx.string })),
			errors: [LimitReached],
			dependencies: {
				owners: repositories.Owners,
				spaces: repositories.Spaces,
			},
			steps: held,
		} as never) as never;

	test("a find with lock gives the row, and asks the provider to hold it (#606)", async () => {
		const spy = spyProvider(inMemoryProvider());
		const repositories = setup(spy);
		const owner = await repositories.Owners.create({
			tenantId: "a",
			email: "a@example.com",
		});
		const Adding = commandOf({
			name: "Adding",
			transaction: true,
			useCases: { add: addSpace(repositories) },
		});
		const calls = await Promise.allSettled(
			Array.from({ length: 6 }, () =>
				Adding.run("add" as never, { id: owner.id } as never, {} as never),
			),
		);
		expect(calls.filter(({ status }) => status === "fulfilled")).toHaveLength(
			3,
		);
		expect(await repositories.Spaces.count()).toBe(3);
		expect(spy.calls("Owner", "findOne")[0]?.args[0]).toMatchObject({
			where: { id: owner.id },
			lock: true,
		});
	});

	test("only true, on findBy<Key>, over a provider that can (#606)", () => {
		const declare = (step: object, provider?: IRepositoryProvider) => () =>
			stepsCase({
				dependencies: { owners: setup(provider).Owners },
				steps: [step, { return: {} }],
			} as never);
		const args = ["$input.email"];
		for (const step of [
			{ find: "owners.findManyByTenantId", args, lock: true },
			{ find: "owners.findByEmail", args, lock: false },
			{ find: "owners.findByEmail", args, lock: "$input.email" },
		]) {
			expect(invalidStep(declare(step)).code).toBe("invalid_lock");
		}
		const locked = { find: "owners.findByEmail", args, lock: true };
		expect(declare(locked)).not.toThrow();
		expect(invalidStep(declare(locked, unlocked())).code).toBe("invalid_lock");
		expect(
			invalidStep(() =>
				stepsCase({
					dependencies: { users: usersRepository() },
					steps: [
						{ create: "users", value: "$input", lock: true },
						{ return: {} },
					],
				} as never),
			).code,
		).toBe("invalid_step");
	});

	test("a command without a transaction is refused, also through a use case it calls (#606)", () => {
		const Add = addSpace(setup());
		class Outer extends useCaseOf({
			name: "Outer",
			blueprint: blueprintOf((ctx) => ({ id: ctx.string })),
			response: blueprintOf(() => ({})),
			dependencies: { add: Add },
		}) {
			override async execute() {
				return {};
			}
		}
		for (const useCase of [Add, Outer]) {
			const declare = (transaction: boolean) => () =>
				commandOf({ name: "Adding", transaction, useCases: { add: useCase } });
			expect(declare(false)).toThrow(InvalidCommandDeclaration);
			expect(reason(declare(false))).toContain('"owners.findById" in AddSpace');
			expect(declare(true)).not.toThrow();
		}
	});

	test("an application checks the provider it binds, and the one it makes on start (#606)", async () => {
		const { Owners, Spaces } = setup();
		const AddSpace = addSpace({ Owners, Spaces });
		const Adding = commandOf({
			name: "Adding",
			transaction: true,
			useCases: { add: AddSpace },
		});
		const declare = (provider: unknown) =>
			applicationOf({
				name: "spaces",
				entities: { Owner, Space },
				repositories: { Owners, Spaces },
				useCases: { AddSpace },
				exceptions: { LimitReached },
				commands: { Adding },
				provider: provider as IRepositoryProvider,
			} as never) as unknown as {
				start(): Promise<void>;
				stop(): Promise<void>;
			};
		expect(() => declare(inMemoryProvider())).not.toThrow();
		expect(reason(() => declare(unlocked()))).toContain("capabilities.locks");

		const made = (provider: IRepositoryProvider) =>
			declare(providerFrom([], () => provider));
		const works = made(inMemoryProvider());
		await works.start();
		await works.stop();
		const refused = made(unlocked()).start();
		await expect(refused).rejects.toThrow(InvalidApplicationDeclaration);
		await expect(refused).rejects.toThrow("capabilities.locks");
	});
});

describe("lock in code", () => {
	const useCase = (
		repositories: ReturnType<typeof setup>,
		options: unknown = { lock: true },
	) =>
		class Read extends useCaseOf({
			name: "Read",
			blueprint: blueprintOf((ctx) => ({ email: ctx.string })),
			response: blueprintOf((ctx) => ({ id: ctx.optional.string })),
			dependencies: { owners: repositories.Owners },
		}) {
			override async execute({ owners = this.dependencies.owners } = {}) {
				const owner = await owners.findByEmail(
					this.input.email,
					options as { lock: true },
				);
				return { id: owner?.id };
			}
		};
	const input = { email: "a@example.com" };
	const run = (
		repositories: ReturnType<typeof setup>,
		transaction: boolean,
		options?: unknown,
	) =>
		commandOf({
			name: "Reading",
			transaction,
			useCases: { read: useCase(repositories, options) },
		}).run("read", input);

	test("reads in a transaction, and is refused outside one when it runs (#606)", async () => {
		const repositories = setup();
		const { id } = await repositories.Owners.create({
			tenantId: "a",
			...input,
		});
		expect(await run(repositories, true)).toEqual({ id });
		const outside = run(repositories, false);
		await expect(outside).rejects.toThrow(InvalidRepositoryQuery);
		await expect(outside).rejects.toThrow("transaction: true");
		await expect(
			repositories.Owners.findById(id, { lock: true }),
		).rejects.toThrow(InvalidRepositoryQuery);
	});

	test("a provider without the capability refuses instead of ignoring it (#606)", async () => {
		const refused = run(setup(unlocked()), true);
		await expect(refused).rejects.toThrow(InvalidRepositoryDeclaration);
		await expect(refused).rejects.toThrow("capabilities.locks");
	});

	test("takes no other option, and ignores the index of a map (#606)", async () => {
		const repositories = setup();
		for (const options of [{ lok: true }, { lock: "yes" }, true, []]) {
			await expect(run(repositories, true, options)).rejects.toThrow(
				"takes { lock: true }",
			);
		}
		expect(await run(repositories, false, { lock: false })).toEqual({});
		expect(await run(repositories, false, 0)).toEqual({});
	});

	test("a scoped repository locks no row of another tenant (#606)", async () => {
		const spy = spyProvider(inMemoryProvider());
		const Owners = repositoryOf({
			entity: Owner,
			provider: spy,
			actions: ["create", "findById"],
			scope: { key: "tenantId", context: "tenantId" },
		});
		class Hold extends useCaseOf({
			name: "Hold",
			blueprint: blueprintOf((ctx) => ({ id: ctx.optional.string })),
			context: blueprintOf((ctx) => ({ tenantId: ctx.string })),
			response: blueprintOf((ctx) => ({ id: ctx.optional.string })),
			dependencies: { owners: Owners },
		}) {
			override async execute({ owners = this.dependencies.owners } = {}) {
				const { id } = this.input;
				const owner =
					id === undefined
						? await owners.create({ email: "a@example.com" })
						: await owners.findById(id, { lock: true });
				return { id: owner?.id };
			}
		}
		const Holding = commandOf({
			name: "Holding",
			transaction: true,
			context: blueprintOf((ctx) => ({ tenantId: ctx.string })),
			useCases: { hold: Hold },
		});
		const as = (tenantId: string) => ({ context: { tenantId } });
		const { id } = await Holding.run("hold", {}, as("a"));
		expect(await Holding.run("hold", { id }, as("a"))).toEqual({ id });
		expect(await Holding.run("hold", { id }, as("b"))).toEqual({});
		expect(spy.calls("Owner", "findOne").at(-1)?.args[0]).toMatchObject({
			where: { id, tenantId: "b" },
			lock: true,
		});
	});
});
