/** A catalog as a package exports one, for the tests of formulas of a package. */
import { currentTime } from "../../core/clock";
import { formulaCatalogOf, formulaOf, formulaOption } from "../../experimental";
import {
	blueprintBuilderOf,
	blueprintOf,
	eventOf,
	recordOf,
	recordPluginOf,
	UseCaseEntityNotFound,
	useCasePluginOf,
	viewOf,
} from "../../index";

const fields = blueprintBuilderOf();

const Reviewable = recordPluginOf(
	"reviewable",
	class extends recordOf(
		blueprintOf((ctx) => ({
			reviewedAt: ctx.optional.dateTime,
			stars: ctx.integer.with({ min: 1, max: 5 }),
		})),
		{ change: ["stars"] },
	) {
		review(): this {
			return this.set("reviewedAt", new Date(currentTime()).toISOString());
		}
	},
);

export const markReviewed = useCasePluginOf("markReviewed", {
	description: "Marks an entity as reviewed.",
	requires: { actions: ["findById", "update"], plugins: ["reviewable"] },
	compile: (target, { name, ...settings }) => ({
		...settings,
		name: (name as string | undefined) ?? `MarkReviewed${target.entityName}`,
		blueprint: fields(() => ({ id: target.field("id").field })),
		response: fields(() => ({ item: target.entity })),
		dependencies: { repository: target.repository },
		errors: [UseCaseEntityNotFound],
		steps: [
			{ find: "repository.findById", args: ["$input.id"], as: "item" },
			{ ensure: "exists", value: "$item", error: UseCaseEntityNotFound },
			{ invoke: "$item", method: "review" },
			{ update: "repository", value: "$item", as: "saved" },
			{ return: { item: "$saved" } },
		],
	}),
});

export const Reviews = formulaCatalogOf(
	formulaOf("reviewable", {
		version: "1.2.0",
		description: "A date of review, and the use case that sets it.",
		plugins: [Reviewable],
		options: { by: { type: "key", kinds: ["text"] } },
		requires: { keys: { title: "text" } },
		keeps: ["review"],
		useCases: {
			review: {
				plugin: markReviewed,
				route: { method: "post", path: "/{id}/review" },
			},
		},
		operations: { create: { omit: ["reviewedAt"] } },
		indexes: { byIt: { where: [formulaOption("by")] } },
	}),
);

const Settings = blueprintOf((ctx) => ({ attempts: ctx.integer }));

/** A formula with an event, a job, a subscription and a view, and a use case made as `list` (#654). */
export const Requests = formulaCatalogOf(
	formulaOf("requestable", {
		requires: { keys: { title: "text" } },
		options: {
			attempts: { type: "value", field: Settings.properties.attempts },
		},
		useCases: {
			mark: { plugin: "get", route: { method: "post", path: "/{id}/mark" } },
			latest: { plugin: "list", route: { method: "get", path: "/latest" } },
		},
		events: (entity) => ({ onCreate: eventOf("requested", entity) }),
		jobs: { nightly: { run: "mark", maxAttempts: formulaOption("attempts") } },
		subscriptions: {
			onRequest: {
				on: "requested",
				run: "mark",
				input: { id: "$event.id" },
			},
		},
		views: {
			card: (entity) => viewOf(entity as never, { title: "$.title" } as never),
		},
	}),
);
