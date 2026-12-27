import { currentTime } from "../core/clock";
import { copying } from "../core/entity/derivation";
import { keepPluginKeys, recordPluginOf } from "../core/record/plugin";
import { recordPluginCatalogOf } from "../core/record/plugin-catalog";
import { recordOf } from "../core/record/record";
import type {
	IRecordPlugin,
	IRecordPluginCatalog,
} from "../core/record/types/plugin.interface";
import { membershipOf } from "../core/team/registry";
import { blueprintOf } from "./blueprint";
import { idKeyOf, OwnerId } from "./properties/identity";
import { Password } from "./properties/password";

/** The unique key of the link of an account for one purpose; as JSON, `a:b` and `c` are not `a` and `b:c`. @internal */
export const accountSlotOf = (
	purpose: string,
	subject: string | number,
): string => JSON.stringify([purpose, idKeyOf(subject)]);

/** The current date and time, as `DateTime` accepts it. */
const now = (): string => new Date(currentTime()).toISOString();

/**
 * A `publishedAt` absent while the record is a draft; `publish(at?)` sets it
 * (to now by default), `unpublish()` clears it, `isPublished` tells.
 *
 * @public Exported so declarations can name the plugin's class.
 */
export class PublishableRecord extends recordOf(
	blueprintOf((ctx) => ({ publishedAt: ctx.optional.dateTime })),
) {
	/** Whether `publish` was called, and `unpublish` not since. */
	get isPublished(): boolean {
		return this.publishedAt !== undefined;
	}

	/** Sets `publishedAt` to `at`, now by default. */
	publish(at: string = now()): this {
		return this.set("publishedAt", at);
	}

	/** Clears `publishedAt`, making the record a draft again. */
	unpublish(): this {
		return this.set("publishedAt", undefined);
	}
}

/** A `publishedAt`, with `publish`, `unpublish` and `isPublished`. */
export const Publishable: IRecordPlugin<
	typeof PublishableRecord,
	"publishable"
> = recordPluginOf("publishable", PublishableRecord, {
	description: "A publication date, with publish, unpublish and isPublished.",
});

/**
 * An `archivedAt` absent while the record is active; `archive(at?)` sets it,
 * `restore()` clears it, `isArchived` tells.
 *
 * @public Exported so declarations can name the plugin's class.
 */
export class ArchivableRecord extends recordOf(
	blueprintOf((ctx) => ({ archivedAt: ctx.optional.dateTime })),
) {
	/** Whether `archive` was called, and `restore` not since. */
	get isArchived(): boolean {
		return this.archivedAt !== undefined;
	}

	/** Sets `archivedAt` to `at`, now by default. */
	archive(at: string = now()): this {
		return this.set("archivedAt", at);
	}

	/** Clears `archivedAt`. */
	restore(): this {
		return this.set("archivedAt", undefined);
	}
}

/** An `archivedAt`, with `archive`, `restore` and `isArchived`. */
export const Archivable: IRecordPlugin<typeof ArchivableRecord, "archivable"> =
	recordPluginOf("archivable", ArchivableRecord, {
		description: "An archive date, with archive, restore and isArchived.",
	});

/**
 * `tags`, a list of strings, each once; `tag`, `untag` and `hasTag` change and read it.
 *
 * @public Exported so declarations can name the plugin's class.
 */
export class TaggableRecord extends recordOf(
	blueprintOf((ctx) => ({ tags: ctx.list.optional.string })),
) {
	/** Whether `tag` is one of `tags`. */
	hasTag(tag: string): boolean {
		return this.tags?.includes(tag) ?? false;
	}

	/** Adds each of `tags` that the record does not have yet. */
	tag(...tags: string[]): this {
		return this.set("tags", [...new Set([...(this.tags ?? []), ...tags])]);
	}

	/** Removes each of `tags`. */
	untag(...tags: string[]): this {
		return this.set(
			"tags",
			(this.tags ?? []).filter((tag) => !tags.includes(tag)),
		);
	}
}

/** `tags`, with `tag`, `untag` and `hasTag`. */
export const Taggable: IRecordPlugin<typeof TaggableRecord, "taggable"> =
	recordPluginOf("taggable", TaggableRecord, {
		description: "A list of tags, with tag, untag and hasTag.",
	});

/**
 * An `ownerId`, the id of who owns the record, with `isOwnedBy` and `transferTo`.
 *
 * @public Exported so declarations can name the plugin's class.
 */
export class OwnableRecord extends recordOf(
	blueprintOf(() => ({ ownerId: OwnerId })),
) {
	/**
	 * Whether `id` is the id of the owner: a UUID in any case, other text as
	 * is, a number by value (`1` and `"1"` name the same owner).
	 */
	isOwnedBy(id: string | number): boolean {
		return idKeyOf(this.ownerId) === idKeyOf(id);
	}

	/** Makes `id` the owner. */
	transferTo(id: string | number): this {
		return this.set("ownerId", id);
	}
}

/** An `ownerId`, with `isOwnedBy` and `transferTo`. */
export const Ownable: IRecordPlugin<typeof OwnableRecord, "ownable"> =
	recordPluginOf("ownable", OwnableRecord, {
		description: "The id of the owner, with isOwnedBy and transferTo.",
	});

/**
 * An `email`, unique, and a `password` hash, sensitive, changed by
 * `change.password` and checked by `verifyPassword`.
 *
 * @public Exported so declarations can name the plugin's class.
 */
export class AuthenticatableRecord extends recordOf(
	blueprintOf((ctx) => ({ email: ctx.email, password: ctx.password })),
	{ unique: ["email"], change: ["password"] },
) {
	/** Whether `plain` is the password the stored hash was made from. */
	verifyPassword(plain: string): Promise<boolean> {
		return new Password(this.password).verify(plain);
	}
}

/** A unique `email` and a sensitive `password`, with `change.password` and `verifyPassword`. */
export const Authenticatable: IRecordPlugin<
	typeof AuthenticatableRecord,
	"authenticatable"
> = recordPluginOf("authenticatable", AuthenticatableRecord, {
	description:
		"A unique email and a sensitive password hash, with change.password and verifyPassword.",
});

/**
 * The session of one device: `subject`, the id of the entity that logged in,
 * and `generation`, how many times its refresh token was exchanged, added to
 * by `increment` on each refresh. `generation` is sensitive, so no input of
 * `update` takes it and responses mask it. The entity of the repository given
 * as `sessions` to `login`, `refresh` and `logout` has it.
 *
 * @public Exported so declarations can name the plugin's class.
 */
export class SessionRecord extends recordOf(
	blueprintOf((ctx) => ({ subject: OwnerId, generation: ctx.integer })),
	{ sensitive: ["generation"], change: ["generation"] },
) {}

/** A `subject` and a `generation`: the session of one device, for `sessions`. */
const Session: IRecordPlugin<typeof SessionRecord, "session"> = keepPluginKeys(
	recordPluginOf("session", SessionRecord, {
		description:
			"The session of one device: the id of the entity that logged in (subject) and how many times its refresh token was used (generation).",
	}),
);

/**
 * Where a session was opened, for an entity with the `session` plugin too:
 * `label`, the user agent, and `address`, each kept only when the option
 * `device` of `login` names what gives it. Both are what the request said:
 * text to show, and nothing to trust.
 *
 * @public Exported so declarations can name the plugin's class.
 */
export class SessionDeviceRecord extends recordOf(
	blueprintOf((ctx) => ({
		label: ctx.optional.string,
		address: ctx.optional.string,
	})),
) {}

/** A `label` and an `address`, for the option `device`. */
const SessionDevice: IRecordPlugin<
	typeof SessionDeviceRecord,
	"sessionDevice"
> = keepPluginKeys(
	recordPluginOf("sessionDevice", SessionDeviceRecord, {
		description:
			"Where a session was opened, as the request said it: a label (the user agent) and an address, kept by the option device of login.",
	}),
);

/**
 * The last sign-in link of an `email`, one row for each: digests of its token
 * (`digest`) and of the cookie of the browser that asked for it (`browser`),
 * when it was asked for and expires, and how many `uses` it had, added to by
 * `increment`. The entity of the repository given as `links` to
 * `emailLinkSend` and `emailLinkFinish` has it.
 *
 * @public Exported so declarations can name the plugin's class.
 */
export class EmailLinkRecord extends recordOf(
	blueprintOf((ctx) => ({
		email: ctx.email,
		digest: ctx.string,
		browser: ctx.string,
		requestedAt: ctx.dateTime,
		expiresAt: ctx.dateTime,
		uses: ctx.integer,
	})),
	{
		unique: ["email", "digest"],
		sensitive: ["digest", "browser"],
		change: ["digest", "browser", "requestedAt", "expiresAt", "uses"],
	},
) {}

/** The last sign-in link of an email, for `links`. */
const EmailLink: IRecordPlugin<typeof EmailLinkRecord, "emailLink"> =
	keepPluginKeys(
		recordPluginOf("emailLink", EmailLinkRecord, {
			description:
				"The last sign-in link of an email, stored as digests: for the option links of the email link.",
		}),
	);

/**
 * The last link sent to an account for one `purpose` (a password reset, the
 * verification of an email, the change to another): the account (`subject`),
 * the `email` it was sent to, the `digest` of its token, when it was asked for
 * and expires, and its `uses`. The link of a change has a `seal` too, a digest
 * of the email and the password it was asked with. An account has one row for
 * each purpose (`slot`, derived). The entity of the repository given as
 * `links` to the use cases of a password reset and of a verified email has it.
 *
 * @public Exported so declarations can name the plugin's class.
 */
export class AccountLinkRecord extends recordOf(
	blueprintOf((ctx) => ({
		purpose: ctx.string,
		subject: OwnerId,
		slot: ctx.string,
		email: ctx.email,
		digest: ctx.string,
		requestedAt: ctx.dateTime,
		expiresAt: ctx.dateTime,
		uses: ctx.integer,
		seal: ctx.optional.string,
	})),
	{
		unique: ["slot", "digest"],
		sensitive: ["digest", "seal"],
		change: ["email", "digest", "requestedAt", "expiresAt", "uses", "seal"],
		derive: {
			slot: copying(["purpose", "subject"], ({ purpose, subject }) =>
				accountSlotOf(purpose, subject),
			),
		},
	},
) {}

/** The last link sent to an account, for `links`. */
const AccountLink: IRecordPlugin<typeof AccountLinkRecord, "accountLink"> =
	keepPluginKeys(
		recordPluginOf("accountLink", AccountLinkRecord, {
			description:
				"The last link sent to an account for one purpose, stored as a digest: for the option links of a password reset and of a verified email.",
		}),
	);

/**
 * When the owner of an account proved to have its `email` (`emailVerifiedAt`),
 * for an entity that is `authenticatable` too. Only `emailVerifyFinish` sets
 * it: no entity may list it in `change`, and no input takes it.
 *
 * @public Exported so declarations can name the plugin's class.
 */
export class VerifiableRecord extends recordOf(
	blueprintOf((ctx) => ({ emailVerifiedAt: ctx.optional.dateTime })),
) {
	/** Whether the owner of the account proved to have its email. */
	get isEmailVerified(): boolean {
		return this.emailVerifiedAt !== undefined;
	}
}

/** An `emailVerifiedAt`, with `isEmailVerified`. */
const Verifiable: IRecordPlugin<typeof VerifiableRecord, "verifiable"> =
	keepPluginKeys(
		recordPluginOf("verifiable", VerifiableRecord, {
			description:
				"When the owner of an account proved to have its email, set only by emailVerifyFinish, with isEmailVerified.",
		}),
	);

/**
 * The second factor of the account `subject`, one row for each: the `secret`
 * of its codes, there when it is on, and the `pending` one that waits for its
 * first code; the `step` of the last code used; digests of the `recovery`
 * codes that are left and of the `challenge` of the last sign-in; and when it
 * was turned on (`confirmedAt`). The secrets are sensitive, and stored as they
 * are, since a code cannot be checked with a digest: an entity with
 * `encrypted: ["secret", "pending"]` stores them encrypted. No key has `change`, so no
 * input takes one. The entity of the repository given as `factors` to `login`
 * and to the use cases of a second factor has it.
 *
 * @public Exported so declarations can name the plugin's class.
 */
export class SecondFactorRecord extends recordOf(
	blueprintOf((ctx) => ({
		subject: ctx.string,
		secret: ctx.optional.string,
		pending: ctx.optional.string,
		pendingSeal: ctx.optional.string,
		pendingUntil: ctx.optional.dateTime,
		step: ctx.integer,
		recovery: ctx.list.optional.string,
		challenge: ctx.string,
		challengeSeal: ctx.optional.string,
		challengeUntil: ctx.optional.dateTime,
		confirmedAt: ctx.optional.dateTime,
	})),
	{
		unique: ["subject", "challenge"],
		sensitive: [
			"secret",
			"pending",
			"pendingSeal",
			"step",
			"recovery",
			"challenge",
			"challengeSeal",
		],
	},
) {
	/** Whether a sign-in to the account asks for a code. */
	get isOn(): boolean {
		return this.secret !== undefined;
	}

	/** Sets what a use case of the second factor leaves. @internal */
	keep(values: Readonly<Record<string, unknown>>): this {
		for (const [key, value] of Object.entries(values)) {
			this.set(key as "subject", value as string);
		}
		return this;
	}
}

/** The second factor of an account, for `factors`. */
const SecondFactor: IRecordPlugin<typeof SecondFactorRecord, "secondFactor"> =
	keepPluginKeys(
		recordPluginOf("secondFactor", SecondFactorRecord, {
			description:
				"The second factor of an account: the secret of its codes, sensitive (list secret and pending in encrypted to store them so), and digests of its recovery codes; for the option factors of login.",
		}),
	);

/** The unique key of the account of a provider; as JSON, `a:b` and `c` are not `a` and `b:c`. @internal */
export const identityOf = (issuer: string, subject: string): string =>
	JSON.stringify([issuer, subject]);

/**
 * An account of an identity provider that signs in to one of the application:
 * the `issuer` and the `subject` it has there, the account it is of
 * (`userId`), and `identity`, derived from the first two, so that one account
 * of a provider is of one account here. It has no email, which may change
 * hands. No key has `change`, so no input takes one. The entity of the
 * repository given as `identities` to `oauthCallback` and `oauthLink` has it.
 *
 * @public Exported so declarations can name the plugin's class.
 */
export class IdentityRecord extends recordOf(
	blueprintOf((ctx) => ({
		issuer: ctx.string,
		subject: ctx.string,
		userId: OwnerId,
		identity: ctx.string,
	})),
	{
		unique: ["identity"],
		sensitive: ["subject", "identity"],
		derive: {
			identity: copying(["issuer", "subject"], ({ issuer, subject }) =>
				identityOf(issuer, subject),
			),
		},
	},
) {}

/** An account of an identity provider, for `identities`. @internal */
export const Identity: IRecordPlugin<typeof IdentityRecord, "identity"> =
	keepPluginKeys(
		recordPluginOf("identity", IdentityRecord, {
			description:
				"An account of an identity provider (issuer, subject) and the account it signs in to (userId): for the option identities of oauthCallback and oauthLink.",
		}),
	);

/**
 * Who is in a team: the team, the account, its role and `membership`, which
 * names both, so that an account is once in a team whatever repository
 * stores it. `role` has no `change`, so no input takes it: `assignRole` sets
 * it. The entity of the repository given as `members` to `teamOf` has it.
 *
 * @public Exported so declarations can name the plugin's class.
 */
export class TeamMemberRecord extends recordOf(
	blueprintOf((ctx) => ({
		teamId: OwnerId,
		memberId: OwnerId,
		role: ctx.string,
		membership: ctx.string,
	})),
	{
		unique: ["membership"],
		derive: {
			membership: copying(["teamId", "memberId"], ({ teamId, memberId }) =>
				membershipOf(teamId, memberId),
			),
		},
	},
) {
	/** Gives the member another role. */
	assignRole(role: string): this {
		return this.set("role", role);
	}
}

/** The role of an account in a team, for `teamOf`. */
const TeamMember: IRecordPlugin<typeof TeamMemberRecord, "teamMember"> =
	keepPluginKeys(
		recordPluginOf("teamMember", TeamMemberRecord, {
			description:
				"The role of an account in a team: for the members of teamOf.",
		}),
	);

/**
 * An invitation of an email to a team, with the role it gives: at most one in
 * each team (`invitation`, derived). `digest` is that of the secret of its
 * link, set by `seal` when it is sent. No key has `change`, so no input takes
 * one. The entity of the repository given as `invitations` to `teamOf` has it.
 *
 * @public Exported so declarations can name the plugin's class.
 */
export class TeamInvitationRecord extends recordOf(
	blueprintOf((ctx) => ({
		teamId: OwnerId,
		email: ctx.email,
		role: ctx.string,
		invitedBy: OwnerId,
		expiresAt: ctx.dateTime,
		digest: ctx.optional.string,
		invitation: ctx.string,
	})),
	{
		unique: ["invitation"],
		sensitive: ["digest"],
		derive: {
			invitation: copying(["teamId", "email"], ({ teamId, email }) =>
				membershipOf(teamId, email),
			),
		},
	},
) {
	/** Sets what is stored of the secret of its link, in place of the one before. */
	seal(digest: string): this {
		return this.set("digest", digest);
	}
}

/** An invitation of an email to a team, for `teamOf`. */
const TeamInvitation: IRecordPlugin<
	typeof TeamInvitationRecord,
	"teamInvitation"
> = keepPluginKeys(
	recordPluginOf("teamInvitation", TeamInvitationRecord, {
		description:
			"An invitation of an email to a team: for the invitations of teamOf.",
	}),
);

/**
 * An API key: the `digest` of its secret, never the key itself; `prefix`,
 * the start of the key, which tells it from another; its `scopes`; the
 * subject of who made it (`createdBy`); and when it expires and was revoked.
 * `apiKeyCreate` makes one, and no input changes these keys. The entity of
 * the repository of `auth.apiKey` has it.
 *
 * @public Exported so declarations can name the plugin's class.
 */
export class ApiKeyRecord extends recordOf(
	blueprintOf((ctx) => ({
		digest: ctx.string,
		prefix: ctx.string,
		scopes: ctx.list.string,
		createdBy: ctx.string,
		expiresAt: ctx.optional.dateTime,
		revokedAt: ctx.optional.dateTime,
	})),
	{ sensitive: ["digest"] },
) {
	/** Whether `revoke` was called. */
	get isRevoked(): boolean {
		return this.revokedAt !== undefined;
	}

	/** Sets `revokedAt` to `at`, now by default; the first date stays. */
	revoke(at: string = now()): this {
		return this.isRevoked ? this : this.set("revokedAt", at);
	}
}

/** An API key, stored as a digest, with `revoke` and `isRevoked`. */
const ApiKey: IRecordPlugin<typeof ApiKeyRecord, "apiKey"> = keepPluginKeys(
	recordPluginOf("apiKey", ApiKeyRecord, {
		description: "An API key, stored as a digest.",
	}),
);

/** The standard plugins, by name: what the context of `options.plugins` holds. */
export interface StdPlugins {
	readonly publishable: typeof Publishable;
	readonly archivable: typeof Archivable;
	readonly taggable: typeof Taggable;
	readonly ownable: typeof Ownable;
	readonly authenticatable: typeof Authenticatable;
	readonly verifiable: typeof Verifiable;
	readonly session: typeof Session;
	readonly sessionDevice: typeof SessionDevice;
	readonly emailLink: typeof EmailLink;
	readonly accountLink: typeof AccountLink;
	readonly secondFactor: typeof SecondFactor;
	readonly identity: typeof Identity;
	readonly teamMember: typeof TeamMember;
	readonly teamInvitation: typeof TeamInvitation;
	readonly apiKey: typeof ApiKey;
}

/**
 * The keys the standard plugins add, for `encrypted` of an entity: written by
 * hand, as computing them would cost the type check of every entity.
 */
export type StdPluginKey =
	| "publishedAt"
	| "archivedAt"
	| "tags"
	| "ownerId"
	| "email"
	| "password"
	| "emailVerifiedAt"
	| "subject"
	| "generation"
	| "label"
	| "address"
	| "digest"
	| "browser"
	| "requestedAt"
	| "expiresAt"
	| "uses"
	| "purpose"
	| "slot"
	| "seal"
	| "secret"
	| "pending"
	| "pendingSeal"
	| "pendingUntil"
	| "step"
	| "recovery"
	| "challenge"
	| "challengeSeal"
	| "challengeUntil"
	| "confirmedAt"
	| "teamId"
	| "memberId"
	| "role"
	| "membership"
	| "invitedBy"
	| "invitation"
	| "prefix"
	| "scopes"
	| "createdBy"
	| "revokedAt"
	| "issuer"
	| "userId"
	| "identity";

/**
 * The standard plugins, by name, for `options.plugins` to pick from, as
 * `(ctx) => [ctx.publishable, ctx.taggable]`, and to resolve their
 * descriptors.
 */
export const StdRecordPlugins: IRecordPluginCatalog<Readonly<StdPlugins>> =
	recordPluginCatalogOf(
		Publishable,
		Archivable,
		Taggable,
		Ownable,
		Authenticatable,
		Verifiable,
		Session,
		SessionDevice,
		EmailLink,
		AccountLink,
		SecondFactor,
		Identity,
		TeamMember,
		TeamInvitation,
		ApiKey,
	);
