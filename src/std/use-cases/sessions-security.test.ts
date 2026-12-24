import { describe, expect, test } from "bun:test";
import {
	blueprintOf,
	commandOf,
	entityOf,
	inMemoryProvider,
	MASK,
	repositoryOf,
} from "../../index";

const named = { env: "AFORA_SESSIONS_SECURITY_SECRET" } as const;
process.env[named.env] = "a-secret-of-at-least-thirty-two-characters";

const token = {
	secret: named,
	issuer: "blog",
	expiresIn: 60,
	refresh: { expiresIn: 3600 },
} as const;

const ana = { name: "Ana", email: "ana@x.dev", password: "S3nha!forte" };

function build() {
	class Member extends entityOf(
		blueprintOf((ctx) => ({ name: ctx.string })),
		{
			plugins: (ctx) => [ctx.authenticatable],
		},
	) {}
	class Session extends entityOf(
		blueprintOf(() => ({})),
		{
			plugins: (ctx) => [ctx.session],
		},
	) {}
	const Members = repositoryOf({
		entity: Member,
		provider: inMemoryProvider(),
		actions: ["findById", "findByEmail", "create"],
	});
	const Sessions = repositoryOf({
		entity: Session,
		provider: inMemoryProvider(),
		actions: ["create", "findById", "increment", "delete"],
	});
	const Auth = commandOf({
		name: "Auth",
		useCases: (ctx) => ({
			register: ctx.register(Members, { as: "member" }),
			login: ctx.login(Members, { as: "member", token, sessions: Sessions }),
			refresh: ctx.refresh(Members, { token, sessions: Sessions }),
			// A refresh of the same entity and secret declared without sessions.
			legacyRefresh: ctx.refresh(Members, { token }),
			logout: ctx.logout(Members, { sessions: Sessions }),
		}),
	});
	return Auth;
}

const refusal = (promise: Promise<unknown>) =>
	promise.then(
		() => "accepted",
		(error: { readonly name: string }) => error.name,
	);

describe("sessions: a refresh without sessions (SEC-58)", () => {
	test("refuses a refresh token that names a session, so its one use cannot be skipped (SEC-58)", async () => {
		const Auth = build();
		await Auth.run("register", ana);
		const { refreshToken } = await Auth.run("login", {
			email: ana.email,
			password: ana.password,
		});
		expect(await refusal(Auth.run("legacyRefresh", { refreshToken }))).not.toBe(
			"accepted",
		);
		// The session itself is left as it was.
		expect(await refusal(Auth.run("refresh", { refreshToken }))).toBe(
			"accepted",
		);
	});

	test("refuses the token of a session ended by logout (SEC-58)", async () => {
		const Auth = build();
		await Auth.run("register", ana);
		const { refreshToken } = await Auth.run("login", {
			email: ana.email,
			password: ana.password,
		});
		await Auth.run("logout", { refreshToken });
		expect(await refusal(Auth.run("refresh", { refreshToken }))).not.toBe(
			"accepted",
		);
		expect(await refusal(Auth.run("legacyRefresh", { refreshToken }))).not.toBe(
			"accepted",
		);
	});
});

describe("sessions: a logout with nothing to verify by (SEC-59)", () => {
	test("throws UseCaseUnavailable rather than answering as if it ended the session (SEC-59)", async () => {
		class Member extends entityOf(
			blueprintOf((ctx) => ({ name: ctx.string })),
			{ plugins: (ctx) => [ctx.authenticatable] },
		) {}
		class Session extends entityOf(
			blueprintOf(() => ({})),
			{
				plugins: (ctx) => [ctx.session],
			},
		) {}
		const Members = repositoryOf({
			entity: Member,
			provider: inMemoryProvider(),
			actions: ["findById", "findByEmail", "create"],
		});
		const Sessions = repositoryOf({
			entity: Session,
			provider: inMemoryProvider(),
			actions: ["create", "findById", "increment", "delete"],
		});
		// A process that declares the logout but no login or refresh of it.
		const Auth = commandOf({
			name: "Auth",
			useCases: (ctx) => ({
				logout: ctx.logout(Members, { sessions: Sessions }),
			}),
		});
		expect(await refusal(Auth.run("logout", { refreshToken: "a.b.c" }))).toBe(
			"UseCaseUnavailable",
		);
	});
});

describe("SEC-109: the generation of a session is not an input", () => {
	function devices() {
		class Member extends entityOf(
			blueprintOf((ctx) => ({ name: ctx.string })),
			{ plugins: (ctx) => [ctx.authenticatable] },
		) {}
		class Device extends entityOf(
			blueprintOf((ctx) => ({ label: ctx.optional.string })),
			{
				name: "Device",
				versioned: true,
				change: ["label"],
				plugins: (ctx) => [ctx.session],
			},
		) {}
		const Members = repositoryOf({
			entity: Member,
			provider: inMemoryProvider(),
			actions: ["findById", "findByEmail", "create"],
		});
		const Devices = repositoryOf({
			entity: Device,
			provider: inMemoryProvider(),
			actions: [
				"create",
				"findById",
				"findMany",
				"increment",
				"delete",
				"update",
			],
		});
		const Auth = commandOf({
			name: "Auth",
			useCases: (ctx) => ({
				register: ctx.register(Members),
				login: ctx.login(Members, { token, sessions: Devices }),
				refresh: ctx.refresh(Members, { token, sessions: Devices }),
				rename: ctx.update(Devices, { name: "RenameDevice" }),
			}),
		});
		const signIn = async () => {
			await Auth.run("register", ana);
			const { refreshToken } = await Auth.run("login", {
				email: ana.email,
				password: ana.password,
			});
			const [device] = await Devices.findMany();
			if (!device) throw new Error("no session");
			return { refreshToken, device };
		};
		return { Auth, Device, Devices, signIn };
	}

	test("SEC-109: update refuses it, and a used refresh token stays used", async () => {
		const { Auth, Devices, signIn } = devices();
		const { refreshToken, device } = await signIn();
		await Auth.run("refresh", { refreshToken });
		const input = { id: device.id, generation: 0 };
		expect(await refusal(Auth.run("rename", input as never))).toBe(
			"InvalidUseCaseInput",
		);
		expect((await Devices.findById(device.id))?.generation).toBe(1);
		expect(await refusal(Auth.run("refresh", { refreshToken }))).toBe(
			"UseCaseInvalidCredentials",
		);
	});

	test("SEC-109: a response masks it, and the other keys still change", async () => {
		const { Auth, signIn } = devices();
		const { refreshToken, device } = await signIn();
		const { item } = await Auth.run("rename", { id: device.id, label: "tv" });
		expect(item.toJSON()).toMatchObject({ label: "tv", generation: MASK });
		expect(await refusal(Auth.run("refresh", { refreshToken }))).toBe(
			"accepted",
		);
	});

	test("SEC-109: a versioned session refuses a write of what a refresh changed since", async () => {
		const { Auth, Devices, signIn } = devices();
		const { refreshToken, device } = await signIn();
		await Auth.run("refresh", { refreshToken });
		device.change.label("tv");
		expect(await refusal(Devices.update(device))).toBe(
			"RepositoryConcurrencyConflict",
		);
	});
});
