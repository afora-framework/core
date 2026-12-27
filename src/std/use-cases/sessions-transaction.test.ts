import { describe, expect, test } from "bun:test";
import {
	applicationOf,
	blueprintOf,
	commandOf,
	entityOf,
	inMemoryProvider,
	repositoryOf,
} from "../../index";

const named = { env: "AFORA_SESSIONS_TRANSACTION_SECRET" } as const;
process.env[named.env] = "a-secret-of-at-least-thirty-two-characters";

const token = {
	secret: named,
	issuer: "blog",
	expiresIn: 60,
	refresh: { expiresIn: 3600 },
} as const;

const ana = { name: "Ana", email: "ana@x.dev", password: "S3nha!forte" };

class Member extends entityOf(
	blueprintOf((ctx) => ({ name: ctx.string })),
	{ plugins: (ctx) => [ctx.authenticatable] },
) {}
class Session extends entityOf(
	blueprintOf(() => ({})),
	{ plugins: (ctx) => [ctx.session] },
) {}

/** The sessions left after a refresh token is used twice, in a command with a transaction. */
async function left(settings: { extend?: boolean; app?: boolean } = {}) {
	const provider = inMemoryProvider();
	const Members = repositoryOf({
		entity: Member,
		provider,
		actions: ["findById", "findByEmail", "create"],
	});
	const Sessions = repositoryOf({
		entity: Session,
		provider,
		actions: ["create", "findById", "findMany", "increment", "delete"],
	});
	const Declared = commandOf({
		name: "Auth",
		transaction: true,
		useCases: (ctx) => {
			const Refresh = ctx.refresh(Members, { token, sessions: Sessions });
			return {
				register: ctx.register(Members, { as: "member" }),
				login: ctx.login(Members, { as: "member", token, sessions: Sessions }),
				refresh: settings.extend ? class Mine extends Refresh {} : Refresh,
			};
		},
	});
	const App = settings.app
		? applicationOf({
				name: "App",
				provider,
				entities: { Member, Session },
				repositories: { Members, Sessions },
				commands: { Auth: Declared },
			})
		: undefined;
	const Auth = (App?.commands.Auth ?? Declared) as typeof Declared;
	const Stored = (App?.repositories.Sessions ?? Sessions) as typeof Sessions;
	await Auth.run("register", ana);
	const { refreshToken } = await Auth.run("login", {
		email: ana.email,
		password: ana.password,
	});
	await Auth.run("refresh", { refreshToken });
	await expect(Auth.run("refresh", { refreshToken })).rejects.toMatchObject({
		name: "UseCaseInvalidCredentials",
	});
	return (await Stored.findMany()).length;
}

describe("a refresh with sessions in a command with a transaction", () => {
	test("ends the session of a refresh token used again, though it is refused", async () => {
		expect(await left()).toBe(0);
	});

	test("and in an application", async () => {
		expect(await left({ app: true })).toBe(0);
	});

	test("a class that extends refresh runs in the transaction, all of it", async () => {
		expect(await left({ extend: true })).toBe(1);
	});

	test("the provider of the transaction is still checked", () => {
		const Members = repositoryOf({
			entity: Member,
			provider: inMemoryProvider(),
			actions: ["findById"],
		});
		const Sessions = repositoryOf({
			entity: Session,
			provider: inMemoryProvider(),
			actions: ["create", "findById", "increment", "delete"],
		});
		const declare = () =>
			commandOf({
				name: "Auth",
				transaction: true,
				useCases: (ctx) => ({
					refresh: ctx.refresh(Members, { token, sessions: Sessions }),
				}),
			});
		expect(declare).toThrow(/share one provider/);
	});
});
