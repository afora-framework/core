import { digestOfSecret, isSecret, newSecret } from "../../core/auth/secret";
import { currentTime } from "../../core/clock";
import { millisecondsOf } from "../../core/delivery/duration";
import { isVersionedEntityClass } from "../../core/entity/abstract-entity";
import type { AnyRepository } from "../../core/repository/types/repository.interface";
import type { UseCaseTargetInfo } from "../../core/use-case/types/plugin.interface";
import { idKeyOf } from "../properties/identity";
import { accountSlotOf } from "../record-plugins";
import type { RunOptions } from "./auth";
import {
	type Link,
	type LinkRows,
	linkRowsOf,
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
): Promise<string | undefined> {
	const repository = linksIn(run);
	const token = newSecret();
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
		},
	);
	return stored ? token : undefined;
}

/** Uses the link of `token` once and gives its row; `undefined` for any refusal. */
export async function redeemed(
	purpose: string,
	token: string,
	run: RunOptions,
): Promise<Link | undefined> {
	if (!isSecret(token)) return undefined;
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

/** Whether `link` was sent to `account`, at the email it has now. */
export const isSentTo = (link: Row, account: Row): boolean =>
	idKeyOf(account.id as string | number) ===
		idKeyOf(link.subject as string | number) && account.email === link.email;
