import { isApiKeySubject } from "../../core/auth/api-key";
import { listOf } from "../../core/blueprint/list";
import { optionalOf } from "../../core/blueprint/optional";
import { Forbidden, Unauthenticated } from "../../core/output/exceptions";
import { parseField } from "../../core/parse/parse";
import { ownInputOf } from "../../core/record/mask";
import { hasPlugin } from "../../core/record/plugin";
import { expiryKeyOf } from "../../core/repository/state";
import { type CallerOptions, readsCaller } from "../../core/use-case/caller";
import { UseCaseEntityNotFound } from "../../core/use-case/exceptions";
import { useCasePluginOf } from "../../core/use-case/plugin";
import type { UseCaseTargetInfo } from "../../core/use-case/types/plugin.interface";
import {
	BooleanProperty,
	Integer,
	StringProperty,
} from "../properties/primitives";
import { DateTime } from "../properties/time";
import {
	endSession,
	endSessionsOfAccount,
	isSessionOf,
	SESSION_CLAIM,
	type SessionsRepository,
	sessionsWhere,
} from "./session-store";
import {
	checkOptions,
	contextOf,
	distinct,
	errorOf,
	fields,
	idOf,
	metaOf,
	type Options,
	type Owner,
	ownerOf,
} from "./shared";
import type {
	SessionListMaker,
	SessionRevokeAllMaker,
	SessionRevokeMaker,
} from "./types";

/** The largest `limit` of `sessionList`. */
const MAX_LIMIT = 100;

type Row = Readonly<Record<string, unknown>>;

/** The option `owner`, checked: whose sessions they are is the `subject`. */
function callerOwnerOf(target: UseCaseTargetInfo, options: Options): Owner {
	const owner = ownerOf(target, options);
	return owner?.plan.key === "subject"
		? owner
		: target.unavailable(
				'it needs the option owner: { key: "subject", context }, the context key that holds the id of the caller, whose sessions alone it reaches',
			);
}

/**
 * The session `subject` calls with; `undefined` for a job, a call in process
 * and a token that names none. A key of an API has no session, and a token
 * whose session ended, alive until it expires, reaches no other.
 */
async function currentOf(
	target: UseCaseTargetInfo,
	name: string,
	subject: unknown,
	{ dependencies, principal }: CallerOptions,
): Promise<unknown> {
	if (principal === undefined) return undefined;
	if (isApiKeySubject(principal.subject)) {
		throw new Forbidden({ source: name, details: { reason: "apiKey" } });
	}
	const sid = principal.claims?.[SESSION_CLAIM];
	if (sid === undefined) return undefined;
	const repository = dependencies.repository as SessionsRepository;
	// An id of another form is that of no session.
	const known = parseField(idOf(target), sid, [SESSION_CLAIM], name);
	const session = known.issues
		? undefined
		: await repository.findById(known.value);
	if (!isSessionOf(session, subject)) {
		throw new Unauthenticated({ source: name });
	}
	return session.id;
}

const ERRORS = [Unauthenticated, Forbidden];

/** Gives the sessions of the caller. */
export const sessionList = useCasePluginOf<"sessionList", SessionListMaker>(
	"sessionList",
	{
		description:
			"Gives a page of the sessions of the caller, the last made first: when each was made, last used and ends, whether it is the one that calls, and the device when login keeps it; never a token. Experimental.",
		requires: {
			actions: ["findPage", "findById"],
			plugins: ["session"],
			reads: { repository: ["subject"] },
		},
		compile: (target, options) => {
			checkOptions(target, options, ["owner"]);
			const owner = callerOwnerOf(target, options);
			const expiry = expiryKeyOf(target.entity);
			if (expiry === undefined) {
				return target.unavailable(
					"its entity must have expires (expires: { after: { days: 30 } }): a session that never ends would stay in the list after its refresh token expired",
				);
			}
			const meta = metaOf(target, options, "SessionList");
			const kept = hasPlugin(target.entity, "sessionDevice")
				? ["label", "address"]
				: [];
			const list = async (
				subject: unknown,
				input: { readonly limit?: number; readonly offset?: number },
				run: CallerOptions,
			) => {
				const current = await currentOf(
					target,
					meta.name as string,
					subject,
					run,
				);
				const repository = run.dependencies.repository as {
					findPage(query: object): Promise<{
						readonly items: readonly Row[];
						readonly total: number;
						readonly limit: number;
						readonly offset: number;
					}>;
				};
				const { items, total, limit, offset } = await repository.findPage({
					where: sessionsWhere(subject),
					orderBy: [{ key: "createdAt", direction: "desc" }],
					limit: input.limit,
					offset: input.offset,
				});
				return {
					items: items.map((row) => ({
						id: row.id,
						createdAt: row.createdAt,
						// The write of a refresh stamps it, in the same one that uses the token.
						lastUsedAt: row.updatedAt ?? row.createdAt,
						expiresAt: row[expiry],
						current: current !== undefined && row.id === current,
						...Object.fromEntries(kept.map((key) => [key, row[key]])),
					})),
					total,
					limit,
					offset,
				};
			};
			return {
				...meta,
				blueprint: ownInputOf(
					fields(() => ({
						limit: optionalOf(Integer.with({ min: 0, max: MAX_LIMIT })),
						offset: optionalOf(
							Integer.with({ min: 0, max: Number.MAX_SAFE_INTEGER }),
						),
					})),
				),
				response: fields(() => ({
					items: listOf(
						fields(() => ({
							id: idOf(target),
							createdAt: DateTime,
							lastUsedAt: DateTime,
							expiresAt: optionalOf(DateTime),
							current: BooleanProperty,
							...Object.fromEntries(
								kept.map((key) => [key, optionalOf(StringProperty)]),
							),
						})) as never,
					),
					total: Integer,
					limit: Integer,
					offset: Integer,
				})),
				...contextOf(owner),
				dependencies: { repository: target.repository },
				errors: ERRORS,
				steps: [
					{
						run: "listSessions",
						fn: readsCaller(list),
						args: [`$context.${owner.context}`, "$input"],
						as: "page",
					},
					{
						return: {
							items: "$page.items",
							total: "$page.total",
							limit: "$page.limit",
							offset: "$page.offset",
						},
					},
				],
			};
		},
	},
);

/** Ends one session of the caller. */
export const sessionRevoke = useCasePluginOf<
	"sessionRevoke",
	SessionRevokeMaker
>("sessionRevoke", {
	description:
		"Ends one session of the caller, by id: its refresh token no longer refreshes, and an access token lives until it expires. One of another account is not found. Experimental.",
	requires: {
		actions: ["findById", "delete"],
		plugins: ["session"],
		reads: { repository: ["subject"] },
	},
	compile: (target, options) => {
		checkOptions(target, options, ["owner"]);
		const owner = callerOwnerOf(target, options);
		const meta = metaOf(target, options, "SessionRevoke");
		const notFound = errorOf(
			target,
			options,
			"notFound",
			UseCaseEntityNotFound,
		);
		const revoke = async (
			subject: unknown,
			id: unknown,
			run: CallerOptions,
		): Promise<true | undefined> => {
			await currentOf(target, meta.name as string, subject, run);
			const repository = run.dependencies.repository as SessionsRepository;
			if (!isSessionOf(await repository.findById(id), subject)) return;
			await endSession(repository, id);
			return true;
		};
		return {
			...meta,
			blueprint: fields(() => ({ id: idOf(target) })),
			response: fields(() => ({ done: BooleanProperty })),
			...contextOf(owner),
			dependencies: { repository: target.repository },
			errors: distinct(notFound, ...ERRORS),
			steps: [
				{
					run: "revokeSession",
					fn: readsCaller(revoke),
					args: [`$context.${owner.context}`, "$input.id"],
					as: "revoked",
				},
				{ ensure: "exists", value: "$revoked", error: notFound },
				{ return: { done: true } },
			],
		};
	},
});

/** Ends the sessions of the caller. */
export const sessionRevokeAll = useCasePluginOf<
	"sessionRevokeAll",
	SessionRevokeAllMaker
>("sessionRevokeAll", {
	description:
		"Ends every session of the caller, or with keepCurrent every one but that which calls, and gives how many: an access token lives until it expires. Experimental.",
	requires: {
		actions: ["findMany", "findById", "delete"],
		plugins: ["session"],
		reads: { repository: ["subject"] },
	},
	compile: (target, options) => {
		checkOptions(target, options, ["owner"]);
		const owner = callerOwnerOf(target, options);
		const meta = metaOf(target, options, "SessionRevokeAll");
		const revoke = async (
			subject: unknown,
			keepCurrent: boolean | undefined,
			run: CallerOptions,
		): Promise<number> => {
			const current = await currentOf(
				target,
				meta.name as string,
				subject,
				run,
			);
			if (keepCurrent && current === undefined) {
				// Ending them all, or none, would not be what was asked.
				throw new Forbidden({
					source: meta.name as string,
					details: { reason: "session" },
				});
			}
			return endSessionsOfAccount(
				run.dependencies.repository as SessionsRepository,
				subject,
				keepCurrent ? current : undefined,
			);
		};
		return {
			...meta,
			blueprint: ownInputOf(
				fields(() => ({ keepCurrent: optionalOf(BooleanProperty) })),
			),
			response: fields(() => ({ revoked: Integer })),
			...contextOf(owner),
			dependencies: { repository: target.repository },
			errors: ERRORS,
			steps: [
				{
					run: "revokeSessions",
					fn: readsCaller(revoke),
					args: [`$context.${owner.context}`, "$input.keepCurrent"],
					as: "revoked",
				},
				{ return: { revoked: "$revoked" } },
			],
		};
	},
});
