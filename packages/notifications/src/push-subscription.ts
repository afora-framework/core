import {
	blueprintOf,
	propertyOf,
	recordOf,
	recordPluginOf,
	StringProperty,
} from "@afora/core";
import { Type } from "typebox";
import { pushUrlOf } from "./push-endpoint";

/** The most devices of one owner. */
export const MAX_SUBSCRIPTIONS = 20;

/** The point of a P-256 key, 65 bytes, as base64url. */
export const P256dh = propertyOf({
	name: "pushKey",
	schema: Type.String({ pattern: "^B[A-Za-z0-9_-]{86}=?$" }),
	sensitive: true,
});

/** The 16 bytes of the secret of a device, as base64url. */
export const PushSecret = propertyOf({
	name: "pushSecret",
	schema: Type.String({ pattern: "^[A-Za-z0-9_-]{22}(==)?$" }),
	sensitive: true,
});

/** The URL a device is reached at: whoever holds it can send to it. */
export const PushEndpoint = propertyOf({
	name: "pushEndpoint",
	schema: Type.String({ minLength: 1, maxLength: 2048 }),
	sensitive: true,
});

/** {@link PushEndpoint} held to `hosts`: what a subscription takes. */
export const endpointOf = (hosts: readonly string[]) =>
	propertyOf({
		name: "pushEndpoint",
		schema: Type.Refine(
			Type.String({ minLength: 1, maxLength: 2048 }),
			(value) => pushUrlOf(value, hosts) !== undefined,
			() => "must be the https URL of a push service",
		),
		sensitive: true,
	});

/** What a device of a browser subscribed with, and whose it is. */
export class PushSubscriptionRecord extends recordOf(
	blueprintOf(() => ({
		owner: StringProperty,
		endpoint: PushEndpoint,
		p256dh: P256dh,
		auth: PushSecret,
	})),
	{ unique: ["endpoint"] },
) {}

/** The keys of a subscription of push. */
export const PushSubscription = recordPluginOf(
	"pushSubscription",
	PushSubscriptionRecord,
	{ description: "A device of its owner that takes push messages." },
);
