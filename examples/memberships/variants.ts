/**
 * Careless applications, one for each way to break a promise of
 * `invariants.ts`. Each replaces one thing from outside: the application has no
 * switch for it.
 */

import { memoryMail } from "@afora/mail/testing";
import type { PaymentWebhookRequest } from "@afora/payments";
import { type Json, worldOf } from "./harness.ts";
import type { Invariant, World } from "./invariants.ts";
import { hub } from "./src/realtime.ts";

export interface Variant {
	/** What is careless about it, as a test names it. */
	readonly name: string;
	/** The invariant it breaks, and no other. */
	readonly fails: Invariant;
	/** A world of an application that is careless in this way. */
	open(): Promise<World>;
}

/** `world` with what `GET /memberships/mine` answers changed by `change`. */
function answering(
	world: World,
	change: (body: Json) => Promise<Json> | Json,
): World {
	return {
		...world,
		async fetch(method, path, settings) {
			const answer = await world.fetch(method, path, settings);
			if (path !== "/memberships/mine" || answer.status !== 200) return answer;
			const body = await change(answer.body);
			return { ...answer, body, text: JSON.stringify(body) };
		},
	};
}

export const VARIANTS: readonly Variant[] = [
	{
		name: "answer that shows the subscription",
		fails: "sensitive",
		async open() {
			const world = await worldOf();
			return answering(world, async ({ membership }) => {
				const stored = await world.stored.Memberships.findById(membership.id);
				return {
					membership: {
						...membership,
						subscriptionId: stored?.subscriptionId,
					},
				};
			});
		},
	},
	{
		name: "endpoint that signs what arrives",
		fails: "signature",
		async open() {
			const world = await worldOf();
			return {
				...world,
				async webhook({ body }: PaymentWebhookRequest) {
					const { events } = JSON.parse(new TextDecoder().decode(body));
					return world.webhook(await world.gateway.webhookOf(events));
				},
			};
		},
	},
	{
		name: "record that does not look for the event",
		fails: "once",
		open: () =>
			worldOf({
				replace: {
					repositories: {
						PaymentLog: { findByEventId: async () => undefined },
					},
				},
			}),
	},
	{
		name: "delivery that does not look at the membership",
		fails: "ended",
		async open() {
			const mails = memoryMail();
			const world: World = await worldOf({
				mails,
				replace: {
					useCases: {
						DeliverEdition: async ({ editionId, membershipId }) => {
							const edition = await world.stored.Editions.findById(editionId);
							const reader = await world.stored.Users.findById(membershipId);
							if (edition === undefined || reader === undefined) return {};
							await mails.send({
								from: "news@memberships.example",
								to: reader.email,
								subject: edition.title,
								text: edition.body,
							});
							return {};
						},
					},
				},
			});
			return world;
		},
	},
	{
		name: "store without transactions",
		fails: "rolledBack",
		open: () => worldOf({ atomic: false }),
	},
	{
		name: "receive that throws on a subscription it does not know",
		fails: "problems",
		open: () =>
			worldOf({
				replace: {
					repositories: {
						// Asked by `receive` for an event with no `Payment`.
						Notices: {
							findByEventId: async (eventId: string) => {
								if (eventId === "evt_unknown") {
									throw new Error("Unknown subscription.");
								}
								return undefined;
							},
						},
					},
				},
			}),
	},
	{
		name: "answer that is another reader's",
		fails: "access",
		async open() {
			let first: Json;
			return answering(await worldOf(), (body) => {
				first ??= body;
				return first;
			});
		},
	},
	{
		name: "session with no one to ask who owns a topic",
		fails: "access",
		async open() {
			const world = await worldOf();
			return {
				...world,
				connect(principal) {
					const frames: Json[] = [];
					const session = world.app.outputs.Live.build().session(
						{ send: (text) => void frames.push(JSON.parse(text)) },
						{ hub, principal, authorize: () => true },
					);
					return {
						frames,
						async send(message: object) {
							await session.message(JSON.stringify({ id: 1, ...message }));
							return frames.at(-1);
						},
					};
				},
			};
		},
	},
];
