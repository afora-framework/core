import { digestOfSecret, newSecret } from "../../core/auth/secret";
import { currentTime } from "../../core/clock";
import { repositoryOf } from "../../core/repository/repository";
import type { IRepositoryProvider } from "../../core/repository/types/repository.interface";
import { teamOf } from "../../core/team/team";
import { commandOf } from "../../std/command";
import { Hall, invitationOf, memberOf, Person } from "./entities";
import {
	interrupted,
	meeting,
	opening,
	refusedOnlyBy,
	same,
	succeeded,
	together,
} from "./support";
import type { Guarantee } from "./types";

const SEATS = 3;

/**
 * The repositories of one process, of classes of members and invitations of
 * their own: an entity backs one team.
 */
function hallOf(provider: IRepositoryProvider) {
	const Halls = repositoryOf({
		entity: Hall,
		provider,
		actions: ["create", "findById"],
	});
	const People = repositoryOf({
		entity: Person,
		provider,
		actions: ["create", "findById"],
	});
	const Members = repositoryOf({
		entity: memberOf(),
		provider,
		actions: ["findMany", "count", "create", "update", "delete"],
	});
	const Invitations = repositoryOf({
		entity: invitationOf(),
		provider,
		actions: ["findById", "findMany", "count", "create", "update", "delete"],
	});
	return { Halls, People, Members, Invitations };
}

type Repositories = ReturnType<typeof hallOf>;

/** The command that joins the team, over the repositories of a process. */
function doorOf({ Halls, People, Members, Invitations }: Repositories) {
	const Crew = teamOf({
		name: "GuaranteeSeated",
		teams: Halls,
		members: Members,
		accounts: People,
		invitations: Invitations,
		context: "teamId",
		roles: { owner: ["crew:manage"], reader: [] },
		owner: "owner",
		manage: "crew:manage",
	});
	const Doorway = commandOf({
		name: "GuaranteeDoorway",
		transaction: true,
		useCases: (ctx) => ({
			join: ctx.teamJoin(Halls, {
				team: Crew,
				access: { context: { userId: "subject" } },
			}),
		}),
	});
	return (userId: string, token: string) =>
		Doorway.run("join", { token }, { context: { userId } } as never);
}

/** A team of `SEATS` with its owner, and an open invitation for each of `guests`. */
async function opened(repositories: Repositories, guests: number) {
	const { Halls, People, Members, Invitations } = repositories;
	const hall = await Halls.create({ seats: SEATS } as never);
	const account = (name: string) =>
		People.create({ email: `${name}@example.com` });
	const owner = await account("owner");
	await Members.create({
		teamId: hall.id,
		memberId: owner.id,
		role: "owner",
	} as never);
	const invited: { userId: string; token: string }[] = [];
	for (let n = 0; n < guests; n++) {
		const { id: userId, email } = await account(`guest${n}`);
		const secret = newSecret();
		const { id } = await Invitations.create({
			teamId: hall.id,
			email,
			role: "reader",
			invitedBy: owner.id,
			expiresAt: new Date(currentTime() + 3_600_000).toISOString(),
			digest: await digestOfSecret(
				"team-invitation:GuaranteeInvitation",
				secret,
			),
		} as never);
		invited.push({ userId, token: `${encodeURIComponent(id)}.${secret}` });
	}
	return { where: { teamId: hall.id } as never, invited };
}

/** Joins with no lock and no transaction: what the use case does in one. */
async function carelessJoin(
	{ Members, Invitations }: Repositories,
	where: never,
	userId: string,
	token: string,
) {
	const [id] = token.split(".") as [string];
	const invitation = await Invitations.findById(
		decodeURIComponent(id) as never,
	);
	if (!invitation) return;
	await Invitations.delete(invitation.id);
	const { teamId } = where as { teamId: string };
	await Members.create({ teamId, memberId: userId, role: "reader" } as never);
}

export const seatGuarantees: readonly Guarantee[] = [
	{
		id: "seats",
		states: "Calls that join a team at once never take it past its seats.",
		docs: "teams.md#seats-and-scopes-of-the-team",
		needs: ["transactions", "locks", "versioning"],
		limits: "teams.md#what-holds-when-calls-run-at-once",
		checks: [
			{
				id: "join",
				kind: "concurrency",
				holds:
					"When more are invited than there are seats and all join at once, the seats are filled and no more, and who is refused keeps the invitation.",
				careless: "counts the members, then adds the one who joins",
				async run({ crowd, callers, careless }) {
					const repositories = hallOf(crowd(opening));
					const { Members, Invitations } = repositories;
					const { where, invited } = await opened(repositories, callers);
					if (careless) {
						const meet = meeting(callers);
						succeeded(
							await together(callers, async (n) => {
								const members = await Members.count({ where });
								await meet();
								if (members >= SEATS) return;
								const { teamId } = where as { teamId: string };
								const { userId } = invited[n] as { userId: string };
								await Members.create({
									teamId,
									memberId: userId,
									role: "reader",
								} as never);
							}),
						);
					} else {
						const join = doorOf(repositories);
						const results = await together(callers, (n) => {
							const { userId, token } = invited[n] as (typeof invited)[number];
							return join(userId, token);
						});
						refusedOnlyBy(results, "TeamSeatsTaken");
					}
					same("members", await Members.count({ where }), SEATS);
					same(
						"open invitations",
						await Invitations.count({ where }),
						callers - (SEATS - 1),
					);
				},
			},
			{
				id: "stopped-halfway",
				kind: "failure",
				holds:
					"A process that stops between the use of an invitation and the new member leaves the invitation, which then works.",
				careless: "deletes the invitation, then adds the member",
				async run({ provider, careless }) {
					const repositories = hallOf(provider);
					const { Members, Invitations } = repositories;
					const { where, invited } = await opened(repositories, 1);
					const [{ userId, token }] = invited as [(typeof invited)[number]];
					const attempt = async (made: Repositories): Promise<void> => {
						if (careless) await carelessJoin(made, where, userId, token);
						else await doorOf(made)(userId, token);
					};
					await interrupted(provider, { at: "mid-batch" }, (over) =>
						attempt(hallOf(over)),
					);
					const stored = async () => [
						await Members.count({ where }),
						await Invitations.count({ where }),
					];
					same(
						"members and invitations after the stop",
						await stored(),
						[1, 1],
					);
					succeeded(await together(1, () => attempt(hallOf(provider))));
					same("members and invitations", await stored(), [2, 0]);
				},
			},
		],
	},
];
