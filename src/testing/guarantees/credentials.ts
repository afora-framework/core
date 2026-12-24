import { applicationOf } from "../../core/application/application";
import { repositoryOf } from "../../core/repository/repository";
import type { IRepositoryProvider } from "../../core/repository/types/repository.interface";
import type { PasswordHasher } from "../../core/runtime-scope";
import { serviceOf } from "../../core/use-case/service";
import { commandOf } from "../../std/command";
import { Delivery, deliveriesOf } from "../../std/delivery";
import { StdUseCases } from "../../std/use-cases/index";
import { Account, AccountLink, Effect, Session, User } from "./entities";
import { testSecret } from "./secret";
import {
	holds,
	interrupted,
	meeting,
	refusedOnlyBy,
	same,
	succeeded,
	together,
} from "./support";
import type { Guarantee } from "./types";

const EMAIL = "ana@example.com";
const NEW_EMAIL = "eva@example.com";
const OLD_PASSWORD = "S3nha!antiga";
const passwordOf = (caller: number) => `S3nha!nova-${caller}`;
const REFUSED = "UseCaseInvalidCredentials";
const CONFLICT = "RepositoryConcurrencyConflict";

/** The form of an argon2 hash, with the password in it: a real one would take most of the time of the run. */
const readable = (plain: string) =>
	["", "argon2id", "v=19", "m=8,t=1,p=1", "c2FsdHNhbHQ", btoa(plain)]
		.join("$")
		.replaceAll("=" + "=", "")
		.replace(/=$/, "");
const markingHasher: PasswordHasher = {
	hash: async (plain) => readable(plain),
	verify: async (plain, hash) => hash === readable(plain),
	verifySync: (plain, hash) => hash === readable(plain),
};

const Mail = serviceOf<{
	send(message: {
		readonly to: string;
		readonly text: string;
	}): Promise<unknown>;
}>("mail");

const usersOf = (provider: IRepositoryProvider) =>
	repositoryOf({
		entity: User,
		provider,
		actions: ["findMany", "findById", "update"],
	});
const effectsOf = (provider: IRepositoryProvider) =>
	repositoryOf({
		entity: Effect,
		provider,
		actions: ["create", "findMany", "count"],
	});
const accountsOf = (provider: IRepositoryProvider) =>
	repositoryOf({
		entity: Account,
		provider,
		actions: ["create", "findById", "update"],
	});

const sessionsOf = (provider: IRepositoryProvider) =>
	repositoryOf({ entity: Session, provider, actions: ["findMany"] });

/**
 * A process of an application whose accounts have a password and an email to
 * prove. With `ends: false` no session holds a token, and a change of password
 * ends none.
 */
function officeOf(provider: IRepositoryProvider, ends = true) {
	const attempts = {
		max: 10,
		window: { minutes: 15 },
		by: ["email", "context.address"],
	} as const;
	const token = {
		secret: testSecret(),
		refresh: { expiresIn: 3600 },
		versionFrom: "sessionVersion",
	} as const;
	const Users = repositoryOf({
		entity: User,
		actions: [
			"findById",
			"findByEmail",
			"create",
			"patch",
			"update",
			"increment",
		],
	});
	const Links = repositoryOf({
		entity: AccountLink,
		actions: ["findBySlot", "findByDigest", "create", "update"],
	});
	const Sessions = repositoryOf({
		entity: Session,
		actions: ["create", "findById", "findMany", "increment", "delete"],
	});
	const signs = ends ? { token, sessions: Sessions } : { token };
	const Deliveries = deliveriesOf();
	const url = "https://app.example/page";
	const std = StdUseCases.context;
	const SendReset = std.passwordResetSend(Users, {
		name: "GuaranteeSendReset",
		links: Links,
		mail: Mail,
		url,
	});
	const SendChange = std.emailVerifySend(Users, {
		name: "GuaranteeSendChange",
		links: Links,
		mail: Mail,
		url,
	});
	const Office = commandOf({
		name: "GuaranteeOffice",
		useCases: (ctx) => ({
			register: ctx.register(Users, {
				omit: ["emailVerifiedAt"],
				values: { sessionVersion: 0 },
			}),
			login: ctx.login(Users, signs),
			refresh: ctx.refresh(Users, signs),
			revokeAll: ctx.sessionRevokeAll(Sessions, {
				owner: { key: "subject", context: "userId" },
			}),
			changePassword: ctx.changePassword(
				Users,
				ends
					? {
							token: { versionFrom: "sessionVersion" },
							sessions: Sessions,
						}
					: {},
			),
			startReset: ctx.passwordResetStart(Users, { job: "sendReset", attempts }),
			finishReset: ctx.passwordResetFinish(Users, {
				links: Links,
				token,
				sessions: Sessions,
				job: "sendReset",
			}),
			changeEmail: ctx.changeEmail(Users, {
				job: "sendChange",
				attempts,
				owner: { key: "id", context: "userId" },
			}),
			finishEmail: ctx.emailVerifyFinish(Users, { links: Links }),
		}),
	});
	const sent: { readonly to: string; readonly text: string }[] = [];
	const app = applicationOf({
		name: "guarantee-office",
		provider,
		entities: {
			GuaranteeUser: User,
			GuaranteeAccountLink: AccountLink,
			GuaranteeSession: Session,
			Delivery,
		},
		repositories: { Users, Links, Sessions, Deliveries },
		useCases: {
			GuaranteeSendReset: SendReset,
			GuaranteeSendChange: SendChange,
		},
		commands: { GuaranteeOffice: Office },
		services: {
			mail: () => ({
				send: async (message: (typeof sent)[number]) => {
					sent.push(message);
				},
			}),
		},
		delivery: { repository: Deliveries },
		jobs: { sendReset: { run: SendReset }, sendChange: { run: SendChange } },
		runtime: { hasher: markingHasher },
	} as never);
	const { GuaranteeOffice } = app.commands as unknown as {
		GuaranteeOffice: {
			run(operation: string, input: unknown, call?: unknown): Promise<unknown>;
		};
	};
	const address = "203.0.113.1";
	const run = (
		operation: string,
		input: unknown,
		context: object = { address },
	) => GuaranteeOffice.run(operation, input, { context });
	const tokenOf = async (answer: Promise<unknown>) =>
		((await answer) as { readonly refreshToken: string }).refreshToken;
	/** The token of the last message sent to `to`, once the jobs ran. */
	const tokenTo = async (to: string) => {
		await app.deliveries.drain();
		const { text } = sent.findLast((message) => message.to === to) ?? {};
		const found = text?.match(/#token=([\w-]+)/)?.[1];
		if (!found) throw new Error(`No link was sent to ${to}.`);
		return found;
	};
	return {
		register: () => run("register", { email: EMAIL, password: OLD_PASSWORD }),
		askReset: async () => {
			await run("startReset", { email: EMAIL });
			return tokenTo(EMAIL);
		},
		reset: (link: string, password: string) =>
			run("finishReset", { token: link, password }),
		askEmail: async (id: string) => {
			const currentPassword = OLD_PASSWORD;
			const input = { id, currentPassword, email: NEW_EMAIL };
			await run("changeEmail", input, { address, userId: id });
			return tokenTo(NEW_EMAIL);
		},
		moveEmail: (link: string) => run("finishEmail", { token: link }),
		changePassword: (id: string, password: string) =>
			run("changePassword", { id, currentPassword: OLD_PASSWORD, password }),
		/** Both give a refresh token. */
		login: (password: string) =>
			tokenOf(run("login", { email: EMAIL, password })),
		refresh: (refreshToken: string) =>
			tokenOf(run("refresh", { refreshToken })),
		revokeAll: (userId: string) => run("revokeAll", {}, { userId }),
		/** Which of `passwords` open the account. */
		opening: async (passwords: readonly string[]) => {
			const results = await together(passwords.length, (n) =>
				run("login", { email: EMAIL, password: passwords[n] }),
			);
			refusedOnlyBy(results, REFUSED);
			return passwords.filter((_, n) => results[n]?.status === "fulfilled");
		},
	};
}

/** The session a refresh token names; `undefined` when it names none. */
const sessionIn = (refreshToken: string): string | undefined => {
	const [, payload = ""] = refreshToken.split(".");
	const text = atob(payload.replaceAll("-", "+").replaceAll("_", "/"));
	return (JSON.parse(text) as { sid?: string }).sid;
};

/** What the calls that ended well gave; a refusal of another name stops the check. */
const givenBy = (results: readonly PromiseSettledResult<string>[]) => {
	refusedOnlyBy(results, REFUSED);
	return results.flatMap((result) =>
		result.status === "fulfilled" ? [result.value] : [],
	);
};

async function storedUser(provider: IRepositoryProvider): Promise<User> {
	const [user, ...rest] = await usersOf(provider).findMany();
	if (!user || rest.length > 0) throw new Error("Expected one account.");
	return user;
}

/** A link kept in a row, that is read, then followed, then marked. */
async function carelessLink(provider: IRepositoryProvider) {
	const { id } = await accountsOf(provider).create({
		email: EMAIL,
		handle: "unused",
		balance: 0,
		pin: "0",
	});
	return async (
		over: IRepositoryProvider,
		caller: string,
		meet: () => Promise<void> = async () => {},
	) => {
		const link = await accountsOf(over).findById(id);
		await meet();
		if (link?.handle !== "unused") return;
		await effectsOf(over).create({ of: caller });
		link.change.handle("used");
		await accountsOf(over).update(link);
	};
}

/** What an update that read a row before stores over it, when nothing compares a version. */
async function carelessLateWrite(provider: IRepositoryProvider) {
	const Accounts = accountsOf(provider);
	const { id } = await Accounts.create({
		email: EMAIL,
		handle: "old",
		balance: 0,
		pin: "0",
	});
	const late = await Accounts.findById(id);
	const now = await Accounts.findById(id);
	now?.change.handle("new");
	await Accounts.update(now as Account);
	await Accounts.update(late as Account);
	return (await Accounts.findById(id))?.handle;
}

export const credentialGuarantees: readonly Guarantee[] = [
	{
		id: "password-reset",
		states:
			"A link to reset a password sets one password, once, and no write in progress undoes it.",
		docs: "auth.md#a-forgotten-password",
		needs: ["versioning", "atomic", "patch"],
		checks: [
			{
				id: "race",
				kind: "concurrency",
				holds:
					"Of many uses of one link at once, each with a password of its own, one is accepted, and its password alone opens the account.",
				careless: "reads that the link is unused, sets the password, marks it",
				async run({ provider, callers, careless }) {
					const passwords = Array.from({ length: callers }, (_, n) =>
						passwordOf(n),
					);
					if (careless) {
						const use = await carelessLink(provider);
						const meet = meeting(callers);
						await together(callers, (n) => use(provider, passwordOf(n), meet));
					} else {
						const offices = [officeOf(provider), officeOf(provider)] as const;
						await offices[0].register();
						const link = await offices[0].askReset();
						const results = await together(callers, async (n) => {
							const password = passwordOf(n);
							await offices[n % 2 === 0 ? 0 : 1].reset(link, password);
							await effectsOf(provider).create({ of: password });
						});
						refusedOnlyBy(results, REFUSED);
					}
					const accepted = (await effectsOf(provider).findMany()).map(
						({ of }) => of,
					);
					same("uses accepted", accepted.length, 1);
					const opening = await officeOf(provider).opening([
						OLD_PASSWORD,
						...passwords,
					]);
					same("passwords that open the account", opening, accepted);
				},
			},
			{
				id: "late-write",
				kind: "concurrency",
				holds:
					"An update that read the account before the reset is refused, and the new password stays.",
				careless: "stores the account it read, without a version",
				async run({ provider, careless }) {
					if (careless) {
						const stored = await carelessLateWrite(provider);
						same("password", stored, "new");
						return;
					}
					const office = officeOf(provider);
					await office.register();
					const link = await office.askReset();
					const read = await storedUser(provider);
					await office.reset(link, passwordOf(1));
					read.change.sessionVersion(7);
					const late = await together(1, () => usersOf(provider).update(read));
					refusedOnlyBy(late, CONFLICT);
					const opening = await office.opening([OLD_PASSWORD, passwordOf(1)]);
					same("passwords that open the account", opening, [passwordOf(1)]);
				},
			},
			{
				id: "stopped-halfway",
				kind: "failure",
				holds:
					"A process that stops once it used the link leaves the old password, and a link that sets nothing.",
				careless: "sets the password, then marks the link as used",
				async run({ provider, careless }) {
					if (careless) {
						const use = await carelessLink(provider);
						await interrupted(provider, { at: "after-commit" }, (over) =>
							use(over, "first"),
						);
						await use(provider, "second");
						const uses = await effectsOf(provider).count();
						holds(uses < 2, `passwords set: ${uses}.`);
						return;
					}
					const office = officeOf(provider);
					await office.register();
					const link = await office.askReset();
					await interrupted(
						provider,
						{
							at: "after-commit",
							on: ({ entity }) => entity === "GuaranteeAccountLink",
						},
						(over) => officeOf(over).reset(link, passwordOf(1)),
					);
					refusedOnlyBy(
						await together(1, () => office.reset(link, passwordOf(2))),
						REFUSED,
					);
					const opening = await office.opening([
						OLD_PASSWORD,
						passwordOf(1),
						passwordOf(2),
					]);
					same("passwords that open the account", opening, [OLD_PASSWORD]);
				},
			},
		],
	},
	{
		id: "email-change",
		states:
			"A link that proves a new email moves the account once, no write in progress undoes it, and a new password cancels it.",
		docs: "auth.md#a-verified-email",
		needs: ["versioning", "atomic", "patch"],
		checks: [
			{
				id: "race",
				kind: "concurrency",
				holds:
					"Of many uses of one link at once, one is accepted, and the account has the new email, verified.",
				careless: "reads that the link is unused, moves the account, marks it",
				async run({ provider, callers, careless }) {
					if (careless) {
						const use = await carelessLink(provider);
						const meet = meeting(callers);
						await together(callers, () => use(provider, NEW_EMAIL, meet));
					} else {
						const offices = [officeOf(provider), officeOf(provider)] as const;
						await offices[0].register();
						const { id } = await storedUser(provider);
						const link = await offices[0].askEmail(id);
						const results = await together(callers, async (n) => {
							await offices[n % 2 === 0 ? 0 : 1].moveEmail(link);
							await effectsOf(provider).create({ of: NEW_EMAIL });
						});
						refusedOnlyBy(results, REFUSED);
					}
					same("uses accepted", await effectsOf(provider).count(), 1);
					const { email, isEmailVerified } = await storedUser(provider);
					same("account", [email, isEmailVerified], [NEW_EMAIL, true]);
				},
			},
			{
				id: "late-write",
				kind: "concurrency",
				holds:
					"An update that read the account before the change is refused, and the new email stays.",
				careless: "stores the account it read, without a version",
				async run({ provider, careless }) {
					if (careless) {
						const stored = await carelessLateWrite(provider);
						same("email", stored, "new");
						return;
					}
					const office = officeOf(provider);
					await office.register();
					const read = await storedUser(provider);
					await office.moveEmail(await office.askEmail(read.id));
					read.change.sessionVersion(7);
					const late = await together(1, () => usersOf(provider).update(read));
					refusedOnlyBy(late, CONFLICT);
					const { email, sessionVersion } = await storedUser(provider);
					same("account", [email, sessionVersion], [NEW_EMAIL, 0]);
				},
			},
			{
				id: "cancelled",
				kind: "concurrency",
				holds:
					"After a new password, set by a change or by a reset, many uses at once of a link asked for before move nothing.",
				careless: "keeps the pending change when the password changes",
				async run({ provider, callers, careless }) {
					const office = officeOf(provider);
					await office.register();
					const { id } = await storedUser(provider);
					for (const by of ["change", "reset"] as const) {
						const link = await office.askEmail(id);
						if (!careless && by === "change") {
							await office.changePassword(id, passwordOf(1));
						}
						if (!careless && by === "reset") {
							await office.reset(await office.askReset(), passwordOf(2));
						}
						refusedOnlyBy(
							await together(callers, () => office.moveEmail(link)),
							REFUSED,
						);
						same("email", (await storedUser(provider)).email, EMAIL);
						// Back to the first password, to ask again.
						await office.reset(await office.askReset(), OLD_PASSWORD);
					}
				},
			},
		],
	},
	{
		id: "ended-sessions",
		states:
			"Once the sessions of an account end, all at once or by a new password, none of them refreshes again.",
		docs: "auth.md#the-sessions-of-a-caller",
		needs: ["versioning", "atomic", "patch"],
		checks: [
			{
				id: "revoke-all",
				kind: "concurrency",
				holds:
					"With each session refreshing and as many logins arriving while all are ended, none that was there is stored or refreshes, and a login of that moment refreshes only if its session is stored.",
				careless: "gives refresh tokens that no session holds",
				async run({ provider, callers, careless }) {
					const offices = [
						officeOf(provider, !careless),
						officeOf(provider, !careless),
					] as const;
					const at = (n: number) => offices[n % 2 === 0 ? 0 : 1];
					await offices[0].register();
					const { id } = await storedUser(provider);
					const before = succeeded(
						await together(callers, (n) => at(n).login(OLD_PASSWORD)),
					);
					const [refreshes, logins, ended] = await Promise.all([
						together(callers, (n) => at(n).refresh(before[n] as string)),
						together(callers, (n) => at(n).login(OLD_PASSWORD)),
						together(1, () => offices[1].revokeAll(id)),
					]);
					succeeded(ended);
					const stored = (await sessionsOf(provider).findMany()).map(
						(session) => session.id as string,
					);
					const old = before.map(sessionIn);
					same(
						"sessions left of those that were there",
						stored.filter((session) => old.includes(session)).length,
						0,
					);
					const given = [...before, ...givenBy(refreshes)];
					const again = await together(given.length, (n) =>
						at(n).refresh(given[n] as string),
					);
					same("refreshes of an ended session", givenBy(again).length, 0);
					const fresh = succeeded(logins);
					const works = await together(callers, (n) =>
						at(n).refresh(fresh[n] as string),
					);
					same(
						"logins that refresh",
						givenBy(works).map(sessionIn).sort(),
						fresh
							.map(sessionIn)
							.filter((session) => stored.includes(session as string))
							.sort(),
					);
				},
			},
			{
				id: "new-password",
				kind: "concurrency",
				holds:
					"With each session refreshing and as many logins with the old password arriving while a change or a reset sets a new one, no token of any of them refreshes afterwards.",
				careless: "changes the password alone",
				async run({ provider, callers, careless }) {
					const offices = [
						officeOf(provider, !careless),
						officeOf(provider, !careless),
					] as const;
					const at = (n: number) => offices[n % 2 === 0 ? 0 : 1];
					await offices[0].register();
					const { id } = await storedUser(provider);
					let password = OLD_PASSWORD;
					for (const by of ["change", "reset"] as const) {
						const next = passwordOf(by === "change" ? 1 : 2);
						const link = by === "reset" ? await offices[0].askReset() : "";
						const before = succeeded(
							await together(callers, (n) => at(n).login(password)),
						);
						const [refreshes, logins, set] = await Promise.all([
							together(callers, (n) => at(n).refresh(before[n] as string)),
							together(callers, (n) => at(n).login(password)),
							together(1, () =>
								by === "change"
									? offices[1].changePassword(id, next)
									: offices[1].reset(link, next),
							),
						]);
						succeeded(set);
						const given = [
							...before,
							...givenBy(refreshes),
							...givenBy(logins),
						];
						const again = await together(given.length, (n) =>
							at(n).refresh(given[n] as string),
						);
						same(`tokens that refresh after a ${by}`, givenBy(again).length, 0);
						password = next;
					}
				},
			},
		],
	},
];
