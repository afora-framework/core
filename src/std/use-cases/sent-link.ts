import { Type } from "typebox";
import {
	EntitySettings,
	generatesIds,
	isVersionedEntityClass,
} from "../../core/entity/abstract-entity";
import { Exception } from "../../core/exception/exception";
import { propertyOf } from "../../core/property/property";
import { hasPlugin } from "../../core/record/plugin";
import {
	RepositoryConcurrencyConflict,
	RepositoryUniqueViolation,
} from "../../core/repository/exceptions";
import { isRepository } from "../../core/repository/repository";
import { inspectRepository } from "../../core/repository/state";
import type { AnyRepository } from "../../core/repository/types/repository.interface";
import { isPlain } from "../../core/use-case/steps/references";
import { useCaseTargetOf } from "../../core/use-case/target";
import type { UseCaseTargetInfo } from "../../core/use-case/types/plugin.interface";
import { isNotFound } from "./session-store";
import type { Options } from "./shared";
import { propertyNameOf } from "./verified";

// What the use cases that send a link by email share: the page it opens, the
// message, and the row that keeps the digest of its secret. The secret itself
// is in `core/auth/secret`.

/** A text no answer, log or description shows: a secret of a link. */
export const Secret = propertyOf({
	name: "secret",
	schema: Type.String(),
	default: "demo",
	sensitive: true,
});

/** A stored date as a time to compare. */
export const timeOf = (value: unknown): number =>
	new Date(value as string).getTime();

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

/** The option `url`, or the one `named`, checked, as a function that reads the variable of `{ env }` when it is needed. */
export function pageOf(
	target: UseCaseTargetInfo,
	options: Options,
	named = "url",
): () => string {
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
			`the option ${named} ${issue}, or { env } naming the variable that holds it: it is configuration, never the host of a request`,
		);
	}
	return () => url as string;
}

/** What the option `mail` gives: only what a link needs of a mail service. */
export interface MailSender {
	send(message: object): Promise<unknown>;
}

/**
 * The `from`, `subject` and `text` of the message, checked. The text has
 * `holds`, where the link or the code goes; with `null`, they are the
 * `noticeSubject` and `noticeText` of a message that opens nothing.
 */
export function messageOf(
	target: UseCaseTargetInfo,
	options: Options,
	defaults: { readonly subject: string; readonly text: string },
	holds: "{link}" | "{code}" | null = "{link}",
) {
	const [subjectKey, textKey] =
		holds === null ? ["noticeSubject", "noticeText"] : ["subject", "text"];
	const {
		from,
		[subjectKey]: subject = defaults.subject,
		[textKey]: text = defaults.text,
	} = options;
	for (const [key, value] of [
		["from", from],
		[subjectKey, subject],
		[textKey, text],
	] as const) {
		if (key === "from" && value === undefined) continue;
		if (typeof value !== "string" || value === "") {
			target.unavailable(`the option ${key} must be a text that is not empty`);
		}
	}
	if (holds !== null && !(text as string).includes(holds)) {
		target.unavailable(
			`the option text must have ${holds}, where the ${holds.slice(1, -1)} goes`,
		);
	}
	if (holds === null && /\{(link|code)\}/.test(text as string)) {
		target.unavailable(
			`the option ${textKey} cannot have {link}: a notice says what happened, and opens nothing`,
		);
	}
	return {
		...(from === undefined ? {} : { from: from as string }),
		subject: subject as string,
		text: text as string,
	};
}

/** The name and, when it is a number, the code of a failed send: its message may quote the message sent, which has the token. */
export function failureOf(error: unknown): string {
	const name =
		error instanceof Exception
			? error.name
			: (error as Error)?.constructor?.name;
	const code = (error as { readonly details?: { readonly code?: unknown } })
		?.details?.code;
	return `${name ?? "Error"}${Number.isInteger(code) ? ` ${code}` : ""}`;
}

export type Row = Readonly<Record<string, unknown>>;

/** The row of a link, as the steps change it. */
export interface Link extends Row {
	readonly change: Readonly<Record<string, (value: unknown) => unknown>>;
}

/** What the steps write the rows of the links with. */
export interface LinkRows {
	create(values: object): Promise<Row>;
	/** Writes only the version that was read, as the entity is versioned. */
	update(link: Link): Promise<Row>;
}

export const isTaken = (error: unknown): boolean =>
	error instanceof Exception && error.is(RepositoryUniqueViolation);

/** Whether a write was refused because another one changed the row since it was read. */
export const isConflict = (error: unknown): boolean =>
	error instanceof Exception && error.is(RepositoryConcurrencyConflict);

/** How many times a link is stored again when another write came first, before the job itself is. */
const STORE_TRIES = 5;

/**
 * Keeps `values` in the one row `find` gives, in place of the link before, or
 * makes it with `keys`; `false` when a link asked for later is there. Reads
 * again when another one was stored since: it may be a newer one.
 */
export async function storeNewest(
	repository: LinkRows,
	find: () => Promise<Link | undefined>,
	keys: Row,
	values: Row,
	tries = STORE_TRIES,
): Promise<boolean> {
	try {
		const link = await find();
		if (!link) {
			await repository.create({ ...keys, ...values });
			return true;
		}
		if (timeOf(link.requestedAt) > timeOf(values.requestedAt)) return false;
		for (const [key, value] of Object.entries(values)) {
			await link.change[key]?.(value);
		}
		await repository.update(link);
		return true;
	} catch (error) {
		const again = isTaken(error) || isConflict(error) || isNotFound(error);
		if (!again || tries <= 1) throw error;
		return storeNewest(repository, find, keys, values, tries - 1);
	}
}

/**
 * Uses `link` in one conditional write of the provider, of the version just
 * read; `false` when another use, or a newer link, came first.
 */
export async function usedOnce(
	repository: LinkRows,
	link: Link,
): Promise<boolean> {
	try {
		await link.change.uses?.(1);
		await repository.update(link);
		return true;
	} catch (error) {
		if (isConflict(error) || isNotFound(error)) return false;
		throw error;
	}
}

/**
 * What the use cases of a link need of the entity: no tenant, since nothing
 * says it to a job nor to a link opened later; and an `email` of the `email`
 * property, so that the one asked for and the one stored are written alike.
 */
export function checkMailable(target: UseCaseTargetInfo): void {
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

/** The option `links`, checked: a repository of a versioned entity with `plugin`, without a scope. */
export function linkRowsOf(
	target: UseCaseTargetInfo,
	options: Options,
	{
		plugin,
		keys,
		actions,
		reused,
	}: {
		readonly plugin: string;
		/** The keys the use cases give a link; the entity cannot require another. */
		readonly keys: readonly string[];
		readonly actions: readonly string[];
		/** Why a row cannot expire. */
		readonly reused: string;
	},
): AnyRepository {
	const given = options.links;
	const info = isRepository(given) ? inspectRepository(given) : undefined;
	if (!info || !hasPlugin(info.entity, plugin)) {
		return target.unavailable(
			`the option links must be a repository of an entity with the ${plugin} plugin (plugins: (ctx) => [ctx.${plugin}])`,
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
			`the entity of the option links declares expires: ${reused}, so remove the old ones yourself`,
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
			!keys.includes(plan.key) &&
			(plan.identity ? plan.key === "id" && !generatesIds(info.entity) : true),
	);
	if (extra.length > 0) {
		return target.unavailable(
			`the entity of the option links requires ${extra.map((plan) => `"${plan.key}"`).join(", ")}, which nothing gives a new link: make it optional`,
		);
	}
	return given as AnyRepository;
}

/** The route of a use case that takes a secret or an email: a `post`, with the input in the body. */
export function postRouteOf(
	target: UseCaseTargetInfo,
	options: Options,
	why: string,
): Readonly<Record<string, unknown>> & { readonly method: "post" } {
	const { route } = options;
	if (route !== undefined && !isPlain(route)) {
		return target.unavailable("the option route must be a route");
	}
	const given = (route ?? { method: "post" }) as Record<string, unknown>;
	if (String(given.method).toLowerCase() !== "post") {
		return target.unavailable(`its route must be a post: ${why}`);
	}
	if (
		(Array.isArray(given.query) && given.query.length > 0) ||
		String(given.path ?? "").includes("{")
	) {
		return target.unavailable(
			"its route must take the input in the body: a URL is kept in logs and in the history of the browser",
		);
	}
	return given as { readonly method: "post" };
}
