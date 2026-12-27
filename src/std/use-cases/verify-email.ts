import { optionalOf } from "../../core/blueprint/optional";
import { currentTime } from "../../core/clock";
import { millisecondsOf } from "../../core/delivery/duration";
import { isEncryptedKey } from "../../core/entity/encrypted";
import { idKeyOf } from "../../core/entity/id";
import { coerceTextValues } from "../../core/output/coerce";
import { ownInputOf, withSecretKeys } from "../../core/record/mask";
import { hasPlugin } from "../../core/record/plugin";
import { OwnPatchKeys } from "../../core/repository/patch";
import {
	AccountEmailNotSent,
	UseCaseEntityNotFound,
	UseCaseInvalidCredentials,
} from "../../core/use-case/exceptions";
import { useCasePluginOf } from "../../core/use-case/plugin";
import { isPlain } from "../../core/use-case/steps/references";
import type { UseCaseTargetInfo } from "../../core/use-case/types/plugin.interface";
import type { UseCaseDependency } from "../../core/use-case/use-case";
import { Email } from "../properties/contact";
import {
	BooleanProperty,
	StringProperty,
	Text,
} from "../properties/primitives";
import { DateTime } from "../properties/time";
import {
	type Asked,
	accountLinksOf,
	accountWriteOf,
	askedFor,
	deliveryOf,
	durationOf,
	FINISH_ACTIONS,
	isSentTo,
	issuedFor,
	jobOf,
	limitedByEmail,
	redeemed,
	SEND_ACTIONS,
	sealOf,
} from "./account-link";
import { attemptsContextOf, attemptsOf, passwordAttemptsOf } from "./attempts";
import { liveOf, type RunOptions, refuseIdempotent } from "./auth";
import { newCode } from "./code";
import {
	checkMailable,
	isConflict,
	isTaken,
	type Link,
	messageOf,
	pageOf,
	postRouteOf,
	type Row,
	Secret,
	timeOf,
} from "./sent-link";
import { isNotFound } from "./session-store";
import {
	checkOptions,
	distinct,
	errorOf,
	fields,
	hooksOf,
	idOf,
	joinDependencies,
	loadSteps,
	metaOf,
	type Options,
	ownerOf,
	type Step,
} from "./shared";
import type {
	ChangeEmailMaker,
	EmailVerifyFinishMaker,
	EmailVerifySendMaker,
	EmailVerifyStartMaker,
} from "./types";

const HOUR = 60 * 60_000;
const DAY = 24 * HOUR;
/** The life of the link of a new account: a day, and a week at most. */
const LIFE = DAY;
const LONGEST_LIFE = { ms: 7 * DAY, text: "7 days" };
/** That of the link of a change, which moves an account to another mailbox. */
const CHANGE_LIFE = HOUR;
const LONGEST_CHANGE_LIFE = { ms: DAY, text: "1 day" };
/** A code has a million values, so it lives an hour at most, whatever was asked. */
const CODE_LIFE = HOUR;
/** How many codes may be tried for an email, and in how long at least. */
const CODE_TRIES = 10;
const CODE_WINDOW = 15 * 60_000;
/** How many times an account is written again when it changed since it was read. */
const WRITE_TRIES = 10;

const SENDER = "emailVerifySend";
const SUBJECT = "Confirm your email address";
const TEXT =
	"Open this link to confirm that this email address is yours:\n\n{link}\n\nIt works once, for a limited time. If you did not ask for it, ignore this message.";
const CODE_TEXT =
	"Your code to confirm this email address:\n\n{code}\n\nIt works once, for a short time. If you did not ask for it, ignore this message, and give the code to nobody.";
const NOTICE_SUBJECT = "A change of your email address was asked for";
const NOTICE_TEXT =
	"Someone signed in to your account asked to change its email address. Nothing changes until the new address is confirmed. If it was not you, change your password now, or reset it by email: either one cancels the change.";

/** What a link is for: the email an account has, or the one it moves to. */
const purposesOf = ({ entityName }: UseCaseTargetInfo) => ({
	verify: `email-verify:${entityName}`,
	change: `email-change:${entityName}`,
});

/** The entity, checked: its email is proven by these use cases only. */
export function checkVerifiable(target: UseCaseTargetInfo): void {
	if (!hasPlugin(target.entity, "verifiable")) {
		target.unavailable(
			"its entity must have the verifiable plugin (plugins: (ctx) => [ctx.authenticatable, ctx.verifiable]), which adds emailVerifiedAt",
		);
	}
	checkMailable(target);
	if (target.changeKeys.includes("email")) {
		target.unavailable(
			'the entity has "email" in its change list, so an update would give it an email nobody proved to have, and it would stay verified: take it out and use changeEmail',
		);
	}
}

/** The steps that ask `job` to verify the email of `item`, for `life` milliseconds. */
const askToVerify = (
	job: string,
	life: number,
	email: string,
): readonly Step[] => [
	{ run: "newVerification", fn: () => askedFor(life), as: "asked" },
	{
		enqueue: job,
		input: {
			email,
			requestedAt: "$asked.requestedAt",
			expiresAt: "$asked.expiresAt",
		},
	},
];

/** The option `verify: { job, expiresIn? }` of `register`, checked, as the steps that run once the account is stored. */
export function verifyStepsOf(
	target: UseCaseTargetInfo,
	options: Options,
): readonly Step[] {
	const { verify } = options;
	if (verify === undefined) return [];
	if (
		!isPlain(verify) ||
		Object.keys(verify).some((key) => key !== "job" && key !== "expiresIn")
	) {
		return target.unavailable(
			"the option verify must be { job, expiresIn? }: the job that runs emailVerifySend",
		);
	}
	checkVerifiable(target);
	return askToVerify(
		jobOf(target, verify.job, SENDER),
		durationOf(target, verify, LIFE, LONGEST_LIFE),
		"$item.email",
	);
}

/** Asks for a link, or a code, that proves the email of an account. */
export const emailVerifyStart = useCasePluginOf<
	"emailVerifyStart",
	EmailVerifyStartMaker
>("emailVerifyStart", {
	description:
		"Asks for a link, or a short code, that proves the email of an account: enqueues the job that sends it. The same answer for any email. Experimental.",
	requires: {
		actions: ["findByEmail"],
		plugins: ["authenticatable", "verifiable"],
	},
	compile: (target, options) => {
		checkOptions(target, options, [
			"job",
			"expiresIn",
			"attempts",
			"before",
			"dependencies",
			"throws",
		]);
		refuseIdempotent(
			target,
			options,
			"each request makes a new link, in place of the one before",
		);
		checkVerifiable(target);
		const job = jobOf(target, options.job, SENDER);
		const life = durationOf(target, options, LIFE, LONGEST_LIFE);
		const hooks = hooksOf(target, options);
		const meta = metaOf(target, options, "EmailVerifyStart");
		const attempts = attemptsOf(target, options, meta.name as string);
		limitedByEmail(target, options);
		return {
			...meta,
			...attemptsContextOf(attempts),
			postOnly: true,
			route: postRouteOf(
				target,
				options,
				"it sends an email, which a link that is only opened must not do",
			),
			blueprint: fields(() => ({ email: target.field("email").field })),
			response: fields(() => ({ done: BooleanProperty })),
			dependencies: joinDependencies(target, {}, hooks),
			errors: distinct(...attempts.errors, ...hooks.throws),
			// It has no account to read: the work is the same for any email.
			steps: [
				...attempts.take,
				...hooks.before(),
				...askToVerify(job, life, `${hooks.input}.email`),
				{ return: { done: true } },
			],
		};
	},
});

/** What `emailVerifyFinish` takes: the token of a link, or a code. */
interface Given {
	readonly token?: string;
	readonly email?: string;
	readonly code?: string;
	/** The account a code of `changeEmail` moves. */
	readonly id?: string | number;
}

/** The accounts, as the steps read and write them. */
interface Accounts {
	findById(id: unknown): Promise<Account | undefined>;
	findByEmail(email: string): Promise<Account | undefined>;
	patch(id: unknown, set: Row, options: object): Promise<Row | undefined>;
	update(account: Account): Promise<Row>;
}
interface Account extends Link {
	readonly email: string;
	readonly emailVerifiedAt?: unknown;
	readonly version: number;
	/** Protected by type: the use cases write what no `change` opens. */
	set(key: string, value: unknown): unknown;
}

const accountsIn = ({ dependencies }: RunOptions) =>
	dependencies.repository as Accounts;

/** What the job of `emailVerifySend` was given. */
interface Payload extends Partial<Asked> {
	readonly email: string;
	readonly account?: string;
	/** What the account was when the change was asked for, by `sealOf`. */
	readonly seal?: string;
	readonly noticeAt?: string;
}

/** The option `code`, checked: a short code in place of a link. */
function codeOf(target: UseCaseTargetInfo, { code }: Options): boolean {
	return code === undefined || code === true
		? code === true
		: target.unavailable("the option code must be true");
}

/**
 * What a code is redeemed with. The account and the email it was sent to are
 * part of its digest, so a guess is tried against the one link of that account,
 * however many accounts asked for the email.
 */
const CODE = /^\d{6}$/;
const codeToken = (id: unknown, email: string, code: string): string =>
	JSON.stringify([idKeyOf(id as string | number), email, code]);

/** Sends the message of a verification or of a change, and its notice, as a job. */
export const emailVerifySend = useCasePluginOf<
	"emailVerifySend",
	EmailVerifySendMaker
>("emailVerifySend", {
	description:
		"Sends the link or the code emailVerifyStart, register or changeEmail asked for, and the notice of changeEmail: the run of their job, refused when called otherwise. Experimental.",
	requires: {
		actions: ["findById", "findByEmail"],
		plugins: ["authenticatable", "verifiable"],
	},
	compile: (target, options) => {
		checkOptions(target, options, [
			"links",
			"mail",
			"url",
			"code",
			"from",
			"subject",
			"text",
			"noticeSubject",
			"noticeText",
		]);
		refuseIdempotent(target, options, "it is the run of a job");
		if (options.route !== undefined) {
			target.unavailable(
				"it is the run of a job, which nobody calls over HTTP: it has no route",
			);
		}
		checkVerifiable(target);
		const meta = metaOf(target, options, "EmailVerifySend");
		const links = accountLinksOf(target, options, SEND_ACTIONS);
		const coded = codeOf(target, options);
		if (coded && options.url !== undefined) {
			target.unavailable(
				"the options code and url do not go together: a code opens no page",
			);
		}
		const page = coded ? undefined : pageOf(target, options);
		const message = messageOf(
			target,
			options,
			{ subject: SUBJECT, text: coded ? CODE_TEXT : TEXT },
			coded ? "{code}" : "{link}",
		);
		const notice = messageOf(
			target,
			options,
			{ subject: NOTICE_SUBJECT, text: NOTICE_TEXT },
			null,
		);
		const deliver = deliveryOf(target, options, meta.name as string);
		const invalid = errorOf(
			target,
			options,
			"invalid",
			UseCaseInvalidCredentials,
		);
		const purposes = purposesOf(target);

		/** The account a message is for: the one of `email`, or the one that moves to it. */
		const recipientOf = async (
			{ email, account: id, seal }: Payload,
			accounts: Accounts,
		): Promise<Account | undefined> => {
			const holder = await accounts.findByEmail(email);
			if (id === undefined) {
				const account = liveOf(holder);
				// Compared here too: a store may match without regard to case or accents.
				return account?.email === email && account.emailVerifiedAt === undefined
					? account
					: undefined;
			}
			const account = liveOf(
				await accounts.findById(
					coerceTextValues(target.entity.blueprint, { id }).id,
				),
			);
			// Its password or its email changed since the change was asked for.
			if (!account || seal !== (await sealOf(account))) return undefined;
			// An address another account has, deleted or not, is not proven for this one.
			return holder && holder.id !== account.id ? undefined : account;
		};

		const send = async (asked: Payload, run: RunOptions): Promise<void> => {
			const { email, requestedAt, expiresAt, noticeAt } = asked;
			if (noticeAt !== undefined) return deliver(email, notice, run);
			if (requestedAt === undefined || expiresAt === undefined) return;
			const ends = coded
				? Math.min(timeOf(expiresAt), timeOf(requestedAt) + CODE_LIFE)
				: timeOf(expiresAt);
			// A job that ran late, or that was tried until now.
			if (ends <= currentTime()) return;
			const account = await recipientOf(asked, accountsIn(run));
			if (!account) return;
			const url = page?.();
			const code = coded ? newCode() : undefined;
			const token = await issuedFor(
				asked.account === undefined ? purposes.verify : purposes.change,
				account,
				email,
				{ requestedAt, expiresAt: new Date(ends).toISOString() },
				run,
				{
					...(code === undefined
						? {}
						: { token: codeToken(account.id, email, code) }),
					// The one compared above, not that of the account as it is by now.
					...(asked.account === undefined ? {} : { seal: asked.seal }),
				},
			);
			if (token === undefined) return;
			// In the fragment, which no server gets nor logs. As a function: a
			// replacement text would read `$`.
			const text =
				code === undefined
					? message.text.replaceAll("{link}", () => `${url}#token=${token}`)
					: message.text.replaceAll("{code}", () => code);
			await deliver(email, { ...message, text }, run);
		};

		return {
			...meta,
			// The payload of its job is stored in clear: the email and the account,
			// and neither the token nor the code, which only the job makes. The seal
			// is a digest, from which nothing of the account is read back.
			blueprint: ownInputOf(
				fields(() => ({
					email: Email,
					account: optionalOf(Text),
					seal: optionalOf(Text),
					requestedAt: optionalOf(DateTime),
					expiresAt: optionalOf(DateTime),
					noticeAt: optionalOf(DateTime),
				})),
			),
			response: fields(() => ({ done: BooleanProperty })),
			dependencies: {
				repository: target.repository,
				links,
				mail: options.mail as UseCaseDependency,
			},
			errors: distinct(invalid, AccountEmailNotSent),
			steps: [
				// Called from outside, it would tell by its time who has an account.
				{ ensure: "exists", value: "$delivery.id", error: invalid },
				{ run: "sendMessage", fn: send, args: ["$input"] },
				{ return: { done: true } },
			],
		};
	},
});

/** Refuses a limit too loose for a code, which has a million values. */
export function checkCeiling(
	target: UseCaseTargetInfo,
	options: Options,
	why: string,
): void {
	const { max, window } = options.attempts as {
		readonly max: number;
		readonly window: unknown;
	};
	if (max > CODE_TRIES || (millisecondsOf(window) ?? 0) < CODE_WINDOW) {
		target.unavailable(
			`${why}: attempts takes a max of ${CODE_TRIES} at most in a window of 15 minutes at least`,
		);
	}
}

function checkGuesses(
	target: UseCaseTargetInfo,
	options: Options,
	why: string,
): void {
	limitedByEmail(target, options);
	checkCeiling(target, options, why);
}

/** Uses a link or a code once: the email of the account is proven, or replaced by the one that was. */
export const emailVerifyFinish = useCasePluginOf<
	"emailVerifyFinish",
	EmailVerifyFinishMaker
>("emailVerifyFinish", {
	description:
		"Uses the link or the code of emailVerifySend once: marks the email of the account as verified, or gives the account the new one changeEmail asked for. Experimental.",
	requires: {
		actions: ["findById", "findByEmail"],
		plugins: ["authenticatable", "verifiable"],
	},
	compile: (target, options) => {
		checkOptions(target, options, ["links", "code", "attempts"]);
		refuseIdempotent(
			target,
			options,
			"idempotent stores a digest of the input, and this one holds a token",
		);
		checkVerifiable(target);
		const meta = metaOf(target, options, "EmailVerifyFinish");
		const links = accountLinksOf(target, options, FINISH_ACTIONS);
		const coded = codeOf(target, options);
		if (!coded && options.attempts !== undefined) {
			target.unavailable(
				"the option attempts limits the guesses of a code, and a link cannot be guessed: give it with code: true",
			);
		}
		const attempts = attemptsOf(target, options, meta.name as string);
		if (coded) {
			checkGuesses(target, options, "a code has a million values");
		}
		const updates = accountWriteOf(target) === "update";
		const updatable = target.actions.includes("update");
		// The store cannot match a password it keeps encrypted: then no other
		// write of the account may have come first.
		const guard = isEncryptedKey(target.entity, "password")
			? ({ version }: Account) => ({ version })
			: ({ password }: Account) => ({ password });
		const invalid = errorOf(
			target,
			options,
			"invalid",
			UseCaseInvalidCredentials,
		);
		const purposes = purposesOf(target);

		/** The account `link` is for, while it is as it was when the link was sent. */
		const accountOf = async (
			link: Row,
			accounts: Accounts,
		): Promise<Account | undefined> => {
			if (link.purpose === purposes.verify) {
				const account = liveOf(
					await accounts.findByEmail(link.email as string),
				);
				return account && isSentTo(link, account) ? account : undefined;
			}
			const account = liveOf(await accounts.findById(link.subject));
			// Its email or its password changed since: whoever asked may be out.
			return account && link.seal === (await sealOf(account))
				? account
				: undefined;
		};

		/** Writes the proven email on the account as it was read, else reads it again. */
		const write = async (
			link: Row,
			accounts: Accounts,
			tries = WRITE_TRIES,
		): Promise<boolean> => {
			const account = await accountOf(link, accounts);
			if (!account) return false;
			const moves = link.email !== account.email;
			const set = {
				...(moves ? { email: link.email } : {}),
				emailVerifiedAt: new Date(currentTime()).toISOString(),
			};
			try {
				// A provider may refuse a unique key in a patch, as DynamoDB does.
				if (updates || (moves && updatable)) {
					for (const [key, value] of Object.entries(set)) {
						account.set(key, value);
					}
					await accounts.update(account);
					return true;
				}
				const written = await accounts.patch(account.id, set, {
					where: { email: account.email, ...guard(account) },
					[OwnPatchKeys]: Object.keys(set),
				});
				if (written) return true;
			} catch (error) {
				// Another account took the address meanwhile, or this one is gone.
				if (isTaken(error) || isNotFound(error)) return false;
				if (!isConflict(error)) throw error;
			}
			return tries > 1 && write(link, accounts, tries - 1);
		};

		/** A link says by itself what it is for, and a code by whether an account is named. */
		const linkOf = async (
			{ token = "", email = "", code = "", id }: Given,
			run: RunOptions,
		): Promise<Link | undefined> => {
			if (!coded) {
				return (
					(await redeemed(purposes.verify, token, run)) ??
					(await redeemed(purposes.change, token, run))
				);
			}
			const digits = code.replace(/[\s-]/g, "");
			if (!CODE.test(digits)) return undefined;
			// With no account for the email, the same is still looked up.
			const account = id ?? (await accountsIn(run).findByEmail(email))?.id;
			return redeemed(
				id === undefined ? purposes.verify : purposes.change,
				codeToken(account ?? "", email, digits),
				run,
				() => true,
			);
		};

		const finish = async (
			given: Given,
			run: RunOptions,
		): Promise<true | undefined> => {
			const link = await linkOf(given, run);
			return link && (await write(link, accountsIn(run))) ? true : undefined;
		};

		return {
			...meta,
			...attemptsContextOf(attempts),
			postOnly: true,
			route: postRouteOf(
				target,
				options,
				"a link is opened by mail scanners too, so a get consumes nothing",
			),
			blueprint: coded
				? withSecretKeys(
						fields(() => ({
							email: target.field("email").field,
							code: Secret,
							id: optionalOf(idOf(target)),
						})),
						["code"],
					)
				: ownInputOf(
						fields(() => ({ token: Secret })),
						["token"],
					),
			response: fields(() => ({ done: BooleanProperty })),
			dependencies: {
				repository: target.repository,
				links,
				...attempts.dependencies,
			},
			errors: distinct(invalid, ...attempts.errors),
			steps: [
				...attempts.take,
				{
					run: "verifyEmail",
					fn: finish,
					args: ["$input"],
					as: "verified",
				},
				{ ensure: "exists", value: "$verified", error: invalid },
				...attempts.settle,
				{ return: { done: true } },
			],
		};
	},
});

/** Asks to move an account to another email, which it has only once proven. */
export const changeEmail = useCasePluginOf<"changeEmail", ChangeEmailMaker>(
	"changeEmail",
	{
		description:
			"Asks to change the email of the authenticatable entity of an id, when the password given matches: the job sends a link or a code to the new email and a notice to the current one, which stays until emailVerifyFinish. Experimental.",
		requires: {
			actions: ["findById"],
			plugins: ["authenticatable", "verifiable"],
		},
		compile: (target, options) => {
			checkOptions(target, options, ["job", "expiresIn", "attempts", "owner"]);
			refuseIdempotent(
				target,
				options,
				"idempotent stores a digest of the input, and this one holds a password",
			);
			checkVerifiable(target);
			const job = jobOf(target, options.job, SENDER);
			const life = durationOf(
				target,
				options,
				CHANGE_LIFE,
				LONGEST_CHANGE_LIFE,
			);
			const owner = ownerOf(target, options);
			if (owner === undefined) {
				return target.unavailable(
					'the wrong passwords are counted by account, and the id of the account comes from the input: it needs the option owner (owner: { key: "id", context }), or anyone could use up the attempts of someone else',
				);
			}
			const meta = metaOf(target, options, "ChangeEmail");
			const attempts = attemptsOf(target, options, meta.name as string);
			// The job may send a code, and what it sends is not known here.
			checkGuesses(target, options, "each request may send a code");
			const { max, window } = options.attempts as Options;
			const tries = passwordAttemptsOf(
				target,
				{ max, window },
				meta.name as string,
			);
			if (Object.hasOwn(attempts.context, owner.context)) {
				target.unavailable(
					`attempts.by names "context.${owner.context}", which the option owner reads as an id: count by the address of the caller`,
				);
			}
			const context = {
				...attempts.context,
				[owner.context]: owner.field,
			};
			const notFound = errorOf(
				target,
				options,
				"notFound",
				UseCaseEntityNotFound,
			);
			const invalid = errorOf(
				target,
				options,
				"invalid",
				UseCaseInvalidCredentials,
			);
			return {
				...meta,
				context: fields(() => context),
				postOnly: true,
				route: postRouteOf(
					target,
					options,
					"it takes a password, and sends an email",
				),
				blueprint: withSecretKeys(
					fields(() => ({
						id: idOf(target),
						currentPassword: StringProperty,
						email: target.field("email").field,
					})),
					["currentPassword"],
				),
				response: fields(() => ({ done: BooleanProperty })),
				dependencies: {
					repository: target.repository,
					...tries.dependencies,
				},
				errors: distinct(notFound, invalid, ...attempts.errors),
				// Whether another account has the new email is known to the job alone.
				steps: [
					...attempts.take,
					...loadSteps(owner, notFound),
					{ run: "liveAccount", fn: liveOf, args: ["$item"], as: "account" },
					{ ensure: "exists", value: "$account", error: notFound },
					// The caller chooses the new email: the account counts by itself.
					...tries.take,
					{
						invoke: "$account",
						method: "verifyPassword",
						args: ["$input.currentPassword"],
						as: "matches",
					},
					{ ensure: "true", value: "$matches", error: invalid },
					...tries.settle,
					{
						run: "newChange",
						// Sealed now: a job that runs late says nothing of what changed since.
						fn: async (account: Row) => ({
							...askedFor(life),
							account: String(account.id),
							seal: await sealOf(account),
						}),
						args: ["$account"],
						as: "asked",
					},
					{
						enqueue: job,
						input: {
							email: "$account.email",
							noticeAt: "$asked.requestedAt",
						},
					},
					{
						enqueue: job,
						input: {
							email: "$input.email",
							account: "$asked.account",
							seal: "$asked.seal",
							requestedAt: "$asked.requestedAt",
							expiresAt: "$asked.expiresAt",
						},
					},
					{ return: { done: true } },
				],
			};
		},
	},
);
