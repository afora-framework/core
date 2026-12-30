import { type EventDefinition, eventOf } from "../../core/entity/event";
import { recordPluginOf } from "../../core/record/plugin";
import { recordOf } from "../../core/record/record";
import { limitsTeam } from "../../core/team/limits";
import { blueprintOf } from "../../std/blueprint";
import { Delivery, DeliveryIndexes } from "../../std/delivery";
import { entityOf } from "../../std/entity";
import { IdempotencyKey } from "../../std/idempotency";
import type { GuaranteeEntity } from "./types";

/** `email` is declared unique and `handle` is not: the careless variants use the second. */
export class Account extends entityOf(
	blueprintOf((ctx) => ({
		email: ctx.string,
		handle: ctx.string,
		balance: ctx.integer,
		holder: ctx.optionalOf(ctx.string),
		pin: ctx.string,
	})),
	{
		name: "GuaranteeAccount",
		unique: ["email"],
		sensitive: ["pin"],
		change: ["email", "handle", "balance", "holder"],
	},
) {}

/** A page many edit: `marks` has the name of each one whose change is in it. */
export class Page extends entityOf(
	blueprintOf((ctx) => ({ marks: ctx.string })),
	{ name: "GuaranteePage", versioned: true, change: ["marks"] },
) {}

/** The row of a tenant. */
export class Note extends entityOf(
	blueprintOf((ctx) => ({
		tenantId: ctx.string,
		slug: ctx.string,
		ownerId: ctx.string,
		text: ctx.string,
		views: ctx.optionalOf(ctx.integer),
	})),
	{ name: "GuaranteeNote", unique: ["slug"], change: ["text", "views"] },
) {}

/** The row of a tenant that queries look for. */
export class Entry extends entityOf(
	blueprintOf((ctx) => ({
		tenantId: ctx.string,
		kind: ctx.string,
		open: ctx.boolean,
		rank: ctx.integer,
	})),
	{ name: "GuaranteeEntry" },
) {}
export const EntryIndexes = {
	byRank: { where: ["tenantId"], orderBy: "rank" },
} as const;

export class Ticket extends entityOf(
	blueprintOf((ctx) => ({
		eventId: ctx.string,
		/** The number a careless variant works out by itself. */
		label: ctx.optionalOf(ctx.integer),
		number: ctx.sequence({ per: "eventId" }),
	})),
	{ name: "GuaranteeTicket" },
) {}

export class Order extends entityOf(
	blueprintOf((ctx) => ({ item: ctx.string })),
	{ name: "GuaranteeOrder", onCreate: () => OrderPlaced },
) {}
const OrderPlaced: EventDefinition = eventOf("placed", Order);

/** What a delivery did: one row each time it is handled. */
export class Effect extends entityOf(
	blueprintOf((ctx) => ({ of: ctx.string })),
	{ name: "GuaranteeEffect" },
) {}

/** What is sold, and how much of it there is. */
export class Product extends entityOf(
	blueprintOf((ctx) => ({ stock: ctx.integer({ min: 0 }) })),
	{ name: "GuaranteeProduct", change: ["stock"] },
) {}

export class Person extends entityOf(
	blueprintOf((ctx) => ({ email: ctx.email })),
	{ name: "GuaranteePerson", unique: ["email"] },
) {}

export class Link extends entityOf(
	blueprintOf(() => ({})),
	{
		name: "GuaranteeLink",
		versioned: true,
		plugins: (ctx) => [ctx.emailLink],
	},
) {}

export class Session extends entityOf(
	blueprintOf(() => ({})),
	{ name: "GuaranteeSession", plugins: (ctx) => [ctx.session] },
) {}

export class Team extends entityOf(
	blueprintOf((ctx) => ({ title: ctx.string })),
	{ name: "GuaranteeTeam" },
) {}

const memberEntity = () =>
	entityOf(
		blueprintOf(() => ({})),
		{
			name: "GuaranteeMember",
			versioned: true,
			plugins: (ctx) => [ctx.teamMember],
		},
	);
export class Member extends memberEntity() {}

/** The members of one more team: an entity has one, so each needs its own. */
export function memberOf(): typeof Member {
	class GuaranteeMember extends memberEntity() {}
	return GuaranteeMember as typeof Member;
}

class SizedRecord extends recordOf(
	blueprintOf((ctx) => ({ seats: ctx.integer })),
) {}
const Sized = limitsTeam(recordPluginOf("sized", SizedRecord), {
	seats: ({ seats }) => seats,
});

/** A team whose row says how many it takes. */
export class Hall extends entityOf(
	blueprintOf(() => ({})),
	{ name: "GuaranteeHall", plugins: [Sized] },
) {}

const invitationEntity = () =>
	entityOf(
		blueprintOf(() => ({})),
		{
			name: "GuaranteeInvitation",
			versioned: true,
			plugins: (ctx) => [ctx.teamInvitation],
		},
	);
export class Invitation extends invitationEntity() {}

/** The invitations of one more team, as `memberOf` for its members. */
export function invitationOf(): typeof Invitation {
	class GuaranteeInvitation extends invitationEntity() {}
	return GuaranteeInvitation as typeof Invitation;
}

/** An account with a password: versioned, as a reset and a change of email ask. */
export class User extends entityOf(
	blueprintOf((ctx) => ({ sessionVersion: ctx.integer, note: ctx.string })),
	{
		name: "GuaranteeUser",
		versioned: true,
		sensitive: ["sessionVersion"],
		change: ["sessionVersion", "note"],
		plugins: (ctx) => [ctx.authenticatable, ctx.verifiable],
	},
) {}

export class AccountLink extends entityOf(
	blueprintOf(() => ({})),
	{
		name: "GuaranteeAccountLink",
		versioned: true,
		plugins: (ctx) => [ctx.accountLink],
	},
) {}

/** An account that signs in with a second factor, and what is kept of it. */
export class Keeper extends entityOf(
	blueprintOf(() => ({})),
	{
		name: "GuaranteeKeeper",
		versioned: true,
		plugins: (ctx) => [ctx.authenticatable],
	},
) {}

export class Factor extends entityOf(
	blueprintOf(() => ({})),
	{
		name: "GuaranteeFactor",
		versioned: true,
		plugins: (ctx) => [ctx.secondFactor],
	},
) {}

/**
 * The entities the checks store. A provider with a table for each makes them
 * from this list; one that keeps any entity does not need it. With a
 * `migrate`, the provider is asked to create them before each check.
 * Experimental.
 */
export const guaranteeEntities: readonly GuaranteeEntity[] = Object.freeze([
	{ name: "GuaranteeAccount", entity: Account },
	{ name: "GuaranteePage", entity: Page },
	{ name: "GuaranteeNote", entity: Note, scope: "tenantId" },
	{
		name: "GuaranteeEntry",
		entity: Entry,
		scope: "tenantId",
		indexes: EntryIndexes,
	},
	{ name: "GuaranteeTicket", entity: Ticket },
	{ name: "GuaranteeOrder", entity: Order },
	{ name: "GuaranteeEffect", entity: Effect },
	{ name: "GuaranteeProduct", entity: Product },
	{ name: "GuaranteePerson", entity: Person },
	{ name: "GuaranteeLink", entity: Link },
	{ name: "GuaranteeSession", entity: Session },
	{ name: "GuaranteeTeam", entity: Team },
	{ name: "GuaranteeMember", entity: Member },
	{ name: "GuaranteeHall", entity: Hall },
	{ name: "GuaranteeInvitation", entity: Invitation },
	{ name: "GuaranteeUser", entity: User },
	{ name: "GuaranteeAccountLink", entity: AccountLink },
	{ name: "GuaranteeKeeper", entity: Keeper },
	{ name: "GuaranteeFactor", entity: Factor },
	{ name: "Delivery", entity: Delivery, indexes: DeliveryIndexes },
	{ name: "IdempotencyKey", entity: IdempotencyKey },
]);
