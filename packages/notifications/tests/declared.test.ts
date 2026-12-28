import { describe, expect, it } from "bun:test";
import { applicationOf, blueprintOf, inMemoryProvider } from "@afora/core";
import { Delivery, deliveriesOf } from "@afora/core/experimental";
import {
	NotificationChannels,
	notificationOf,
	notifierOf,
	Recipients,
} from "../src/index";

const describedOf = (subject: string | (() => string)) => {
	const notifier = notifierOf(
		notificationOf({
			name: "mention",
			blueprint: blueprintOf((ctx) => ({ by: ctx.string })),
			channels: { mail: { subject, text: "{{by}}" } },
			mutable: false,
		}),
		{ tenant: "teamId" },
	);
	const Deliveries = deliveriesOf();
	return applicationOf({
		name: "app",
		provider: inMemoryProvider(),
		entities: { Delivery },
		repositories: { Deliveries },
		useCases: { ...notifier.useCases },
		delivery: { repository: Deliveries },
		jobs: notifier.jobs(),
		services: {
			[NotificationChannels.name]: () => ({}),
			[Recipients.name]: () => ({ addressOf: () => undefined }),
		},
	} as never).describe().useCases;
};

describe("what describe tells of a notification", () => {
	it("is its declaration, when every template is a string (#372)", () => {
		const useCases = describedOf("Hi {{by}}");
		expect(useCases.NotifyMention?.declared).toEqual({
			kind: "notification",
			name: "mention",
			value: {
				role: "send",
				channels: { mail: { subject: "Hi {{by}}", text: "{{by}}" } },
				mutable: false,
				defaults: {},
				tenant: "teamId",
			},
		});
		expect(useCases.DeliverMention?.declared?.value).toEqual({
			role: "deliver",
		});
	});

	it("is nothing with a template that is a function (#372)", () => {
		const useCases = describedOf(() => "Hi");
		expect(useCases.NotifyMention).not.toHaveProperty("declared");
		expect(useCases.DeliverMention).not.toHaveProperty("declared");
	});
});
