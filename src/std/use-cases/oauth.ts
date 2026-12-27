import { jwtOf, jwtOptionsIssue } from "../../core/auth/jwt";
import { newSecret } from "../../core/auth/secret";
import type { DescribedJwtOptions } from "../../core/auth/types/jwt.interface";
import { optionalOf } from "../../core/blueprint/optional";
import { Exception } from "../../core/exception/exception";
import { type ILogger, Logger } from "../../core/logger/logger";
import { Unauthenticated } from "../../core/output/exceptions";
import { parseField } from "../../core/parse/parse";
import { derivedFrom } from "../../core/record/derived-keys";
import { ownInputOf, withSecretKeys } from "../../core/record/mask";
import { recordedClassOf } from "../../core/record/name";
import { hasPlugin } from "../../core/record/plugin";
import { RepositoryConcurrencyConflict } from "../../core/repository/exceptions";
import {
	EmailNotVerified,
	IdentityProviderFailed,
	UseCaseEntityConflict,
	UseCaseEntityNotFound,
	UseCaseInvalidCredentials,
} from "../../core/use-case/exceptions";
import { onceMade, useCasePluginOf } from "../../core/use-case/plugin";
import { isPlain } from "../../core/use-case/steps/references";
import { useCaseTargetOf } from "../../core/use-case/target";
import type {
	UseCaseCompilation,
	UseCaseTargetInfo,
} from "../../core/use-case/types/plugin.interface";
import { Email } from "../properties/contact";
import { idKeyOf } from "../properties/identity";
import { BooleanProperty, StringProperty } from "../properties/primitives";
import { identityOf } from "../record-plugins";
import { sealOf } from "./account-link";
import { attemptsContextOf, passwordAttemptsOf } from "./attempts";
import {
	challengedOf,
	liveOf,
	notInTokens,
	type RunOptions,
	recordVerifier,
	refuseIdempotent,
	secretAnswer,
	TOKEN_KEYS,
	tokensOf,
	verifiedLoginOf,
} from "./auth";
import { builtFrom } from "./derived";
import { createOf } from "./email-link";
import { guardDoor } from "./factor-store";
import {
	closedByReset,
	identitiesIn,
	identitiesOf,
	LINK_ACTIONS,
	SIGN_IN_ACTIONS,
} from "./identity-store";
import { type Profile, type Provider, providerOf } from "./oauth-provider";
import { isTaken, postRouteOf, type Row, Secret } from "./sent-link";
import { deviceOf } from "./session-device";
import { endSession, sessionsOf } from "./session-store";
import {
	asOf,
	checkOptions,
	distinct,
	errorOf,
	fields,
	metaOf,
	type Options,
	type Owner,
	ownerOf,
	type Step,
} from "./shared";
import type {
	OAuthCallbackMaker,
	OAuthLinkMaker,
	OAuthLinkStartMaker,
	OAuthStartMaker,
} from "./types";
import { holdsPassword, propertyNameOf } from "./verified";

/**
 * The cookie that ties an answer of a provider to the browser that asked. As
 * that of the email link, no other host can set it. `lax`, since the browser
 * comes back from the provider.
 */
const COOKIE = "__Host-oauth";
/** The key of the response and of the input the cookie holds. */
const FLOW = "flow";
/** How long a sign-in with a provider may take, in seconds. */
const LIFE = 600;
/** How long the account another call is making is waited for, in ms, a try each. */
const AGAIN = [10, 40];
/** The longest code, state or issuer that is looked at. */
const LONGEST = 4096;

/** What a flow is for: the cookie of one is refused by the other. */
type Purpose = "sign-in" | "link";
type Account = Row & { readonly id: string | number };

/** What the cookie holds, besides the state. */
interface Flow {
	readonly verifier: string;
	readonly nonce: string;
	readonly account: string | undefined;
	readonly seal: string | undefined;
}

interface Accounts {
	findById(id: unknown): Promise<Account | undefined>;
	create(entity: object): Promise<Account>;
	delete(id: unknown): Promise<unknown>;
}

/** Tells the log, by its id alone, of a row that a use case stored and could not delete again. */
const notTakenBack =
	(
		what: "account" | "identity",
		{ dependencies }: RunOptions,
		useCase: string,
		entity: string,
		id: unknown,
	) =>
	(failure: unknown): void =>
		(dependencies.logger as ILogger).warn(`${what}-not-taken-back`, {
			useCase,
			entity,
			id,
			error: (failure as Error)?.name ?? "Error",
		});

const accountsIn = ({ dependencies }: RunOptions) =>
	dependencies.repository as Accounts;

/** By entity, the provider each page a provider sends the browser back to is of. */
const pages = new WeakMap<object, Map<string, string>>();

/**
 * Throws `UseCaseUnavailable` when two providers send the browser back to the
 * same page: the code of one would be sent to the other.
 */
function guardPage(
	target: UseCaseTargetInfo,
	options: Options,
	name: string,
): void {
	const entity = recordedClassOf(target.entity);
	const { redirectUri } = options.provider as Options;
	// Written in any way, a page is the same one; that of a variable is its name.
	const page =
		typeof redirectUri === "string"
			? new URL(redirectUri).href
			: JSON.stringify(redirectUri);
	const other = pages.get(entity)?.get(page);
	if (other !== undefined && other !== name) {
		target.unavailable(
			"another provider of this entity has the same provider.redirectUri: give each provider a page of its own, or the code of one could be sent to the other",
		);
	}
	onceMade(target, () => {
		const known = pages.get(entity) ?? new Map<string, string>();
		pages.set(entity, known.set(page, name));
	});
}

/** What the four use cases share, checked: the provider and the cookie of `purpose`. */
function flowOf(
	target: UseCaseTargetInfo,
	options: Options,
	purpose: Purpose,
	source: string,
) {
	refuseIdempotent(
		target,
		options,
		"idempotent stores the answer and a digest of the input, and this one holds secrets",
	);
	if (target.scope) {
		target.unavailable(
			"its repository has a scope, and a provider does not say a tenant: use a repository without one",
		);
	}
	const provider: Provider = providerOf(target, options, source);
	guardPage(target, options, provider.name);
	const bad = jwtOptionsIssue(
		options.token,
		"the option token",
		TOKEN_KEYS,
		true,
	);
	if (bad !== undefined) {
		return target.unavailable(
			`${bad} It is the same login takes: its secret signs the cookie of the flow`,
		);
	}
	const { secret, algorithm, issuer } =
		options.token as unknown as DescribedJwtOptions;
	const jwt = jwtOf({
		secret,
		expiresIn: LIFE,
		...(algorithm === undefined ? {} : { algorithm }),
		...(issuer === undefined ? {} : { issuer }),
	});
	// No access nor refresh token has this use, and this is neither.
	const use = `oauth:${purpose}:${target.entityName}`;

	/** The address of the provider and the cookie of a new flow, for `account` when it links one. */
	const begin = async (account?: Account) => {
		const state = newSecret();
		const secrets = { verifier: newSecret(), nonce: newSecret() };
		const url = await provider.authorizationUrl(state, secrets);
		return {
			url,
			[FLOW]: await jwt.sign(
				{
					subject: state,
					claims: {
						idp: await provider.mark(),
						...secrets,
						...(account === undefined
							? {}
							: {
									account: idKeyOf(account.id),
									seal: await sealOf(account),
								}),
					},
				},
				{ use },
			),
		};
	};

	/** The flow of `cookie`, when `state` is its own and it is of this provider. */
	const opened = async (
		cookie: string | undefined,
		state: string | undefined,
	): Promise<Flow | undefined> => {
		if (!cookie || !state || cookie.length > LONGEST) return undefined;
		try {
			const { subject, claims = {} } = await jwt.verify(cookie, { use });
			return subject === state && claims.idp === (await provider.mark())
				? (claims as unknown as Flow)
				: undefined;
		} catch (error) {
			if (error instanceof Exception && error.is(Unauthenticated)) {
				return undefined;
			}
			throw error;
		}
	};

	/** Who the provider says came back with `input`; nothing is asked of it for another flow. */
	const finish = async (
		input: Readonly<Record<string, string | undefined>>,
		allows: (flow: Flow) => boolean = () => true,
	): Promise<{ profile: Profile; flow: Flow } | undefined> => {
		const { code, state, iss } = input;
		const flow = await opened(input[FLOW], state);
		if (!flow || !code || code.length > LONGEST || !allows(flow)) {
			return undefined;
		}
		const profile = await provider.profileOf(code, flow, iss);
		return profile && { profile, flow };
	};

	return { begin, finish };
}

/** The route of a use case of the flow: a `post`, with the cookie the option cannot take away. */
function routeOf(
	target: UseCaseTargetInfo,
	options: Options,
	side: "start" | "finish",
): UseCaseCompilation["route"] {
	const given = postRouteOf(
		target,
		options,
		"it takes a code or sets a cookie, and provider.redirectUri is a page that posts the code and the state it gets",
	);
	const named = (key: "cookie" | "setCookie"): Options => {
		const value = given[key];
		if (value === undefined) return {};
		if (!isPlain(value)) {
			return target.unavailable(`route.${key} must be an object`);
		}
		if (Object.hasOwn(value, FLOW)) {
			return target.unavailable(
				`route.${key}.${FLOW} is the cookie that ties the answer of the provider to the browser that asked: the use case sets it`,
			);
		}
		return value;
	};
	return {
		...given,
		...(side === "start"
			? {}
			: { cookie: { ...named("cookie"), [FLOW]: COOKIE } }),
		// Emptied when a flow ends, which removes the cookie.
		setCookie: {
			...named("setCookie"),
			[FLOW]: {
				name: COOKIE,
				httpOnly: true,
				secure: true,
				sameSite: "lax",
				path: "/",
				maxAge: LIFE,
			},
		},
	} as unknown as UseCaseCompilation["route"];
}

/** What comes back from the provider, posted by the page. Optional, so that a call without a part is refused as any other. */
const answerInput = () =>
	ownInputOf(
		fields(() => ({
			code: optionalOf(Secret),
			state: optionalOf(Secret),
			iss: optionalOf(StringProperty),
			[FLOW]: optionalOf(Secret),
		})),
		["code", "state", FLOW],
	);

const startResponse = () =>
	secretAnswer(fields(() => ({ url: StringProperty, [FLOW]: Secret })));

/** The identity of `profile`, `undefined` when none is stored. */
async function identityFor(
	{ issuer, subject }: Profile,
	run: RunOptions,
): Promise<Row | undefined> {
	const row = await identitiesIn(run).findByIdentity(
		identityOf(issuer, subject),
	);
	// A store may match without regard to case.
	return row?.issuer === issuer && row.subject === subject
		? liveOf(row)
		: undefined;
}

/** The option `owner` of what links an account: the caller itself. */
function callerOf(target: UseCaseTargetInfo, options: Options): Owner {
	const owner = ownerOf(target, options);
	return owner?.plan.key === "id"
		? owner
		: target.unavailable(
				'it needs the option owner: { key: "id", context }, the context key that holds the id of the caller, whose account alone it links',
			);
}

/** The steps that load the account of the caller as `account`. */
const callerSteps = (
	owner: Owner,
	notFound: ReturnType<typeof errorOf>,
): Step[] => [
	{
		find: "repository.findById",
		args: [`$context.${owner.context}`],
		as: "item",
	},
	{ run: "liveAccount", fn: liveOf, args: ["$item"], as: "account" },
	{ ensure: "exists", value: "$account", error: notFound },
];

/**
 * Refuses an account whose email nobody proved to have: who registered it
 * with the email of someone else would stay in once that person takes it.
 */
const provenSteps = (verifiable: boolean): Step[] =>
	verifiable
		? [
				{
					ensure: "exists",
					value: "$account.emailVerifiedAt",
					error: EmailNotVerified,
				},
			]
		: [];

/** Gives the address of a provider where to sign in. */
export const oauthStart = useCasePluginOf<"oauthStart", OAuthStartMaker>(
	"oauthStart",
	{
		description:
			"Gives the address where to sign in with an identity provider, and sets the cookie of the browser. Experimental.",
		compile: (target, options) => {
			checkOptions(target, options, ["provider", "token"]);
			const meta = metaOf(target, options, "OauthStart");
			const { begin } = flowOf(target, options, "sign-in", meta.name as string);
			return {
				...meta,
				postOnly: true,
				route: routeOf(target, options, "start"),
				blueprint: fields(() => ({})),
				response: startResponse(),
				errors: [IdentityProviderFailed],
				steps: [
					{ run: "beginFlow", fn: () => begin(), as: "begun" },
					{ return: { url: "$begun.url", [FLOW]: `$begun.${FLOW}` } },
				],
			};
		},
	},
);

/** Signs in with what a provider answered. */
export const oauthCallback = useCasePluginOf<
	"oauthCallback",
	OAuthCallbackMaker
>("oauthCallback", {
	description:
		"Takes what the provider of oauthStart gave, with that cookie, and answers as login for the account linked to it, or a new one with create. Experimental.",
	requires: { actions: ["findById"] },
	compile: (target, options) => {
		checkOptions(target, options, [
			"as",
			"provider",
			"identities",
			"token",
			"sessions",
			"device",
			"create",
			"verified",
			"factors",
		]);
		const meta = metaOf(target, options, "OauthCallback");
		const name = meta.name as string;
		const { finish } = flowOf(target, options, "sign-in", name);
		const identities = identitiesOf(target, options, SIGN_IN_ACTIONS);
		closedByReset(target, "signs", identities, name);
		const verified = verifiedLoginOf(target, options);
		const sessions = sessionsOf(target, options);
		const tokens = tokensOf(target, options, "OauthCallback", sessions);
		const values = createOf(target, options, undefined);
		const emailPlan = target.fields.find(({ key }) => key === "email");
		if (values) {
			if (!target.actions.includes("delete")) {
				target.unavailable(
					'with create, the repository needs the action "delete": an account whose identity was not stored is taken back',
				);
			}
			if (target.deletion === "soft") {
				target.unavailable(
					'create does not go with deletion: "soft": an account whose identity was not stored is taken back, and one that stays keeps its email',
				);
			}
			if (verified) {
				target.unavailable(
					"create does not go with verified: a provider does not set emailVerifiedAt, and the use cases that do are of an entity with a password, so an account it makes could never sign in",
				);
			}
			if (emailPlan) {
				if (propertyNameOf(emailPlan) !== "email" || !emailPlan.unique) {
					target.unavailable(
						'with create, its key "email" must be of the email property and unique (unique: ["email"]): one email would be two accounts',
					);
				}
				notInTokens(
					target,
					[
						"email",
						...derivedFrom(target.entity, ["email"], Object.keys(values)),
					],
					name,
				);
			}
		}
		const invalid = errorOf(
			target,
			options,
			"invalid",
			UseCaseInvalidCredentials,
		);
		const conflict = errorOf(
			target,
			options,
			"conflict",
			UseCaseEntityConflict,
		);
		const device = deviceOf(target, options, sessions);
		const signedIn = challengedOf(target, options, tokens, sessions, device);
		const { factors } = signedIn;
		// A provider is one factor: the other is asked for too.
		guardDoor(target, name, {
			factors,
			version: tokens?.version?.key,
			challenges: factors !== undefined,
		});
		if (Object.hasOwn(signedIn.response.properties, FLOW)) {
			target.unavailable(`the option as cannot be "${FLOW}"`);
		}

		/**
		 * A new account for `profile`, with the email it proved, and its
		 * identity; `taken` tells which of the two another one has.
		 */
		const created = async (
			{ issuer, subject, email }: Profile,
			run: RunOptions,
		): Promise<{
			readonly item?: Account;
			readonly taken?: "email" | "identity";
		}> => {
			if (!values) return {};
			const proved =
				emailPlan && email !== undefined
					? parseField(Email, email, ["email"], name)
					: undefined;
			const known =
				proved === undefined || proved.issues !== undefined
					? undefined
					: proved.value;
			// Without one that is proven, there is nobody to make.
			if (emailPlan && !emailPlan.optional && known === undefined) return {};
			const repository = accountsIn(run);
			let item: Account;
			try {
				item = await repository.create(
					builtFrom(
						target,
						{
							...structuredClone(values),
							...(known === undefined ? {} : { email: known }),
						},
						name,
						Object.keys(values),
					),
				);
			} catch (error) {
				if (isTaken(error)) return { taken: "email" };
				throw error;
			}
			try {
				await identitiesIn(run).create({ issuer, subject, userId: item.id });
			} catch (error) {
				// An account nobody could sign in to. In a transaction that this
				// ended the store refuses it, and takes it back by itself.
				await repository
					.delete(item.id)
					.catch(
						notTakenBack("account", run, name, target.entityName, item.id),
					);
				if (isTaken(error)) return { taken: "identity" };
				throw error;
			}
			return { item };
		};

		const resettable = holdsPassword(target);
		/** The account `profile` signs in to; `{}` when that one is gone, `undefined` when it has none. */
		const held = async (
			profile: Profile,
			run: RunOptions,
		): Promise<{ readonly item?: Account } | undefined> => {
			const identity = await identityFor(profile, run);
			if (!identity) return undefined;
			const { userId } = identity as { readonly userId: string | number };
			const item = liveOf(await accountsIn(run).findById(userId));
			if (!item) return {};
			// A reset of the password between the two reads removed it, and the
			// tokens would carry the version of after.
			return resettable && !(await identityFor(profile, run)) ? {} : { item };
		};

		const accountOf = async (
			input: Readonly<Record<string, string | undefined>>,
			run: RunOptions,
		): Promise<{ readonly item?: Account; readonly taken?: true }> => {
			const profile = (await finish(input))?.profile;
			if (!profile) return {};
			const known = await held(profile, run);
			if (known) return known;
			const { item, taken } = await created(profile, run);
			if (item) return { item };
			if (taken === undefined) return {};
			// By another call of the same person, which may still be storing the
			// identity. In a transaction that this ended, nothing can be read.
			for (const wait of [0, ...AGAIN]) {
				if (wait > 0) await new Promise((done) => setTimeout(done, wait));
				const made = await held(profile, run).catch(() => undefined);
				if (made) return made;
			}
			// Never joined to the one that has the email: whoever made it may not
			// have it, and who comes from the provider may not either.
			return taken === "email" ? { taken: true } : {};
		};

		if (tokens) recordVerifier(sessions, target, tokens.verifyRefresh);
		const { return: answer } = signedIn.steps.at(-1) as {
			readonly return: object;
		};
		return {
			...meta,
			postOnly: true,
			route: routeOf(target, options, "finish"),
			blueprint: answerInput(),
			response: secretAnswer(
				fields(() => ({
					...signedIn.response.properties,
					[FLOW]: StringProperty,
				})),
				asOf(target, options),
			),
			...attemptsContextOf(device),
			dependencies: {
				repository: target.repository,
				identities,
				...(sessions ? { sessions } : {}),
				...(factors ? { factors } : {}),
				...(values ? { logger: Logger } : {}),
			},
			errors: distinct(
				invalid,
				...(values ? [conflict] : []),
				IdentityProviderFailed,
				...(verified ? [EmailNotVerified] : []),
				...(factors ? [RepositoryConcurrencyConflict] : []),
			),
			steps: [
				{ run: "accountOf", fn: accountOf, args: ["$input"], as: "found" },
				...(values
					? [{ ensure: "absent", value: "$found.taken", error: conflict }]
					: []),
				{ ensure: "exists", value: "$found.item", error: invalid },
				...(verified
					? [
							{
								ensure: "exists",
								value: "$found.item.emailVerifiedAt",
								error: EmailNotVerified,
							},
						]
					: []),
				{
					run: "account",
					fn: (item: Account) => item,
					args: ["$found.item"],
					as: "item",
				},
				...signedIn.steps.slice(0, -1),
				{ return: { ...answer, [FLOW]: "" } },
			],
		};
	},
});

/** Gives the caller the address of a provider where to sign in, to link its account. */
export const oauthLinkStart = useCasePluginOf<
	"oauthLinkStart",
	OAuthLinkStartMaker
>("oauthLinkStart", {
	description:
		"As oauthStart, for a caller that adds a provider to its account; asks for its password when it has one. Experimental.",
	requires: { actions: ["findById"] },
	compile: (target, options) => {
		checkOptions(target, options, ["provider", "token", "owner", "attempts"]);
		const meta = metaOf(target, options, "OauthLinkStart");
		const { begin } = flowOf(target, options, "link", meta.name as string);
		const owner = callerOf(target, options);
		const password = hasPlugin(target.entity, "authenticatable");
		const verifiable = hasPlugin(target.entity, "verifiable");
		if (!password && holdsPassword(target)) {
			target.unavailable(
				"its entity keeps a password it cannot check: use the authenticatable plugin",
			);
		}
		if (password !== (options.attempts !== undefined)) {
			target.unavailable(
				password
					? "it takes the password of the account, whose tries are counted: it needs the option attempts: { max: 5, window: { minutes: 15 } }"
					: "the option attempts counts wrong passwords, and its entity keeps none",
			);
		}
		const tries = passwordAttemptsOf(
			target,
			options.attempts,
			meta.name as string,
		);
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
			context: fields(() => ({ [owner.context]: owner.field })),
			postOnly: true,
			route: routeOf(target, options, "start"),
			blueprint: password
				? withSecretKeys(
						fields(() => ({ currentPassword: StringProperty })),
						["currentPassword"],
					)
				: fields(() => ({})),
			response: startResponse(),
			dependencies: { repository: target.repository, ...tries.dependencies },
			errors: distinct(
				notFound,
				IdentityProviderFailed,
				...(password ? [invalid] : []),
				...(verifiable ? [EmailNotVerified] : []),
				...tries.errors,
			),
			steps: [
				...callerSteps(owner, notFound),
				...(password
					? [
							...tries.take,
							{
								invoke: "$account",
								method: "verifyPassword",
								args: ["$input.currentPassword"],
								as: "matches",
							},
							{ ensure: "true", value: "$matches", error: invalid },
							...tries.settle,
						]
					: []),
				...provenSteps(verifiable),
				{
					run: "beginFlow",
					fn: (account: Account) => begin(account),
					args: ["$account"],
					as: "begun",
				},
				{ return: { url: "$begun.url", [FLOW]: `$begun.${FLOW}` } },
			],
		};
	},
});

/** Links the account of a provider to that of the caller. */
export const oauthLink = useCasePluginOf<"oauthLink", OAuthLinkMaker>(
	"oauthLink",
	{
		description:
			"Links what the provider of oauthLinkStart gave to the account of the caller. Experimental.",
		requires: { actions: ["findById"] },
		compile: (target, options) => {
			checkOptions(target, options, [
				"provider",
				"identities",
				"token",
				"owner",
			]);
			const meta = metaOf(target, options, "OauthLink");
			const name = meta.name as string;
			const { finish } = flowOf(target, options, "link", name);
			const identities = identitiesOf(target, options, LINK_ACTIONS);
			const rowsName = useCaseTargetOf(identities).entityName;
			closedByReset(target, "signs", identities, name);
			const verifiable = hasPlugin(target.entity, "verifiable");
			const owner = callerOf(target, options);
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
			const conflict = errorOf(
				target,
				options,
				"conflict",
				UseCaseEntityConflict,
			);
			/** Links it: `linked`, `taken` when it is of another account, `undefined` for any refusal. */
			const link = async (
				account: Account,
				input: Readonly<Record<string, string | undefined>>,
				run: RunOptions,
			): Promise<"linked" | "taken" | undefined> => {
				const mine = idKeyOf(account.id);
				const seal = await sealOf(account);
				// Asked by this account, with the email and the password it has now.
				const done = await finish(
					input,
					(flow) => flow.account === mine && flow.seal === seal,
				);
				if (!done) return undefined;
				const held = async () => {
					const row = await identityFor(done.profile, run);
					return (
						row &&
						(idKeyOf(row.userId as string | number) === mine
							? "linked"
							: "taken")
					);
				};
				const before = await held();
				if (before) return before;
				/** Whether the account still has the password and the email it asked with. */
				const same = async () => {
					const now = liveOf(await accountsIn(run).findById(account.id));
					return now !== undefined && (await sealOf(now)) === seal;
				};
				if (!(await same())) return undefined;
				const { issuer, subject } = done.profile;
				let row: Row;
				try {
					row = await identitiesIn(run).create({
						issuer,
						subject,
						userId: account.id,
					});
				} catch (error) {
					// By another call since it was read: the same one, tried again, tells.
					if (isTaken(error)) return "taken";
					throw error;
				}
				// A password that was reset meanwhile removed those stored before
				// this one.
				if (await same()) return "linked";
				await endSession(identitiesIn(run), row.id).catch(
					notTakenBack("identity", run, name, rowsName, row.id),
				);
				return undefined;
			};
			return {
				...meta,
				context: fields(() => ({ [owner.context]: owner.field })),
				postOnly: true,
				route: routeOf(target, options, "finish"),
				blueprint: answerInput(),
				response: secretAnswer(
					fields(() => ({
						done: BooleanProperty,
						[FLOW]: StringProperty,
					})),
					"done",
				),
				dependencies: {
					repository: target.repository,
					identities,
					logger: Logger,
				},
				errors: distinct(
					notFound,
					invalid,
					conflict,
					IdentityProviderFailed,
					...(verifiable ? [EmailNotVerified] : []),
				),
				steps: [
					...callerSteps(owner, notFound),
					...provenSteps(verifiable),
					{
						run: "linkIdentity",
						fn: link,
						args: ["$account", "$input"],
						as: "linked",
					},
					{ ensure: "exists", value: "$linked", error: invalid },
					{
						ensure: "equals",
						value: "$linked",
						other: "linked",
						error: conflict,
					},
					{ return: { done: true, [FLOW]: "" } },
				],
			};
		},
	},
);
