import { afterEach, describe, expect, test } from "bun:test";
import {
	blueprintOf,
	commandOf,
	entityOf,
	inMemoryProvider,
	repositoryOf,
} from "../../index";
import { configure, currentHasher, resetRuntime } from "../runtime";

const named = { env: "AFORA_DELETED_ACCOUNT_TEST_SECRET" } as const;
process.env[named.env] = "a-secret-of-at-least-thirty-two-characters";
const token = { secret: named, refresh: { expiresIn: 3600 } } as const;
const password = "Victim@123";
const email = "ana@x.dev";

/** The name and message of what a call answers, `undefined` when it succeeds. */
const answerOf = (promise: Promise<unknown>) =>
	promise.then(
		() => undefined,
		({ name, message }: Error) => ({ name, message }),
	);

describe("SEC-107: a deleted account does not sign in", () => {
	afterEach(() => resetRuntime());

	class User extends entityOf(
		blueprintOf((ctx) => ({ name: ctx.optional.string })),
		{ name: "User", plugins: (ctx) => [ctx.authenticatable] },
	) {}

	/** `Users` says nothing of the deletion; `Admin`, over the same rows, keeps them. */
	async function accounts() {
		const provider = inMemoryProvider();
		const Admin = repositoryOf({
			entity: User,
			provider,
			actions: ["create", "delete"],
			deletion: "soft",
		});
		const Users = repositoryOf({
			entity: User,
			provider,
			actions: ["findByEmail", "findById"],
		});
		const Access = commandOf({
			name: "Access",
			useCases: (ctx) => ({
				login: ctx.login(Users, { token }),
				refresh: ctx.refresh(Users, { token }),
			}),
		});
		const { id } = await Admin.create(
			new User({ email, password: await currentHasher().hash(password) }),
		);
		return { Admin, Access, id };
	}

	test("SEC-107: login answers as for an unknown email, at the same cost", async () => {
		const { Admin, Access, id } = await accounts();
		expect(await answerOf(Access.run("login", { email, password }))).toBe(
			undefined,
		);
		await Admin.delete(id);
		const real = currentHasher();
		let verified = 0;
		configure({
			hasher: {
				hash: (plain) => real.hash(plain),
				verify: (plain, hash) => {
					verified++;
					return real.verify(plain, hash);
				},
			},
		});
		const unknown = await answerOf(
			Access.run("login", { email: "nobody@x.dev", password }),
		);
		expect([unknown?.name, verified]).toEqual(["UseCaseInvalidCredentials", 1]);
		const deleted = await answerOf(Access.run("login", { email, password }));
		expect([deleted, verified]).toEqual([unknown, 2]);
	});

	test("SEC-107: refresh refuses the tokens it had", async () => {
		const { Admin, Access, id } = await accounts();
		const { refreshToken } = await Access.run("login", { email, password });
		expect(await answerOf(Access.run("refresh", { refreshToken }))).toBe(
			undefined,
		);
		await Admin.delete(id);
		expect(
			(await answerOf(Access.run("refresh", { refreshToken })))?.name,
		).toBe("UseCaseInvalidCredentials");
	});

	test("SEC-107: a refresh token used again still ends its session", async () => {
		class Device extends entityOf(
			blueprintOf(() => ({})),
			{ name: "Device", plugins: (ctx) => [ctx.session] },
		) {}
		const provider = inMemoryProvider();
		const Admin = repositoryOf({
			entity: User,
			provider,
			actions: ["create", "delete"],
			deletion: "soft",
		});
		const Users = repositoryOf({
			entity: User,
			provider,
			actions: ["findByEmail", "findById"],
		});
		const Devices = repositoryOf({
			entity: Device,
			provider,
			actions: ["create", "findById", "findMany", "increment", "delete"],
		});
		const Access = commandOf({
			name: "Access",
			useCases: (ctx) => ({
				login: ctx.login(Users, { token, sessions: Devices }),
				refresh: ctx.refresh(Users, { token, sessions: Devices }),
			}),
		});
		const { id } = await Admin.create(
			new User({ email, password: await currentHasher().hash(password) }),
		);
		const first = await Access.run("login", { email, password });
		const second = await Access.run("refresh", {
			refreshToken: first.refreshToken,
		});
		await Admin.delete(id);
		const refused = async (refreshToken: string) =>
			(await answerOf(Access.run("refresh", { refreshToken })))?.name;
		expect(await refused(second.refreshToken)).toBe(
			"UseCaseInvalidCredentials",
		);
		expect(await Devices.findMany()).toHaveLength(1);
		expect(await refused(first.refreshToken)).toBe("UseCaseInvalidCredentials");
		expect(await Devices.findMany()).toHaveLength(0);
	});
});
