import { ExceptionLayers } from "../exception/enums/exception-layers";
import { exceptionOf } from "../exception/exception";

/**
 * `teamOf` was given what cannot be a team: a repository it cannot use, an
 * entity without the record plugin, or roles that contradict each other.
 * `source` is the name of the team.
 */
export const InvalidTeamDeclaration = exceptionOf({
	layer: ExceptionLayers.UseCase,
	name: "InvalidTeamDeclaration",
	message: ({ reason }: { readonly reason: string }, source) =>
		`Invalid team "${source}": ${reason}.`,
});

/** The change would leave a team with no owner (`teamRole`, `teamRemove`). A 409. */
export const TeamNeedsOwner = exceptionOf({
	layer: ExceptionLayers.UseCase,
	name: "TeamNeedsOwner",
	message: "A team always has an owner: give the role to someone else first.",
});

/**
 * Every seat of the team is taken, by its members and the open invitations
 * (`teamInvite`, `teamJoin`). A 409. `details` counts them, for who manages.
 */
export const TeamSeatsTaken = exceptionOf({
	layer: ExceptionLayers.UseCase,
	name: "TeamSeatsTaken",
	message: ({
		seats,
		members,
		invited,
	}: {
		readonly seats: number;
		readonly members: number;
		/** Absent for who accepts an invitation. */
		readonly invited?: number;
	}) =>
		invited === undefined
			? "Every seat of the team is taken."
			: `The team takes ${seats}, with ${members} in it and ${invited} invited: remove someone, revoke an invitation or take more seats.`,
});

/**
 * The mail service failed to send an invitation (`teamInviteSend`), and the
 * job tries again. As in `EmailLinkNotSent`, `details.failure` is the name of
 * its error and never its message, which may quote the link.
 */
export const TeamInviteNotSent = exceptionOf({
	layer: ExceptionLayers.UseCase,
	name: "TeamInviteNotSent",
	message: ({ failure }: { readonly failure: string }) =>
		`The mail service did not send the invitation: ${failure}.`,
});
