import { currentTime } from "../../core/clock";
import { idKeyOf } from "../../core/entity/id";
import { Exception } from "../../core/exception/exception";
import {
	RepositoryConcurrencyConflict,
	RepositoryEntityNotFound,
} from "../../core/repository/exceptions";
import { membershipOf } from "../../core/team/registry";
import type { AnyTeam } from "../../core/team/types/team.interface";
import type { RunOptions } from "./auth";
import { timeOf } from "./sent-link";

// The rows of `teamInvitation`, as the use cases of a team read and end them.

/** How many times an invitation is written again when another write came first. */
const WRITE_TRIES = 5;

type Id = string | number;

/** An entity of `teamInvitation`, as the steps read and change it. */
export interface Invitation {
	readonly id: Id;
	readonly teamId: Id;
	readonly email: string;
	readonly role: string;
	readonly invitedBy: Id;
	readonly expiresAt: string;
	readonly digest?: string;
	seal(digest: string): unknown;
}

interface InvitationsRepository {
	findById(id: Id): Promise<Invitation | undefined>;
	findMany(query: object): Promise<readonly Invitation[]>;
	create(values: object): Promise<Invitation>;
	/** Writes only the version that was read, as the entity is versioned. */
	update(invitation: Invitation): Promise<Invitation>;
	delete(invitation: Invitation): Promise<Invitation>;
}

export const invitationsIn = ({ dependencies }: RunOptions) =>
	dependencies.invitations as InvitationsRepository;

export const isLive = ({ expiresAt }: Invitation): boolean =>
	timeOf(expiresAt) > currentTime();

const failedWith = (
	error: unknown,
	Class: Parameters<Exception["is"]>[0],
): boolean => error instanceof Exception && error.is(Class);

/**
 * Writes `invitation` with `write`, read again with `again` when another
 * write came first; `undefined` once it is gone.
 */
export async function written(
	invitation: Invitation | undefined,
	write: (invitation: Invitation) => Promise<Invitation>,
	again: () => Promise<Invitation | undefined>,
	tries = WRITE_TRIES,
): Promise<Invitation | undefined> {
	if (invitation === undefined) return undefined;
	try {
		return await write(invitation);
	} catch (error) {
		if (failedWith(error, RepositoryEntityNotFound)) return undefined;
		if (tries <= 1 || !failedWith(error, RepositoryConcurrencyConflict)) {
			throw error;
		}
		return written(await again(), write, again, tries - 1);
	}
}

/** Deletes `invitation`, which may be gone already. */
export const dropped = (
	invitation: Invitation,
	repository: InvitationsRepository,
): Promise<Invitation | undefined> =>
	written(
		invitation,
		(row) => repository.delete(row),
		() => repository.findById(invitation.id),
	);

/** The invitation of `email` to the team, in one read of one row. */
export async function invitationOf(
	repository: InvitationsRepository,
	teamId: Id,
	email: string,
): Promise<Invitation | undefined> {
	const [found] = await repository.findMany({
		where: { teamId, invitation: membershipOf(teamId, email) },
		limit: 1,
	});
	return found;
}

/**
 * Deletes the invitations `member` sent in the team, which nobody there
 * answers for now, and the one their email has, which would bring them back.
 */
export async function endInvitations(
	team: AnyTeam,
	{ teamId, memberId }: { readonly teamId: Id; readonly memberId: Id },
	run: RunOptions,
): Promise<void> {
	if (team.invitations === undefined) return;
	const repository = invitationsIn(run);
	const makers =
		typeof memberId === "string"
			? [...new Set([memberId, idKeyOf(memberId)])]
			: [memberId];
	const sent = await repository.findMany({
		where: { teamId, invitedBy: { in: makers } },
	});
	const accounts = run.dependencies.accounts as {
		findById(id: Id): Promise<{ readonly email?: unknown } | undefined>;
	};
	const email = (await accounts.findById(memberId))?.email;
	const own =
		typeof email === "string"
			? await invitationOf(repository, teamId, email)
			: undefined;
	for (const invitation of sent) await dropped(invitation, repository);
	if (own !== undefined && !sent.some(({ id }) => id === own.id)) {
		await dropped(own, repository);
	}
}
