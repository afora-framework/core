import { digestOfSecret, isSecret, newSecret } from "../../core/auth/secret";
import { currentTime } from "../../core/clock";
import { millisecondsOf } from "../../core/delivery/duration";
import { isVersionedEntityClass } from "../../core/entity/abstract-entity";
import type { AnyRepository } from "../../core/repository/types/repository.interface";
import { AccountEmailNotSent } from "../../core/use-case/exceptions";
import { isService } from "../../core/use-case/service";
import type { UseCaseTargetInfo } from "../../core/use-case/types/plugin.interface";
import { idKeyOf } from "../properties/identity";
import { accountSlotOf } from "../record-plugins";
import type { RunOptions } from "./auth";
import {
	failureOf,
	type Link,
	type LinkRows,
	linkRowsOf,
	type MailSender,
	type Row,
	storeNewest,
	timeOf,
	usedOnce,
} from "./sent-link";
import type { Options } from "./shared";

// The links sent to an account that exists: one row for each account and
// purpose, which keeps the digest of the token and never the token.

/** What a repository of links must declare, by what the use case does with one. */
export const SEND_ACTIONS = ["findBySlot", "create", "update"];
export const FINISH_ACTIONS = ["findByDigest", "update"];
/** The keys the use cases give a link, or the entity derives; it cannot require another. */
const LINK_KEYS = [
	"purpose",
	"subject",
	"slot",
	"email",
	"digest",
	"requestedAt",
	"expiresAt",
	"uses",
	"seal",
];
const MINUTE = 60_000;

/** The repository of the links, as the steps call it. */
interface AccountLinks extends LinkRows {
	findBySlot(slot: string): Promise<Link | undefined>;
	findByDigest(digest: string): Promise<Link | undefined>;
}

const linksIn = ({ dependencies }: RunOptions) =>
	dependencies.links as AccountLinks;

/** The option `links`, checked: a repository of an entity with the `accountLink` plugin, without a scope. */
export const accountLinksOf = (
	target: UseCaseTargetInfo,
	options: Options,
	actions: readonly string[],
): AnyRepository =>
	linkRowsOf(target, options, {
		plugin: "accountLink",
		keys: LINK_KEYS,
		actions,
		reused: "the row of an account is used again by its next link",
	});

/** The option `job`, checked: the one that runs `sender`. */
export function jobOf(
	target: UseCaseTargetInfo,
	job: unknown,
	sender: string,
): string {
	return typeof job === "string" && job !== ""
		? job
		: target.unavailable(
				`the option job must name the job of the application that runs ${sender}: a message is sent outside the time of the answer, which would tell who has an account`,
			);
}

/** What an account is asked for: from now, for `life` milliseconds. */
export function askedFor(life: number): Asked {
	const now = currentTime();
	return {
		requestedAt: new Date(now).toISOString(),
		expiresAt: new Date(now + life).toISOString(),
	};
}

/** Throws unless `attempts` counts by the email, whose mailbox the messages go to. */
export function limitedByEmail(
	target: UseCaseTargetInfo,
	options: Options,
): void {
	const { by } = (options.attempts ?? {}) as { readonly by?: unknown };
	if ((Array.isArray(by) ? by : [by]).includes("email")) return;
	target.unavailable(
		'it needs the option attempts, by "email" and, when the output knows it, by the address of the caller: { max: 5, window: { minutes: 15 }, by: ["email", "context.address"] }',
	);
}

/** Sends messages to `to` with the option `mail`, checked; a failure is an `AccountEmailNotSent` of `source`. */
export function deliveryOf(
	target: UseCaseTargetInfo,
	options: Options,
	source: string,
): (to: string, content: object, run: RunOptions) => Promise<void> {
	if (!isService(options.mail)) {
		return target.unavailable(
			"the option mail must be a service with send, as Mail of @afora/mail",
		);
	}
	return async (to, content, { dependencies }) => {
		try {
			await (dependencies.mail as MailSender).send({ ...content, to });
		} catch (error) {
			throw new AccountEmailNotSent({
				source,
				details: { failure: failureOf(error) },
			});
		}
	};
}

/** The option `expiresIn`, a duration from 1 minute to `longest`, in milliseconds. */
export function durationOf(
	target: UseCaseTargetInfo,
	options: Options,
	initial: number,
	longest: { readonly ms: number; readonly text: string },
): number {
	const { expiresIn } = options;
	if (expiresIn === undefined) return initial;
	const ms = millisecondsOf(expiresIn);
	return ms === undefined || ms < MINUTE || ms > longest.ms
		? target.unavailable(
				`the option expiresIn must be a duration from 1 minute to ${longest.text}, as { minutes: 15 }`,
			)
		: ms;
}

/**
 * How a use case writes the account of a link, checked: `patch`, else
 * `update`. The entity is versioned, so that a write of the whole account that
 * read it before is refused in place of putting back what it read.
 */
export function accountWriteOf(target: UseCaseTargetInfo): "patch" | "update" {
	if (!isVersionedEntityClass(target.entity)) {
		return target.unavailable(
			"its entity must be versioned (versioned: true), so that another write of the account that is in progress does not undo this one",
		);
	}
	const write = (["patch", "update"] as const).find((action) =>
		target.actions.includes(action),
	);
	return (
		write ??
		target.unavailable(
			'it needs the action "patch" or "update": the account is written only if it is as it was read',
		)
	);
}

/** What is stored of a token. The purpose is part of it, so the token of one is never that of another. */
const digestOf = (purpose: string, token: string): Promise<string> =>
	digestOfSecret(`account-link:${purpose}`, token);

/** When a link was asked for and until when it works. */
export interface Asked {
	readonly requestedAt: string;
	readonly expiresAt: string;
}

/** What is sent in place of a token of 256 bits, and what a link of a change is sealed with. */
interface Issued {
	/** What the message has: a token, or the email and a short code. */
	readonly token?: string;
	readonly seal?: string;
}

/**
 * Makes a link of `purpose` for `account`, to be sent to `email`, in place of
 * the one before, and gives its token; `undefined` when a newer one is there.
 */
export async function issuedFor(
	purpose: string,
	account: Row,
	email: string,
	{ requestedAt, expiresAt }: Asked,
	run: RunOptions,
	{ token = newSecret(), seal }: Issued = {},
): Promise<string | undefined> {
	const repository = linksIn(run);
	const subject = account.id as string | number;
	const stored = await storeNewest(
		repository,
		() => repository.findBySlot(accountSlotOf(purpose, subject)),
		{ purpose, subject },
		{
			email,
			digest: await digestOf(purpose, token),
			requestedAt,
			expiresAt,
			uses: 0,
			seal,
		},
	);
	return stored ? token : undefined;
}

/** Uses the link of `token` once and gives its row; `undefined` for any refusal. */
export async function redeemed(
	purpose: string,
	token: string,
	run: RunOptions,
	known: (token: string) => boolean = isSecret,
): Promise<Link | undefined> {
	if (!known(token)) return undefined;
	const repository = linksIn(run);
	const digest = await digestOf(purpose, token);
	const link = await repository.findByDigest(digest);
	if (
		!link ||
		link.digest !== digest ||
		link.purpose !== purpose ||
		link.uses !== 0 ||
		timeOf(link.expiresAt) <= currentTime()
	) {
		return undefined;
	}
	return (await usedOnce(repository, link)) ? link : undefined;
}

/**
 * What a change of email was asked with, as a digest: once the account has
 * another email or another password, the link does nothing.
 */
export const sealOf = ({ id, email, password }: Row): Promise<string> =>
	digestOfSecret("account-seal", JSON.stringify([id, email, password]));

/** Whether `link` was sent to `account`, at the email it has now. */
export const isSentTo = (link: Row, account: Row): boolean =>
	idKeyOf(account.id as string | number) ===
		idKeyOf(link.subject as string | number) && account.email === link.email;
