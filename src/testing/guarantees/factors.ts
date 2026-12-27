import { applicationOf } from "../../core/application/application";
import { stepOf, totpOf } from "../../core/auth/totp";
import { repositoryOf } from "../../core/repository/repository";
import type { IRepositoryProvider } from "../../core/repository/types/repository.interface";
import { commandOf } from "../../std/command";
import { type ManualClock, manualClock } from "../clock";
import { Effect, Factor, Keeper, Session } from "./entities";
import { markingHasher } from "./hasher";
import { testSecret } from "./secret";
import {
	found,
	meeting,
	refusedOnlyBy,
	same,
	succeeded,
	together,
} from "./support";
import type { Guarantee } from "./types";

const EMAIL = "ana@example.com";
const PASSWORD = "S3nha!antiga";
/** What a use that came second is told, and one past the wrong codes an account may give. */
const REFUSED = ["UseCaseInvalidCredentials", "UseCaseLimitReached"];
const CONFLICT = "RepositoryConcurrencyConflict";
/** Under the 10 codes an account may try. */
const USES = 8;
const LOGINS = 12;

const effectsOf = (provider: IRepositoryProvider) =>
	repositoryOf({ entity: Effect, provider, actions: ["create", "count"] });
const sessionsOf = (provider: IRepositoryProvider) =>
	repositoryOf({ entity: Session, provider, actions: ["create", "count"] });
const factorsOf = (provider: IRepositoryProvider) =>
	repositoryOf({ entity: Factor, provider, actions: ["findMany"] });

/** A process of an application that asks for a second factor. */
function vaultOf(provider: IRepositoryProvider, clock: ManualClock) {
	const Keepers = repositoryOf({
		entity: Keeper,
		actions: ["findById", "findByEmail", "create"],
	});
	const Factors = repositoryOf({
		entity: Factor,
		actions: ["findBySubject", "findByChallenge", "create", "update"],
	});
	const Sessions = repositoryOf({
		entity: Session,
		actions: ["create", "findById", "increment", "delete"],
	});
	const token = {
		secret: testSecret(),
		refresh: { expiresIn: 3600 },
	} as const;
	const signs = { token, sessions: Sessions, factors: Factors };
	const attempts = { max: 10, window: { minutes: 15 } } as const;
	const mine = {
		factors: Factors,
		attempts,
		owner: { key: "id", context: "userId" },
	} as const;
	const Vault = commandOf({
		name: "GuaranteeVault",
		useCases: (ctx) => ({
			register: ctx.register(Keepers),
			login: ctx.login(Keepers, signs),
			verify: ctx.loginVerify(Keepers, { ...signs, attempts }),
			start: ctx.totpStart(Keepers, { ...mine, issuer: "Guarantees" }),
			confirm: ctx.totpConfirm(Keepers, mine),
			codes: ctx.totpRecovery(Keepers, mine),
		}),
	});
	const app = applicationOf({
		name: "guarantee-vault",
		provider,
		entities: {
			GuaranteeKeeper: Keeper,
			GuaranteeFactor: Factor,
			GuaranteeSession: Session,
		},
		repositories: { Keepers, Factors, Sessions },
		commands: { GuaranteeVault: Vault },
		runtime: { clock, hasher: markingHasher },
	} as never);
	const { GuaranteeVault } = app.commands as unknown as {
		GuaranteeVault: {
			run(operation: string, input: unknown, call?: unknown): Promise<unknown>;
		};
	};
	const run = async <Answer>(
		operation: string,
		input: object,
		userId?: string,
	) =>
		(await GuaranteeVault.run(
			operation,
			input,
			userId === undefined ? undefined : { context: { userId } },
		)) as Answer;
	const currentPassword = PASSWORD;
	return {
		/** Makes the account and turns its second factor on. */
		enrol: async () => {
			const { item } = await run<{ item: { id: string } }>("register", {
				email: EMAIL,
				password: PASSWORD,
			});
			const { id } = item;
			const { secret } = await run<{ secret: string }>(
				"start",
				{ id, currentPassword },
				id,
			);
			const codeNow = () => totpOf(secret, stepOf(clock.now()));
			const { recoveryCodes } = await run<{ recoveryCodes: string[] }>(
				"confirm",
				{ id, code: await codeNow() },
				id,
			);
			// The code that confirmed it is used.
			clock.advance({ seconds: 30 });
			return { id, codeNow, recoveryCodes: [...recoveryCodes] };
		},
		/** The first step of a sign-in: it gives a challenge. */
		login: async () => {
			const { challenge } = await run<{ challenge?: string }>("login", {
				email: EMAIL,
				password: PASSWORD,
			});
			if (!challenge) throw new Error("No challenge was given.");
			return challenge;
		},
		verify: (challenge: string, code: string) =>
			run("verify", { challenge, code }),
		/** Asks for new recovery codes, which uses `code`. */
		useCode: (id: string, code: string) =>
			run("codes", { id, currentPassword, code }, id),
	};
}

/** Uses of a code that is read, compared with those used, and then marked. */
async function carelessUses(provider: IRepositoryProvider) {
	const meet = meeting(USES);
	const Effects = effectsOf(provider);
	await together(USES, async () => {
		const used = await Effects.count();
		await meet();
		if (used === 0) await Effects.create({ of: "used" });
	});
	same("uses accepted", await Effects.count(), 1);
}

const reading = found("GuaranteeFactor");

export const factorGuarantees: readonly Guarantee[] = [
	{
		id: "second-factor",
		states:
			"A code of a second factor, a recovery code and the challenge of a sign-in are used once each.",
		docs: "auth.md#a-second-factor",
		needs: ["versioning", "atomic"],
		checks: [
			...((["code", "recovery-code"] as const).map((id) => ({
				id,
				kind: "concurrency" as const,
				holds: `Of many calls at once with one ${id === "code" ? "code of the app" : "recovery code"}, one is accepted, the second factor changed once, and the code is refused afterwards.`,
				careless: "reads that the code is unused, accepts it, marks it",
				async run({ provider, crowd, careless }) {
					if (careless) return carelessUses(provider);
					const clock = manualClock("2027-01-01T09:00:00Z");
					const vault = vaultOf(provider, clock);
					const account = await vault.enrol();
					const code =
						id === "code"
							? await account.codeNow()
							: (account.recoveryCodes[0] as string);
					const versions = async () =>
						(await factorsOf(provider).findMany()).map(
							({ version }) => version as number,
						);
					const [before = 0] = await versions();
					const over = crowd(reading, { callers: USES });
					const vaults = [vaultOf(over, clock), vaultOf(over, clock)] as const;
					const results = await together(USES, async (n) => {
						await vaults[n % 2 === 0 ? 0 : 1].useCode(account.id, code);
						await effectsOf(provider).create({ of: "used" });
					});
					refusedOnlyBy(results, ...REFUSED);
					same("uses accepted", await effectsOf(provider).count(), 1);
					same("changes stored", await versions(), [before + 1]);
					const [again] = await together(1, () =>
						vault.useCode(account.id, code),
					);
					same("a use afterwards", again?.status, "rejected");
				},
			})) satisfies Guarantee["checks"]),
			{
				id: "challenge",
				kind: "concurrency",
				holds:
					"Of many calls at once with one challenge, each with a code of its own, one opens a session, and the challenge opens no other afterwards.",
				careless: "reads that the challenge is unused, opens the session",
				async run({ provider, crowd, careless }) {
					if (careless) return carelessUses(provider);
					const clock = manualClock("2027-01-01T09:00:00Z");
					const vault = vaultOf(provider, clock);
					const { recoveryCodes, codeNow } = await vault.enrol();
					const challenge = await vault.login();
					const over = crowd(reading, { callers: USES });
					const vaults = [vaultOf(over, clock), vaultOf(over, clock)] as const;
					const results = await together(USES, (n) =>
						vaults[n % 2 === 0 ? 0 : 1].verify(
							challenge,
							recoveryCodes[n] as string,
						),
					);
					refusedOnlyBy(results, ...REFUSED);
					same("sessions", await sessionsOf(provider).count(), 1);
					const code = await codeNow();
					refusedOnlyBy(
						await together(1, () => vault.verify(challenge, code)),
						...REFUSED,
					);
					same("sessions afterwards", await sessionsOf(provider).count(), 1);
				},
			},
			{
				id: "logins",
				kind: "concurrency",
				holds:
					"Of twelve sign-ins at once with the right password, each gets a challenge or a conflict it may repeat, and one challenge alone, the last stored, opens a session.",
				careless: "keeps every challenge it gave",
				async run({ provider, crowd, careless }) {
					if (careless) {
						await together(LOGINS, () =>
							sessionsOf(provider).create({
								subject: EMAIL,
								generation: 0,
							} as never),
						);
						same("sessions", await sessionsOf(provider).count(), 1);
						return;
					}
					const clock = manualClock("2027-01-01T09:00:00Z");
					const vault = vaultOf(provider, clock);
					const { codeNow } = await vault.enrol();
					const over = vaultOf(crowd(reading, { callers: LOGINS }), clock);
					const results = await together(LOGINS, () => over.login());
					refusedOnlyBy(results, CONFLICT);
					const given = succeeded(
						results.filter(({ status }) => status === "fulfilled"),
					);
					const code = await codeNow();
					for (const challenge of given) {
						const [used] = await together(1, () =>
							vault.verify(challenge, code),
						);
						if (used) refusedOnlyBy([used], ...REFUSED);
					}
					same("sessions", await sessionsOf(provider).count(), 1);
				},
			},
		],
	},
];
