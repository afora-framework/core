import { afterEach, describe, expect, setSystemTime, test } from "bun:test";
import { jwtOf } from "../../adapters";
import {
	blueprintOf,
	commandOf,
	entityOf,
	inMemoryProvider,
	Key,
	repositoryOf,
} from "../../index";

const secret = { env: "AFORA_ACCOUNT_REUSE_TEST_SECRET" } as const;
process.env[secret.env] = "a-secret-of-at-least-thirty-two-characters";
const token = { secret, refresh: { expiresIn: 86_400 } } as const;
const START = Date.parse("2027-01-01T09:00:00Z");
const REFUSED = { name: "UseCaseInvalidCredentials" };

describe("an account made with the id of a deleted one", () => {
	afterEach(() => {
		setSystemTime();
	});

	function build() {
		setSystemTime(START);
		class Account extends entityOf(
			blueprintOf(() => ({})),
			{ name: "Account", id: Key, plugins: (ctx) => [ctx.authenticatable] },
		) {}
		const Accounts = repositoryOf({
			entity: Account,
			provider: inMemoryProvider(),
			actions: ["findById", "findByEmail", "create", "delete"],
		});
		const Auth = commandOf({
			name: "Auth",
			useCases: (ctx) => ({
				register: ctx.register(Accounts),
				login: ctx.login(Accounts, { token }),
				refresh: ctx.refresh(Accounts, { token }),
				leave: ctx.delete(Accounts),
			}),
		});
		const signUp = async (email: string) => {
			const password = "S3nha!forte";
			await Auth.run("register", { id: "ana", email, password });
			const { refreshToken } = await Auth.run("login", { email, password });
			return refreshToken as string;
		};
		return { Auth, signUp };
	}

	test("SEC-113: a refresh token is of the account it was given to", async () => {
		const { Auth, signUp } = build();
		const first = await signUp("ana@x.dev");
		const { refreshToken } = await Auth.run("refresh", { refreshToken: first });
		setSystemTime(START + 60_000);
		await Auth.run("leave", { id: "ana" });
		const next = await signUp("other@x.dev");
		await expect(Auth.run("refresh", { refreshToken })).rejects.toMatchObject(
			REFUSED,
		);
		await Auth.run("refresh", { refreshToken: next });
	});

	test("SEC-113: a refresh token that does not say its account is of none created after it", async () => {
		const { Auth, signUp } = build();
		await signUp("ana@x.dev");
		const refreshToken = await jwtOf({
			secret: process.env[secret.env] as string,
		}).sign({ subject: "ana" }, { expiresIn: 86_400, use: "refresh:Account" });
		// Its own account goes on, with tokens that say it.
		const next = await Auth.run("refresh", { refreshToken });
		await Auth.run("refresh", { refreshToken: next.refreshToken });
		setSystemTime(START + 60_000);
		await Auth.run("leave", { id: "ana" });
		await signUp("other@x.dev");
		for (const token of [refreshToken, next.refreshToken]) {
			await expect(
				Auth.run("refresh", { refreshToken: token }),
			).rejects.toMatchObject(REFUSED);
		}
	});

	test.each([
		// The account, the time its token says, and whether they are one.
		[0, 700, true],
		[0, 1000, false],
		[120, 123, true],
		[123, 120, true],
		[123, 135, false],
		[100, 187, true],
	])(
		"SEC-113: a store may keep a time in steps (%p ms, %p ms: %p)",
		async (kept, said, same) => {
			const { Auth, signUp } = build();
			const start = START;
			setSystemTime(start + kept);
			await signUp("ana@x.dev");
			const refreshToken = await jwtOf({
				secret: process.env[secret.env] as string,
			}).sign(
				{ subject: "ana", claims: { since: start + said } },
				{ expiresIn: 3600, use: "refresh:Account" },
			);
			const answer = Auth.run("refresh", { refreshToken });
			if (same) await answer;
			else await expect(answer).rejects.toMatchObject(REFUSED);
		},
	);
});
