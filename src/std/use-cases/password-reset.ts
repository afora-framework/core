import { optionalOf } from "../../core/blueprint/optional";
import { currentTime } from "../../core/clock";
import { isVersionedEntityClass } from "../../core/entity/abstract-entity";
import { ownInputOf } from "../../core/record/mask";
import {
	AccountEmailNotSent,
	UseCaseInvalidCredentials,
} from "../../core/use-case/exceptions";
import { useCasePluginOf } from "../../core/use-case/plugin";
import { isService } from "../../core/use-case/service";
import type { UseCaseTargetInfo } from "../../core/use-case/types/plugin.interface";
import type { UseCaseDependency } from "../../core/use-case/use-case";
import { Email } from "../properties/contact";
import { BooleanProperty } from "../properties/primitives";
import { DateTime } from "../properties/time";
import {
	type Asked,
	accountLinksOf,
	durationOf,
	FINISH_ACTIONS,
	isSentTo,
	issuedFor,
	redeemed,
	SEND_ACTIONS,
} from "./account-link";
import { attemptsContextOf, attemptsOf } from "./attempts";
import {
	endedByReset,
	liveOf,
	type RunOptions,
	refuseIdempotent,
	versionOptionOf,
} from "./auth";
import {
	checkMailable,
	failureOf,
	isConflict,
	type Link,
	type MailSender,
	messageOf,
	pageOf,
	postRouteOf,
	type Row,
	Secret,
	timeOf,
} from "./sent-link";
import {
	checkOptions,
	distinct,
	errorOf,
	fields,
	hooksOf,
	joinDependencies,
	metaOf,
	type Options,
} from "./shared";
import type {
	PasswordResetFinishMaker,
	PasswordResetSendMaker,
	PasswordResetStartMaker,
} from "./types";

/** The life of a link: 15 minutes, and an hour at most. */
const LIFE = 15 * 60_000;
const LONGEST_LIFE = { ms: 60 * 60_000, text: "1 hour" };
/** How many times a password is written again when the account changed since it was read. */
const WRITE_TRIES = 10;

const SUBJECT = "Reset your password";
const TEXT =
	"Open this link to choose a new password:\n\n{link}\n\nIt works once, for a short time. If you did not ask for it, ignore this message: your password stays the same.";
const NOTICE_SUBJECT = "Your password was changed";
const NOTICE_TEXT =
	"The password of your account was changed, and every session was ended. If it was not you, reset your password now.";

/** What a link is for: the reset of an account of this entity. */
const purposeOf = (target: UseCaseTargetInfo): string =>
	`password-reset:${target.entityName}`;

/** The option `job`, checked. */
function jobOf(target: UseCaseTargetInfo, options: Options): string {
	const { job } = options;
	return typeof job === "string" && job !== ""
		? job
		: target.unavailable(
				"the option job must name the job of the application that runs passwordResetSend: a message is sent outside the time of the answer, which would tell who has an account",
			);
}

/** The repository of the accounts, as the steps call it. */
interface Accounts {
	findByEmail(email: string): Promise<Link | undefined>;
	patch(id: unknown, set: Row, options: object): Promise<Row | undefined>;
	update(account: Link): Promise<Row>;
}

/** Asks for a link that sets a new password. */
export const passwordResetStart = useCasePluginOf<
	"passwordResetStart",
	PasswordResetStartMaker
>("passwordResetStart", {
	description:
		"Asks for a link that sets a new password: enqueues the job that sends it. The same answer for any email. Experimental.",
	requires: { actions: ["findByEmail"], plugins: ["authenticatable"] },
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
		checkMailable(target);
		const job = jobOf(target, options);
		const life = durationOf(target, options, LIFE, LONGEST_LIFE);
		const hooks = hooksOf(target, options);
		const meta = metaOf(target, options, "PasswordResetStart");
		const attempts = attemptsOf(target, options, meta.name as string);
		const { by } = (options.attempts ?? {}) as { readonly by?: unknown };
		if (!(Array.isArray(by) ? by : [by]).includes("email")) {
			return target.unavailable(
				'it needs the option attempts, by "email" and, when the output knows it, by the address of the caller: { max: 5, window: { minutes: 15 }, by: ["email", "context.address"] }',
			);
		}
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
				{
					run: "newRequest",
					fn: (): Asked => {
						const now = currentTime();
						return {
							requestedAt: new Date(now).toISOString(),
							expiresAt: new Date(now + life).toISOString(),
						};
					},
					as: "asked",
				},
				{
					enqueue: job,
					input: {
						email: `${hooks.input}.email`,
						requestedAt: "$asked.requestedAt",
						expiresAt: "$asked.expiresAt",
					},
				},
				{ return: { done: true } },
			],
		};
	},
});

/** Sends the link of a reset, and the notice of one that was done, as a job. */
export const passwordResetSend = useCasePluginOf<
	"passwordResetSend",
	PasswordResetSendMaker
>("passwordResetSend", {
	description:
		"Sends the link passwordResetStart asked for, or the notice that passwordResetFinish changed the password: the run of their job, refused when called otherwise. Experimental.",
	requires: { actions: ["findByEmail"], plugins: ["authenticatable"] },
	compile: (target, options) => {
		checkOptions(target, options, [
			"links",
			"mail",
			"url",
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
		checkMailable(target);
		const meta = metaOf(target, options, "PasswordResetSend");
		const links = accountLinksOf(target, options, SEND_ACTIONS);
		const page = pageOf(target, options);
		const message = messageOf(target, options, {
			subject: SUBJECT,
			text: TEXT,
		});
		const notice = messageOf(
			target,
			options,
			{ subject: NOTICE_SUBJECT, text: NOTICE_TEXT },
			true,
		);
		const { mail } = options;
		if (!isService(mail)) {
			return target.unavailable(
				"the option mail must be a service with send, as Mail of @afora/mail",
			);
		}
		const invalid = errorOf(
			target,
			options,
			"invalid",
			UseCaseInvalidCredentials,
		);

		const send = async (
			asked: {
				readonly email: string;
				readonly changedAt?: string;
			} & Partial<Asked>,
			run: RunOptions,
		): Promise<void> => {
			const { email, requestedAt, expiresAt, changedAt } = asked;
			const deliver = async (content: object): Promise<void> => {
				try {
					await (run.dependencies.mail as MailSender).send({
						...content,
						to: email,
					});
				} catch (error) {
					throw new AccountEmailNotSent({
						source: meta.name as string,
						details: { failure: failureOf(error) },
					});
				}
			};
			// To the address the link was sent to, whatever happened since.
			if (changedAt !== undefined) return deliver(notice);
			if (requestedAt === undefined || expiresAt === undefined) return;
			// A job that ran late, or that was tried until now.
			if (timeOf(expiresAt) <= currentTime()) return;
			const accounts = run.dependencies.repository as Accounts;
			const account = liveOf(await accounts.findByEmail(email));
			// Compared here too: a store may match without regard to case or accents.
			if (account?.email !== email) return;
			const url = page();
			const token = await issuedFor(
				purposeOf(target),
				account,
				email,
				{ requestedAt, expiresAt },
				run,
			);
			if (token === undefined) return;
			await deliver({
				...message,
				// In the fragment, which no server gets nor logs. As a function: a
				// replacement text would read `$`.
				text: message.text.replaceAll("{link}", () => `${url}#token=${token}`),
			});
		};

		return {
			...meta,
			// The payload of its job is stored in clear: the email, and no token,
			// which only the job makes.
			blueprint: ownInputOf(
				fields(() => ({
					email: Email,
					requestedAt: optionalOf(DateTime),
					expiresAt: optionalOf(DateTime),
					changedAt: optionalOf(DateTime),
				})),
			),
			response: fields(() => ({ done: BooleanProperty })),
			dependencies: {
				repository: target.repository,
				links,
				mail: mail as UseCaseDependency,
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

/** Sets a new password with the token of a link. */
export const passwordResetFinish = useCasePluginOf<
	"passwordResetFinish",
	PasswordResetFinishMaker
>("passwordResetFinish", {
	description:
		"Uses the link of a password reset once: stores the new password, ends every session of the account and asks the job for the notice. Experimental.",
	requires: { actions: ["findByEmail"], plugins: ["authenticatable"] },
	compile: (target, options) => {
		checkOptions(target, options, ["links", "token", "job"]);
		refuseIdempotent(
			target,
			options,
			"idempotent stores a digest of the input, and this one holds a token and a password",
		);
		checkMailable(target);
		const meta = metaOf(target, options, "PasswordResetFinish");
		const links = accountLinksOf(target, options, FINISH_ACTIONS);
		const job = jobOf(target, options);
		const version = versionOptionOf(
			target,
			options,
			"PasswordResetFinish",
			false,
		);
		if (!version) {
			return target.unavailable(
				'it needs the option token with versionFrom, as login takes it (token: { versionFrom: "sessionVersion" }): the sessions opened before a reset end with it',
			);
		}
		const patches = target.actions.includes("patch");
		if (
			!patches &&
			!(
				target.actions.includes("update") &&
				isVersionedEntityClass(target.entity)
			)
		) {
			return target.unavailable(
				'it needs the action "patch", or "update" on a versioned entity: the password is written only if the account is as it was read',
			);
		}
		endedByReset(target, "resets", version.key, meta.name as string);
		const invalid = errorOf(
			target,
			options,
			"invalid",
			UseCaseInvalidCredentials,
		);
		const password = target.field("password");
		const { convert } = password;

		/**
		 * Stores the password and adds 1 to the token version in one write, of
		 * the account as it was read: a refresh, or a change of its email, that
		 * came first makes it read again.
		 */
		const write = async (
			link: Row,
			stored: unknown,
			accounts: Accounts,
			tries = WRITE_TRIES,
		): Promise<Row | undefined> => {
			const account = liveOf(await accounts.findByEmail(link.email as string));
			if (!account || !isSentTo(link, account)) return undefined;
			const held = account[version.key] as number;
			const set = { password: stored, [version.key]: held + 1 };
			if (patches) {
				const written = await accounts.patch(account.id, set, {
					where: { email: link.email, [version.key]: held },
				});
				if (written) return written;
			} else {
				try {
					for (const [key, value] of Object.entries(set)) {
						await account.change[key]?.(value);
					}
					return await accounts.update(account);
				} catch (error) {
					if (!isConflict(error)) throw error;
				}
			}
			return tries <= 1 ? undefined : write(link, stored, accounts, tries - 1);
		};

		const reset = async (
			token: string,
			plain: string,
			run: RunOptions,
		): Promise<{ email: unknown; changedAt: string } | undefined> => {
			const link = await redeemed(purposeOf(target), token, run);
			if (!link) return undefined;
			const stored = convert ? await convert(plain) : plain;
			const saved = await write(
				link,
				stored,
				run.dependencies.repository as Accounts,
			);
			return (
				saved && {
					email: link.email,
					changedAt: new Date(currentTime()).toISOString(),
				}
			);
		};

		return {
			...meta,
			postOnly: true,
			route: postRouteOf(
				target,
				options,
				"a link is opened by mail scanners too, so a get consumes nothing",
			),
			blueprint: ownInputOf(
				fields(() => ({ token: Secret, password: password.input.field })),
				["token", "password"],
			),
			response: fields(() => ({ done: BooleanProperty })),
			dependencies: { repository: target.repository, links },
			errors: [invalid],
			steps: [
				{
					run: "resetPassword",
					fn: reset,
					args: ["$input.token", "$input.password"],
					as: "changed",
				},
				{ ensure: "exists", value: "$changed", error: invalid },
				{
					enqueue: job,
					input: { email: "$changed.email", changedAt: "$changed.changedAt" },
				},
				{ return: { done: true } },
			],
		};
	},
});
