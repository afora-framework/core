import { digestOfSecret, isSecret, newSecret } from "../../core/auth/secret";
import { optionalOf } from "../../core/blueprint/optional";
import { currentTime } from "../../core/clock";
import { generatesIds } from "../../core/entity/abstract-entity";
import { derivedSourcesOf } from "../../core/record/derived-keys";
import { ownInputOf } from "../../core/record/mask";
import { RepositoryConcurrencyConflict } from "../../core/repository/exceptions";
import type { AnyRepository } from "../../core/repository/types/repository.interface";
import {
	EmailLinkNotSent,
	UseCaseInvalidCredentials,
} from "../../core/use-case/exceptions";
import { useCasePluginOf } from "../../core/use-case/plugin";
import { isService } from "../../core/use-case/service";
import { isPlain } from "../../core/use-case/steps/references";
import type {
	UseCaseCompilation,
	UseCaseTargetInfo,
} from "../../core/use-case/types/plugin.interface";
import type { UseCaseDependency } from "../../core/use-case/use-case";
import { Email } from "../properties/contact";
import { BooleanProperty, StringProperty } from "../properties/primitives";
import { DateTime } from "../properties/time";
import { attemptsContextOf, attemptsOf } from "./attempts";
import {
	challengedOf,
	liveOf,
	type RunOptions,
	recordVerifier,
	refuseIdempotent,
	tokensOf,
} from "./auth";
import { builtFrom } from "./derived";
import { guardDoor } from "./factor-store";
import {
	checkMailable,
	failureOf,
	isTaken,
	type Link,
	type LinkRows,
	linkRowsOf,
	type MailSender,
	messageOf,
	pageOf,
	postRouteOf,
	type Row,
	Secret,
	storeNewest,
	timeOf,
	usedOnce,
} from "./sent-link";
import { deviceOf } from "./session-device";
import { sessionsOf } from "./session-store";
import {
	checkOptions,
	distinct,
	errorOf,
	fields,
	hooksOf,
	joinDependencies,
	metaOf,
	type Options,
	valuesOf,
} from "./shared";
import type {
	EmailLinkFinishMaker,
	EmailLinkSendMaker,
	EmailLinkStartMaker,
} from "./types";
import { holdsPassword, verifiedOf } from "./verified";

/**
 * The cookie that ties a link to the browser that asked for it. `__Host-`
 * makes the browser refuse it without `Secure`, with a `Domain` or with
 * another `Path`, so no other host can set it.
 */
const COOKIE = "__Host-email-link";
/** The key of the response of `emailLinkStart` and of the input of `emailLinkFinish` the cookie holds. */
const BROWSER = "browser";
/** What a repository of links must declare, by the use case that calls it. */
const SEND_ACTIONS = ["findByEmail", "create", "update"];
const FINISH_ACTIONS = ["findByDigest", "update"];
/** The keys the use cases give a link; the entity cannot require another. */
const LINK_KEYS = [
	"email",
	"digest",
	"browser",
	"requestedAt",
	"expiresAt",
	"uses",
];
/** The life of a link, in seconds: 15 minutes, and an hour at most. */
const LIFE = 15 * 60;
const LONGEST_LIFE = 60 * 60;

const SUBJECT = "Your sign-in link";
const TEXT =
	"Open this link to sign in:\n\n{link}\n\nIt works once, for a short time, and only in the browser where you asked for it. If you did not ask for it, ignore this message.";

/** What is stored of a secret, for one use and one entity. */
const digestOf = (
	use: "token" | "browser",
	entityName: string,
	secret: string,
): Promise<string> => digestOfSecret(`email-link:${use}:${entityName}`, secret);

const textOf = (time: number): string => new Date(time).toISOString();

/** The repository of the links, as the steps call it. */
interface LinksRepository extends LinkRows {
	findByEmail(email: string): Promise<Link | undefined>;
	findByDigest(digest: string): Promise<Link | undefined>;
}

/** The repository of the entity that signs in, as the steps call it. */
interface AccountsRepository {
	findByEmail(email: string): Promise<Row | undefined>;
	create(entity: object): Promise<Row>;
}

/** The option `links`, checked: a repository of an entity with the `emailLink` plugin, without a scope. */
const linksOf = (
	target: UseCaseTargetInfo,
	options: Options,
	actions: readonly string[],
): AnyRepository =>
	linkRowsOf(target, options, {
		plugin: "emailLink",
		keys: LINK_KEYS,
		actions,
		reused: "the row of an email is used again by its next link",
	});

/** Whether a link sent to `email` signs in to `account`. */
const opensFor = (
	account: Row,
	email: string,
	verified: string | undefined,
): boolean =>
	// Compared here too: a store may match without regard to case or accents.
	account.email === email &&
	(verified === undefined || account[verified] === email);

/**
 * The option `create` of `emailLinkFinish`, checked: the values of the entity
 * it makes besides its email; `undefined` when it makes none.
 */
export function createOf(
	target: UseCaseTargetInfo,
	options: Options,
	verified: string | undefined,
): Row | undefined {
	const { create } = options;
	if (create === undefined || create === false) return undefined;
	if (
		create !== true &&
		!(isPlain(create) && Object.keys(create).every((key) => key === "values"))
	) {
		return target.unavailable(
			"the option create must be true or { values }: the entity gets the email that was proven and those values, and nothing from the caller",
		);
	}
	if (!target.actions.includes("create")) {
		return target.unavailable(
			'with create, the repository needs the action "create"',
		);
	}
	if (holdsPassword(target)) {
		return target.unavailable(
			"create cannot make an entity that keeps a password, since nobody chose one: sign up with register",
		);
	}
	const values =
		create === true ? {} : valuesOf(target, create as Options, "values");
	for (const key of ["email", ...(verified === undefined ? [] : [verified])]) {
		if (Object.hasOwn(values, key)) {
			target.unavailable(`create.values.${key} is the email that was proven`);
		}
	}
	const derived = derivedSourcesOf(target.entity);
	const missing = target.fields.filter(
		(plan) =>
			!plan.optional &&
			!derived.has(plan.key) &&
			plan.key !== "email" &&
			!Object.hasOwn(values, plan.key) &&
			(plan.identity
				? plan.key === "id" && !generatesIds(target.entity)
				: true),
	);
	if (missing.length > 0) {
		return target.unavailable(
			`create needs a value for the required ${missing.map((plan) => `"${plan.key}"`).join(", ")}: give it in create.values, or make it optional`,
		);
	}
	return values;
}

/**
 * The route of a use case of the link: a `post`, since a mail scanner opens
 * every link with a GET, with the cookie the option cannot take away.
 */
function routeOf(
	target: UseCaseTargetInfo,
	options: Options,
	side: "cookie" | "setCookie",
	cookie: unknown,
): UseCaseCompilation["route"] {
	const given = postRouteOf(
		target,
		options,
		"a link is opened by mail scanners too, so a get consumes nothing",
	);
	const named = given[side];
	if (named !== undefined && !isPlain(named)) {
		return target.unavailable(`route.${side} must be an object`);
	}
	if (named !== undefined && Object.hasOwn(named, BROWSER)) {
		return target.unavailable(
			`route.${side}.${BROWSER} is the cookie that ties the link to the browser that asked for it: the use case sets it`,
		);
	}
	return {
		...given,
		[side]: { ...named, [BROWSER]: cookie },
	} as unknown as UseCaseCompilation["route"];
}

/** The life of a link, the option `expiresIn`, in seconds. */
function lifeOf(target: UseCaseTargetInfo, options: Options): number {
	const { expiresIn = LIFE } = options;
	if (
		!Number.isInteger(expiresIn) ||
		(expiresIn as number) < 60 ||
		(expiresIn as number) > LONGEST_LIFE
	) {
		return target.unavailable(
			`the option expiresIn must be a whole number of seconds from 60 to ${LONGEST_LIFE}`,
		);
	}
	return expiresIn as number;
}

/** Asks for a sign-in link. */
export const emailLinkStart = useCasePluginOf<
	"emailLinkStart",
	EmailLinkStartMaker
>("emailLinkStart", {
	description:
		"Asks for a sign-in link: enqueues the job that sends it and sets the cookie of the browser. The same answer for any email. Experimental.",
	requires: { actions: ["findByEmail"] },
	compile: (target, options) => {
		checkOptions(target, options, [
			"job",
			"expiresIn",
			"attempts",
			"before",
			"dependencies",
			"throws",
		]);
		refuseIdempotent(target, options);
		checkMailable(target);
		const { job } = options;
		if (typeof job !== "string" || job === "") {
			return target.unavailable(
				"the option job must name the job of the application that runs emailLinkSend: the email is sent outside the time of the answer, which would tell who has an account",
			);
		}
		const life = lifeOf(target, options);
		const hooks = hooksOf(target, options);
		const meta = metaOf(target, options, "EmailLinkStart");
		const attempts = attemptsOf(target, options, meta.name as string);
		return {
			...meta,
			...attemptsContextOf(attempts),
			postOnly: true,
			route: routeOf(target, options, "setCookie", {
				name: COOKIE,
				httpOnly: true,
				secure: true,
				sameSite: "strict",
				path: "/",
				maxAge: life,
			}),
			blueprint: fields(() => ({ email: target.field("email").field })),
			response: fields(() => ({ [BROWSER]: Secret })),
			dependencies: joinDependencies(target, {}, hooks),
			errors: distinct(...attempts.errors, ...hooks.throws),
			steps: [
				...attempts.take,
				...hooks.before(),
				{
					run: "newBrowser",
					fn: async () => {
						const browser = newSecret();
						const now = currentTime();
						return {
							browser,
							digest: await digestOf("browser", target.entityName, browser),
							requestedAt: textOf(now),
							expiresAt: textOf(now + life * 1000),
						};
					},
					as: "asked",
				},
				// The payload is stored in clear: it has the digest of the cookie,
				// and no token, which only the job makes.
				{
					enqueue: job,
					input: {
						email: `${hooks.input}.email`,
						browser: "$asked.digest",
						requestedAt: "$asked.requestedAt",
						expiresAt: "$asked.expiresAt",
					},
				},
				{ return: { [BROWSER]: "$asked.browser" } },
			],
		};
	},
});

/** Makes a link and sends it, as the job of `emailLinkStart`. */
export const emailLinkSend = useCasePluginOf<
	"emailLinkSend",
	EmailLinkSendMaker
>("emailLinkSend", {
	description:
		"Makes the link emailLinkStart asked for and sends it: the run of its job, refused when called otherwise. Experimental.",
	requires: { actions: ["findByEmail"] },
	compile: (target, options) => {
		checkOptions(target, options, [
			"links",
			"mail",
			"url",
			"from",
			"subject",
			"text",
			"signUp",
			"verified",
		]);
		refuseIdempotent(target, options);
		if (options.route !== undefined) {
			target.unavailable(
				"it is the run of a job, which nobody calls over HTTP: it has no route",
			);
		}
		checkMailable(target);
		const meta = metaOf(target, options, "EmailLinkSend");
		const links = linksOf(target, options, SEND_ACTIONS);
		const verified = verifiedOf(target, options, meta.name as string);
		const page = pageOf(target, options);
		const message = messageOf(target, options, {
			subject: SUBJECT,
			text: TEXT,
		});
		const { mail, signUp = false } = options;
		if (!isService(mail)) {
			return target.unavailable(
				"the option mail must be a service with send, as Mail of @afora/mail",
			);
		}
		if (typeof signUp !== "boolean") {
			return target.unavailable("the option signUp must be a boolean");
		}
		const invalid = errorOf(
			target,
			options,
			"invalid",
			UseCaseInvalidCredentials,
		);

		const send = async (
			asked: Readonly<
				Record<"email" | "browser" | "requestedAt" | "expiresAt", string>
			>,
			{ dependencies }: RunOptions,
		): Promise<void> => {
			const { email, browser, requestedAt, expiresAt } = asked;
			// A job that ran late, or that was tried until now: the cookie is gone.
			if (timeOf(expiresAt) <= currentTime()) return;
			const accounts = dependencies.repository as AccountsRepository;
			const account = liveOf(await accounts.findByEmail(email));
			if (account ? !opensFor(account, email, verified) : !signUp) return;
			const repository = dependencies.links as LinksRepository;
			const url = page();
			const token = newSecret();
			const values = {
				digest: await digestOf("token", target.entityName, token),
				browser,
				requestedAt,
				expiresAt,
				uses: 0,
			};
			const stored = await storeNewest(
				repository,
				() => repository.findByEmail(email),
				{ email },
				values,
			);
			if (!stored) return;
			try {
				await (dependencies.mail as MailSender).send({
					...message,
					to: email,
					// In the fragment, which no server gets nor logs. As a function:
					// a replacement text would read `$`.
					text: message.text.replaceAll(
						"{link}",
						() => `${url}#token=${token}`,
					),
				});
			} catch (error) {
				throw new EmailLinkNotSent({
					source: meta.name as string,
					details: { failure: failureOf(error) },
				});
			}
		};

		return {
			...meta,
			// The payload of its job: the email, which the job cannot do without,
			// and the digest of the cookie.
			blueprint: ownInputOf(
				fields(() => ({
					email: Email,
					browser: StringProperty,
					requestedAt: DateTime,
					expiresAt: DateTime,
				})),
			),
			response: fields(() => ({ done: BooleanProperty })),
			dependencies: {
				repository: target.repository,
				links,
				mail: mail as UseCaseDependency,
			},
			errors: distinct(invalid, EmailLinkNotSent),
			steps: [
				// Called from outside, it would tell by its time who has an account.
				{ ensure: "exists", value: "$delivery.id", error: invalid },
				{ run: "sendLink", fn: send, args: ["$input"] },
				{ return: { done: true } },
			],
		};
	},
});

/** Signs in with the token of a link and the cookie of the browser that asked for it. */
export const emailLinkFinish = useCasePluginOf<
	"emailLinkFinish",
	EmailLinkFinishMaker
>("emailLinkFinish", {
	description:
		"Uses a sign-in link once, with the cookie of the browser that asked for it, and answers as login. Experimental.",
	requires: { actions: ["findByEmail"] },
	compile: (target, options) => {
		checkOptions(target, options, [
			"as",
			"links",
			"token",
			"sessions",
			"device",
			"create",
			"verified",
			"factors",
		]);
		refuseIdempotent(target, options);
		checkMailable(target);
		const meta = metaOf(target, options, "EmailLinkFinish");
		const links = linksOf(target, options, FINISH_ACTIONS);
		const verified = verifiedOf(target, options, meta.name as string);
		const values = createOf(target, options, verified);
		const sessions = sessionsOf(target, options);
		const tokens = tokensOf(target, options, "EmailLinkFinish", sessions);
		if (!tokens) {
			return target.unavailable(
				"it needs the option token, the same login takes: a link is used once, and the token is what stays",
			);
		}
		const invalid = errorOf(
			target,
			options,
			"invalid",
			UseCaseInvalidCredentials,
		);
		const device = deviceOf(target, options, sessions);
		const signedIn = challengedOf(target, options, tokens, sessions, device);
		const { factors } = signedIn;
		// A mailbox is one factor: the link asks for the other too.
		guardDoor(target, meta.name as string, {
			factors,
			version: tokens.version?.key,
			challenges: factors !== undefined,
		});

		/** Uses the link of `token` once and gives its email; `undefined` for any refusal. */
		const useLink = async (
			token: string,
			browser: string | undefined,
			{ dependencies }: RunOptions,
		): Promise<string | undefined> => {
			if (!isSecret(token) || !isSecret(browser)) return undefined;
			const repository = dependencies.links as LinksRepository;
			const digest = await digestOf("token", target.entityName, token);
			const link = await repository.findByDigest(digest);
			if (
				!link ||
				link.digest !== digest ||
				link.browser !==
					(await digestOf("browser", target.entityName, browser as string)) ||
				link.uses !== 0 ||
				timeOf(link.expiresAt) <= currentTime()
			) {
				return undefined;
			}
			// Of two uses, however close, one is refused, and so is the use of a
			// link that a newer one replaced, which stays as it is.
			return (await usedOnce(repository, link))
				? (link.email as string)
				: undefined;
		};

		/** The entity `email` signs in to, made when `create` allows. */
		const accountOf = async (
			email: string,
			{ dependencies }: RunOptions,
		): Promise<Row | undefined> => {
			const repository = dependencies.repository as AccountsRepository;
			const found = await repository.findByEmail(email);
			if (found) {
				// One that was deleted still holds the email: none is made for it.
				const account = liveOf(found);
				return account && opensFor(account, email, verified)
					? account
					: undefined;
			}
			if (!values) return undefined;
			try {
				return await repository.create(
					builtFrom(
						target,
						{
							...structuredClone(values),
							email,
							...(verified === undefined ? {} : { [verified]: email }),
						},
						meta.name,
						// What the use case sets is never derived from the email.
						Object.keys(values),
					),
				);
			} catch (error) {
				// Made by someone else since it was read: not known to be theirs.
				if (isTaken(error)) {
					return undefined;
				}
				throw error;
			}
		};

		const compilation: UseCaseCompilation = {
			...meta,
			postOnly: true,
			route: routeOf(target, options, "cookie", COOKIE),
			blueprint: ownInputOf(
				fields(() => ({
					token: Secret,
					// Optional, so that a call without the cookie is refused as any other.
					[BROWSER]: optionalOf(Secret),
				})),
			),
			response: signedIn.response,
			...attemptsContextOf(device),
			dependencies: {
				repository: target.repository,
				links,
				...(sessions ? { sessions } : {}),
				...(factors ? { factors } : {}),
			},
			errors: [invalid, ...(factors ? [RepositoryConcurrencyConflict] : [])],
			steps: [
				{
					run: "useLink",
					fn: useLink,
					args: ["$input.token", `$input.${BROWSER}`],
					as: "email",
				},
				{ ensure: "exists", value: "$email", error: invalid },
				{ run: "accountOf", fn: accountOf, args: ["$email"], as: "item" },
				{ ensure: "exists", value: "$item", error: invalid },
				...signedIn.steps,
			],
		};
		recordVerifier(sessions, target, tokens.verifyRefresh);
		return compilation;
	},
});
