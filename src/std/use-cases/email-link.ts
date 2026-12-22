import { Type } from "typebox";
import { fieldOf } from "../../core/blueprint/callable";
import { optionalOf } from "../../core/blueprint/optional";
import { currentTime } from "../../core/clock";
import {
	EntitySettings,
	generatesIds,
	isVersionedEntityClass,
} from "../../core/entity/abstract-entity";
import { Exception } from "../../core/exception/exception";
import { isProperty } from "../../core/property/is-property";
import { propertyOf } from "../../core/property/property";
import { derivedSourcesOf } from "../../core/record/derived-keys";
import { hasPlugin } from "../../core/record/plugin";
import {
	RepositoryConcurrencyConflict,
	RepositoryUniqueViolation,
} from "../../core/repository/exceptions";
import { isRepository } from "../../core/repository/repository";
import { inspectRepository } from "../../core/repository/state";
import type { AnyRepository } from "../../core/repository/types/repository.interface";
import {
	EmailLinkNotSent,
	UseCaseInvalidCredentials,
} from "../../core/use-case/exceptions";
import { useCasePluginOf } from "../../core/use-case/plugin";
import { isService } from "../../core/use-case/service";
import { isPlain } from "../../core/use-case/steps/references";
import { useCaseTargetOf } from "../../core/use-case/target";
import type {
	UseCaseCompilation,
	UseCaseFieldPlan,
	UseCaseTargetInfo,
} from "../../core/use-case/types/plugin.interface";
import type { UseCaseDependency } from "../../core/use-case/use-case";
import { Email } from "../properties/contact";
import { BooleanProperty, StringProperty } from "../properties/primitives";
import { DateTime } from "../properties/time";
import { attemptsContextOf, attemptsOf } from "./attempts";
import {
	isNotFound,
	type RunOptions,
	recordVerifier,
	refuseIdempotent,
	sessionsOf,
	signedInOf,
	tokensOf,
} from "./auth";
import { builtFrom } from "./derived";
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
import { noVerifiedInInput } from "./verified";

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
/** How many times a link is stored again when another write came first, before the job itself is. */
const STORE_TRIES = 5;
/** The life of a link, in seconds: 15 minutes, and an hour at most. */
const LIFE = 15 * 60;
const LONGEST_LIFE = 60 * 60;

const SUBJECT = "Your sign-in link";
const TEXT =
	"Open this link to sign in:\n\n{link}\n\nIt works once, for a short time, and only in the browser where you asked for it. If you did not ask for it, ignore this message.";

/** A text no answer, log or description shows: the two secrets of a link. */
const Secret = propertyOf({
	name: "secret",
	schema: Type.String(),
	default: "demo",
	sensitive: true,
});

/** 32 bytes in base64url, as `newSecret` writes them. */
const SECRET = /^[A-Za-z0-9_-]{43}$/;

/** 32 random bytes of Web Crypto: never the source of `configure({ random })`, which may be seeded. */
function newSecret(): string {
	const bytes = crypto.getRandomValues(new Uint8Array(32));
	return btoa(String.fromCharCode(...bytes))
		.replaceAll("+", "-")
		.replaceAll("/", "_")
		.replaceAll("=", "");
}

/** What is stored of a secret: its SHA-256, for one use and one entity. */
async function digestOf(
	use: "token" | "browser",
	entityName: string,
	secret: string,
): Promise<string> {
	const digest = await crypto.subtle.digest(
		"SHA-256",
		new TextEncoder().encode(`email-link:${use}:${entityName}:${secret}`),
	);
	return [...new Uint8Array(digest)]
		.map((byte) => byte.toString(16).padStart(2, "0"))
		.join("");
}

const timeOf = (value: unknown): number => new Date(value as string).getTime();
const textOf = (time: number): string => new Date(time).toISOString();

type Row = Readonly<Record<string, unknown>>;

/** An entity of `emailLink`, as the steps change it. */
interface Link extends Row {
	readonly change: Readonly<Record<string, (value: unknown) => unknown>>;
}

/** The repository of the links, as the steps call it. */
interface LinksRepository {
	findByEmail(email: string): Promise<Link | undefined>;
	findByDigest(digest: string): Promise<Link | undefined>;
	create(values: object): Promise<Row>;
	/** Writes only the version that was read, as the entity is versioned. */
	update(link: Link): Promise<Row>;
}

/** The repository of the entity that signs in, as the steps call it. */
interface AccountsRepository {
	findByEmail(email: string): Promise<Row | undefined>;
	create(entity: object): Promise<Row>;
}

const isTaken = (error: unknown): boolean =>
	error instanceof Exception && error.is(RepositoryUniqueViolation);

/** Whether a write was refused because another one changed the row since it was read. */
const isConflict = (error: unknown): boolean =>
	error instanceof Exception && error.is(RepositoryConcurrencyConflict);

/** The property of the field of `plan`, by name. */
function propertyNameOf(plan: UseCaseFieldPlan): string | undefined {
	const property = fieldOf(plan.field);
	return isProperty(property) ? property.type.name : undefined;
}

/**
 * What the three use cases need of the entity: no tenant, since nothing says
 * it to a job nor to a link opened later; and an `email` of the `email`
 * property, so that the one asked for and the one stored are written alike.
 */
function checkEntity(target: UseCaseTargetInfo): void {
	if (target.scope) {
		target.unavailable(
			"its repository has a scope, and a link sent by email does not say a tenant: use a repository without one",
		);
	}
	if (propertyNameOf(target.field("email")) !== "email") {
		target.unavailable(
			'its key "email" must be of the email property, which trims and lowercases it: two spellings of an address would be two accounts',
		);
	}
}

/** The option `links`, checked: a repository of an entity with the `emailLink` plugin, without a scope. */
function linksOf(
	target: UseCaseTargetInfo,
	options: Options,
	actions: readonly string[],
): AnyRepository {
	const given = options.links;
	const info = isRepository(given) ? inspectRepository(given) : undefined;
	if (!info || !hasPlugin(info.entity, "emailLink")) {
		return target.unavailable(
			"the option links must be a repository of an entity with the emailLink plugin (plugins: (ctx) => [ctx.emailLink])",
		);
	}
	const missing = actions.filter((action) => !info.actions.includes(action));
	if (missing.length > 0) {
		return target.unavailable(
			`the repository of the option links lacks the action ${missing.map((action) => `"${action}"`).join(", ")} (it needs ${actions.map((action) => `"${action}"`).join(", ")})`,
		);
	}
	if (info.scope !== undefined) {
		return target.unavailable(
			"the repository of the option links has a scope, and a link sent by email does not say a tenant: use a repository without one",
		);
	}
	const { [EntitySettings]: settings } = info.entity as unknown as {
		readonly [EntitySettings]?: { readonly expires?: unknown };
	};
	// A row past its date is read by nothing, and still holds its email.
	if (settings?.expires !== undefined) {
		return target.unavailable(
			"the entity of the option links declares expires: the row of an email is used again by its next link, so remove the old ones yourself",
		);
	}
	// Every write of a link is of the version it read: of two at once, one is refused.
	if (!isVersionedEntityClass(info.entity)) {
		return target.unavailable(
			"the entity of the option links must be versioned (versioned: true), so that a link is used once and an older one never takes the place of a newer one",
		);
	}
	const extra = useCaseTargetOf(given as AnyRepository).fields.filter(
		(plan) =>
			!plan.optional &&
			!LINK_KEYS.includes(plan.key) &&
			(plan.identity ? plan.key === "id" && !generatesIds(info.entity) : true),
	);
	if (extra.length > 0) {
		return target.unavailable(
			`the entity of the option links requires ${extra.map((plan) => `"${plan.key}"`).join(", ")}, which nothing gives a new link: make it optional`,
		);
	}
	return given as AnyRepository;
}

/** Whether the entity keeps a password, which someone else may have chosen. */
const holdsPassword = (target: UseCaseTargetInfo): boolean =>
	hasPlugin(target.entity, "authenticatable") ||
	target.fields.some((plan) =>
		["password", "plainPassword"].includes(propertyNameOf(plan) ?? ""),
	);

/**
 * The option `verified`, checked: the key that holds the email the owner of
 * the account proved to have. It is needed when an account may be in the
 * name of an email its owner does not have: one that keeps a password, made
 * by a register anyone may call, or one whose email may change.
 */
function verifiedOf(
	target: UseCaseTargetInfo,
	options: Options,
	by: string,
): string | undefined {
	const { verified } = options;
	if (verified === undefined) {
		if (holdsPassword(target)) {
			return target.unavailable(
				'its entity keeps a password, and whoever registered it may not have the email: name in the option verified the key that holds the proven email (verified: "verifiedEmail")',
			);
		}
		if (target.changeKeys.includes("email")) {
			return target.unavailable(
				'the email of its entity may change to one its owner does not have: name in the option verified the key that holds the proven email (verified: "verifiedEmail")',
			);
		}
		return undefined;
	}
	if (typeof verified !== "string") {
		return target.unavailable(
			"the option verified must name a key of the entity",
		);
	}
	const plan = target.field(verified);
	if (
		verified === "email" ||
		!plan.optional ||
		!plan.sensitive ||
		propertyNameOf(plan) !== "email"
	) {
		return target.unavailable(
			`verified "${verified}" must be an optional key of the email property, sensitive (sensitive: ["${verified}"]), so that update never takes it as input: it holds the email that was proven, not a yes or no`,
		);
	}
	noVerifiedInInput(target, "verified", [verified], by);
	return verified;
}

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
function createOf(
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
	const { route } = options;
	if (route !== undefined && !isPlain(route)) {
		return target.unavailable("the option route must be a route");
	}
	const given = (route ?? { method: "post" }) as Record<string, unknown>;
	if (String(given.method).toLowerCase() !== "post") {
		return target.unavailable(
			"its route must be a post: a link is opened by mail scanners too, so a get consumes nothing",
		);
	}
	const named = given[side];
	if (named !== undefined && !isPlain(named)) {
		return target.unavailable(`route.${side} must be an object`);
	}
	if (named !== undefined && Object.hasOwn(named, BROWSER)) {
		return target.unavailable(
			`route.${side}.${BROWSER} is the cookie that ties the link to the browser that asked for it: the use case sets it`,
		);
	}
	if (
		(Array.isArray(given.query) && given.query.length > 0) ||
		String(given.path ?? "").includes("{")
	) {
		return target.unavailable(
			"its route must take the input in the body: a URL is kept in logs and in the history of the browser",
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
		checkEntity(target);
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

/** The page a link opens: absolute, over https (http on this machine only), without credentials or a fragment. */
function pageIssue(url: unknown): string | undefined {
	const wrong =
		"must be an absolute https URL (http only for localhost), without credentials or a fragment";
	if (typeof url !== "string" || !URL.canParse(url)) return wrong;
	const { protocol, hostname, username, password } = new URL(url);
	const local = ["localhost", "127.0.0.1", "[::1]"].includes(hostname);
	return (protocol === "https:" || (protocol === "http:" && local)) &&
		username === "" &&
		password === "" &&
		!url.includes("#")
		? undefined
		: wrong;
}

/** The option `url`, checked, as a function that reads the variable of `{ env }` when a link is made. */
function pageOf(target: UseCaseTargetInfo, options: Options): () => string {
	const { url } = options;
	if (
		isPlain(url) &&
		Object.keys(url).join() === "env" &&
		typeof url.env === "string" &&
		url.env !== ""
	) {
		const name = url.env;
		return () => {
			const value = (
				globalThis as {
					process?: { env?: Record<string, string | undefined> };
				}
			).process?.env?.[name];
			const issue = pageIssue(value);
			return issue === undefined
				? (value as string)
				: target.unavailable(`the environment variable ${name} ${issue}`);
		};
	}
	const issue = pageIssue(url);
	if (issue !== undefined) {
		return target.unavailable(
			`the option url ${issue}, or { env } naming the variable that holds it: it is configuration, never the host of a request`,
		);
	}
	return () => url as string;
}

/** What the option `mail` gives: only what a link needs of a mail service. */
interface MailSender {
	send(message: object): Promise<unknown>;
}

/** The `from`, `subject` and `text` of the message, checked. */
function messageOf(target: UseCaseTargetInfo, options: Options) {
	const { from, subject = SUBJECT, text = TEXT } = options;
	for (const [key, value] of [
		["from", from],
		["subject", subject],
		["text", text],
	]) {
		if (key === "from" && value === undefined) continue;
		if (typeof value !== "string" || value === "") {
			target.unavailable(`the option ${key} must be a text that is not empty`);
		}
	}
	if (!(text as string).includes("{link}")) {
		target.unavailable("the option text must have {link}, where the link goes");
	}
	return {
		...(from === undefined ? {} : { from: from as string }),
		subject: subject as string,
		text: text as string,
	};
}

/** The name and, when it is a number, the code of a failed send: its message may quote the message sent, which has the token. */
function failureOf(error: unknown): string {
	const name =
		error instanceof Exception
			? error.name
			: (error as Error)?.constructor?.name;
	const code = (error as { readonly details?: { readonly code?: unknown } })
		?.details?.code;
	return `${name ?? "Error"}${Number.isInteger(code) ? ` ${code}` : ""}`;
}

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
		checkEntity(target);
		const meta = metaOf(target, options, "EmailLinkSend");
		const links = linksOf(target, options, SEND_ACTIONS);
		const verified = verifiedOf(target, options, meta.name as string);
		const page = pageOf(target, options);
		const message = messageOf(target, options);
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
			const account = await accounts.findByEmail(email);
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
			/** Keeps the link in the one row of its email, in place of the one before; `false` when a newer one is there. */
			const store = async (): Promise<boolean> => {
				const link = await repository.findByEmail(email);
				if (!link) {
					await repository.create({ email, ...values });
					return true;
				}
				if (timeOf(link.requestedAt) > timeOf(requestedAt)) return false;
				for (const [key, value] of Object.entries(values)) {
					await link.change[key]?.(value);
				}
				await repository.update(link);
				return true;
			};
			/** Reads again when another link was stored since: it may be a newer one. */
			const settle = async (tries: number): Promise<boolean> => {
				try {
					return await store();
				} catch (error) {
					const again =
						isTaken(error) || isConflict(error) || isNotFound(error);
					if (!again || tries <= 1) throw error;
					return settle(tries - 1);
				}
			};
			const stored = await settle(STORE_TRIES);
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
			blueprint: fields(() => ({
				email: Email,
				browser: StringProperty,
				requestedAt: DateTime,
				expiresAt: DateTime,
			})),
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
			"create",
			"verified",
		]);
		refuseIdempotent(target, options);
		checkEntity(target);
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
		const signedIn = signedInOf(target, options, tokens, sessions);

		/** Uses the link of `token` once and gives its email; `undefined` for any refusal. */
		const useLink = async (
			token: string,
			browser: string | undefined,
			{ dependencies }: RunOptions,
		): Promise<string | undefined> => {
			if (!SECRET.test(token) || !SECRET.test(browser ?? "")) return undefined;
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
			try {
				// One conditional write of the provider, of the version just read:
				// of two uses, however close, one is refused, and so is the use
				// of a link that a newer one replaced, which stays as it is.
				await link.change.uses?.(1);
				await repository.update(link);
			} catch (error) {
				if (isConflict(error) || isNotFound(error)) return undefined;
				throw error;
			}
			return link.email as string;
		};

		/** The entity `email` signs in to, made when `create` allows. */
		const accountOf = async (
			email: string,
			{ dependencies }: RunOptions,
		): Promise<Row | undefined> => {
			const repository = dependencies.repository as AccountsRepository;
			const account = await repository.findByEmail(email);
			if (account) {
				return opensFor(account, email, verified) ? account : undefined;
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
			blueprint: fields(() => ({
				token: Secret,
				// Optional, so that a call without the cookie is refused as any other.
				[BROWSER]: optionalOf(Secret),
			})),
			response: signedIn.response,
			dependencies: {
				repository: target.repository,
				links,
				...(sessions ? { sessions } : {}),
			},
			errors: [invalid],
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
