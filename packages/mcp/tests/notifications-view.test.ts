import { expect, test } from "bun:test";
import type { Spec } from "@afora/codegen";
import {
	projectDifferences,
	projectViewOfDescription,
	projectViewOfSpec,
} from "../src/project-view";

const spec = {
	version: 1,
	name: "shop",
	delivery: {},
	notifications: {
		mention: {
			blueprint: "MentionData",
			channels: {
				sms: { text: "{{by}}" },
				mail: { subject: "{{by}}", text: "{{by}}" },
			},
			mutable: false,
		},
	},
} as unknown as Spec;

/** What the application of that spec describes. */
const description = (channels: Record<string, unknown>) => ({
	name: "shop",
	useCases: {
		NotifyMention: {
			from: "shop",
			dependencies: {},
			input: { data: { kind: "blueprint", ref: "MentionData" } },
			declared: {
				kind: "notification",
				name: "mention",
				value: { role: "send", channels, mutable: false, defaults: {} },
			},
		},
	},
	jobs: { mentionDelivery: { from: "shop", run: "DeliverMention" } },
});

test("afora_project shows the notifications, and when the two differ (#372)", () => {
	const file = projectViewOfSpec(spec);
	const view = [
		{
			name: "mention",
			blueprint: "MentionData",
			channels: ["mail", "sms"],
			mutable: false,
		},
	];
	const app = projectViewOfDescription(description({ mail: {}, sms: {} }));
	expect(file.notifications).toEqual(view);
	expect(app.notifications).toEqual(view);
	expect(projectDifferences(app, file, false, ["DeliverMention"])).toEqual([]);
	const other = projectViewOfDescription(description({ mail: {} }));
	expect(projectDifferences(other, file)).toEqual([
		expect.stringContaining('The notification "mention" is'),
	]);
});
