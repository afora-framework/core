/** The publisher of the recipe for a Durable Object, as the README gives it. */
import { env } from "cloudflare:workers";
import type { IEventPublisher } from "@afora/core";

export const object = () => env.REALTIME.get(env.REALTIME.idFromName("hub"));

/** Declared in `applicationOf({ publishers: { realtime } })`. */
export const realtime: IEventPublisher = {
	publish: (topic, event) => object().publish(topic, event),
};
