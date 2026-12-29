import { Delivery, DeliveryIndexes } from "@afora/core/experimental";
import { type DrizzleDialect, drizzleTableOf } from "@afora/drizzle";
import {
	BillingNotice,
	Edition,
	GatewayEvent,
	Payment,
	Plan,
	User,
} from "./domain/entities";
import { Membership } from "./handlers/membership";

/**
 * A table for each stored entity, by the mapping rules of the provider: the
 * columns, unique keys and indexes follow the entities of afora.json.
 */
export const tablesFor = (dialect: DrizzleDialect) => ({
	User: drizzleTableOf(User, { dialect }),
	Plan: drizzleTableOf(Plan, { dialect }),
	Membership: drizzleTableOf(Membership, {
		dialect,
		indexes: { byStatus: { where: ["status"] } },
	}),
	Payment: drizzleTableOf(Payment, { dialect }),
	BillingNotice: drizzleTableOf(BillingNotice, { dialect }),
	GatewayEvent: drizzleTableOf(GatewayEvent, {
		dialect,
		indexes: { byHandled: { where: ["handled"] } },
	}),
	Edition: drizzleTableOf(Edition, { dialect }),
	Delivery: drizzleTableOf(Delivery, { dialect, indexes: DeliveryIndexes }),
});
