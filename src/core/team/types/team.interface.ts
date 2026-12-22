import type { AnyRepository } from "../../repository/types/repository.interface";
import type { Kind } from "../../symbols/kind";

/** The roles of a team: the scopes each one holds, by the name the application gives it. */
export type TeamRoles = Readonly<Record<string, readonly string[]>>;

/** What `teamOf` takes. */
export interface TeamSettings<
	Teams extends AnyRepository = AnyRepository,
	Members extends AnyRepository = AnyRepository,
	Accounts extends AnyRepository = AnyRepository,
	Roles extends TeamRoles = TeamRoles,
	Context extends string = string,
	Invitations extends AnyRepository | undefined = AnyRepository | undefined,
	Verified extends string | undefined = string | undefined,
> {
	readonly name: string;
	/** The repository of the tenant, whose row each change of a team holds: with `findById`. */
	readonly teams: Teams;
	/**
	 * The repository of an entity with the `teamMember` record plugin,
	 * `versioned: true`, with `findMany`, `count`, `create`, `update` and
	 * `delete`, and no `scope`: the use cases name the team themselves.
	 */
	readonly members: Members;
	/** The repository of who signs in, with `findById` and no `scope`. */
	readonly accounts: Accounts;
	/** The context key that says the team of a call, as the `scope` of a repository names it. */
	readonly context: Context;
	/** The scopes of each role. The one of `owner` lists `manage` and every scope of the others. */
	readonly roles: Roles;
	/** The role that owns: a team always has a member with it, and only they change another. */
	readonly owner: keyof Roles & string;
	/** The scope a member needs to invite, change the role of others or remove them. */
	readonly manage: string;
	/**
	 * The repository of the API keys made in a team, with `scope` by the same
	 * context key, `findMany` and `update`: a member who is removed, or gets a
	 * role with fewer scopes, loses the keys they made and could not make now.
	 * Each `apiKeyCreate` over its entity then names the team.
	 */
	readonly keys?: AnyRepository;
	/**
	 * The repository of an entity with the `teamInvitation` record plugin,
	 * `versioned: true`, with `findById`, `findMany`, `create`, `update` and
	 * `delete`, and no `scope`: what `teamInvite` and the use cases after it
	 * need.
	 */
	readonly invitations?: Invitations;
	/**
	 * The key of the accounts that holds their proven email, as the `verified`
	 * of the email link. With it an account whose email is proven also sees
	 * its invitations and accepts one without the link.
	 */
	readonly verified?: Verified;
}

/** A team declared by `teamOf`: its repositories, its roles and who owns. */
export interface Team<
	Teams extends AnyRepository = AnyRepository,
	Members extends AnyRepository = AnyRepository,
	Accounts extends AnyRepository = AnyRepository,
	Roles extends TeamRoles = TeamRoles,
	Context extends string = string,
	Invitations extends AnyRepository | undefined = AnyRepository | undefined,
	Verified extends string | undefined = string | undefined,
> extends Readonly<
		TeamSettings<
			Teams,
			Members,
			Accounts,
			Roles,
			Context,
			Invitations,
			Verified
		>
	> {
	readonly [Kind]: "team";
}

/** Any team. */
// biome-ignore lint/suspicious/noExplicitAny: a team of any repositories and roles
export type AnyTeam = Team<any, any, any, any, any, any, any>;

/** A team as `describe` gives it: its repositories by name. */
export interface TeamDescription {
	/** The application that has it. */
	readonly from: string;
	readonly keys?: string;
	readonly invitations?: string;
	readonly verified?: string;
	readonly teams: string;
	readonly members: string;
	readonly accounts: string;
	readonly context: string;
	readonly roles: TeamRoles;
	readonly owner: string;
	readonly manage: string;
}
