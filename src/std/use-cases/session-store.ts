import { Exception } from "../../core/exception/exception";
import { hasPlugin } from "../../core/record/plugin";
import { RepositoryEntityNotFound } from "../../core/repository/exceptions";
import { isRepository } from "../../core/repository/repository";
import { inspectRepository } from "../../core/repository/state";
import type { AnyRepository } from "../../core/repository/types/repository.interface";
import type { UseCaseTargetInfo } from "../../core/use-case/types/plugin.interface";
import { idKeyOf } from "../properties/identity";

/** The claim that names the session a token was issued for. */
export const SESSION_CLAIM = "sid";

/** What a sessions repository must declare: login creates, refresh reads and adds 1, a reuse and logout delete. */
const SESSION_ACTIONS = ["create", "findById", "increment", "delete"];
/** What ends every session of an account. */
const END_ACTIONS = ["findMany", "delete"];

type Row = Readonly<Record<string, unknown>>;

/** A sessions repository, as the steps call it. */
export interface SessionsRepository {
	create(entity: object): Promise<Record<string, unknown>>;
	findById(id: unknown): Promise<Record<string, unknown> | undefined>;
	increment(
		id: unknown,
		deltas: Readonly<Record<string, number>>,
	): Promise<Record<string, unknown>>;
	delete(id: unknown): Promise<unknown>;
	findMany(query: object): Promise<readonly Row[]>;
}

/** The option `sessions`, checked: a repository of an entity with the `session` plugin and every one of `actions`. */
function repositoryOfSessions(
	target: UseCaseTargetInfo,
	given: unknown,
	actions: readonly string[],
): AnyRepository | undefined {
	if (given === undefined) return undefined;
	const info = isRepository(given) ? inspectRepository(given) : undefined;
	if (!info || !hasPlugin(info.entity, "session")) {
		return target.unavailable(
			"the option sessions must be a repository of an entity with the session plugin (plugins: (ctx) => [ctx.session])",
		);
	}
	const missing = actions.filter((action) => !info.actions.includes(action));
	if (missing.length > 0) {
		return target.unavailable(
			`the repository of the option sessions lacks the action ${missing.map((action) => `"${action}"`).join(", ")} (it needs ${actions.map((action) => `"${action}"`).join(", ")})`,
		);
	}
	return given as AnyRepository;
}

/** The option `sessions` of what signs in, refreshes and logs out, checked; `undefined` without it. */
export const sessionsOf = (
	target: UseCaseTargetInfo,
	options: Row,
): AnyRepository | undefined =>
	repositoryOfSessions(target, options.sessions, SESSION_ACTIONS);

/** The option `sessions` of what changes a password, checked; `undefined` without it. */
export const endedSessionsOf = (
	target: UseCaseTargetInfo,
	options: Row,
): AnyRepository | undefined =>
	repositoryOfSessions(target, options.sessions, END_ACTIONS);

export const isNotFound = (error: unknown): boolean =>
	error instanceof Exception && error.is(RepositoryEntityNotFound);

/** Whether `session` is stored for `subject`. */
export const isSessionOf = (
	session: Row | null | undefined,
	subject: unknown,
): session is Row =>
	session !== undefined &&
	session !== null &&
	(typeof subject === "string" || typeof subject === "number") &&
	idKeyOf(session.subject as string | number) === idKeyOf(subject);

/** Deletes the session `id`; one already gone is no error. */
export async function endSession(
	repository: Pick<SessionsRepository, "delete">,
	id: unknown,
): Promise<undefined> {
	try {
		await repository.delete(id);
	} catch (error) {
		if (!isNotFound(error)) throw error;
	}
	return undefined;
}

/**
 * What a query of the sessions of `subject` asks for: a token says the id of
 * an account as text, and the session of one with a number holds the number.
 */
export function sessionsWhere(subject: unknown): {
	readonly subject: unknown;
} {
	const text = String(subject);
	const number = Number(text);
	return {
		subject:
			/^[1-9]\d*$/.test(text) && Number.isSafeInteger(number)
				? { in: [text, number] }
				: // As it is: a declared index serves an equality.
					subject,
	};
}

/** Ends every session of `subject`, but `kept`; gives how many. */
export async function endSessionsOfAccount(
	repository: SessionsRepository,
	subject: unknown,
	kept?: unknown,
): Promise<number> {
	let ended = 0;
	for (const session of await repository.findMany({
		where: sessionsWhere(subject),
	})) {
		// A store may match without regard to case.
		if (!isSessionOf(session, subject) || session.id === kept) continue;
		await endSession(repository, session.id);
		ended++;
	}
	return ended;
}
