/** Two versions of a formula of a package, for the tests of an upgrade. */
import { currentTime } from "../../core/clock";
import { formulaCatalogOf, formulaOf } from "../../experimental";
import {
	blueprintBuilderOf,
	blueprintOf,
	recordOf,
	recordPluginOf,
	UseCaseEntityNotFound,
	useCasePluginOf,
} from "../../index";

const fields = blueprintBuilderOf();
const now = () => new Date(currentTime()).toISOString();

/** The use case that calls `method` of an entity with the record plugin `rated`. */
const rate = (method: string) =>
	useCasePluginOf("rate", {
		requires: { actions: ["findById", "update"], plugins: ["rated"] },
		compile: (target, { name, ...settings }) => ({
			...settings,
			name: (name as string | undefined) ?? `Rate${target.entityName}`,
			blueprint: fields(() => ({ id: target.field("id").field })),
			response: fields(() => ({ item: target.entity })),
			dependencies: { repository: target.repository },
			errors: [UseCaseEntityNotFound],
			steps: [
				{ find: "repository.findById", args: ["$input.id"], as: "item" },
				{ ensure: "exists", value: "$item", error: UseCaseEntityNotFound },
				{ invoke: "$item", method },
				{ update: "repository", value: "$item", as: "saved" },
				{ return: { item: "$saved" } },
			],
		}),
	});

const RatedBefore = recordPluginOf(
	"rated",
	class extends recordOf(
		blueprintOf((ctx) => ({
			ratedAt: ctx.optional.dateTime,
			note: ctx.optional.text,
		})),
	) {
		rate(): this {
			return this.set("ratedAt", now());
		}
	},
);

/** Version 1: `ratedAt` and `note`, and a use case behind a scope. */
export const RatingsBefore = formulaCatalogOf(
	formulaOf("rated", {
		version: "1.0.0",
		plugins: [RatedBefore],
		useCases: {
			rate: {
				plugin: rate("rate"),
				route: { method: "post", path: "/{id}/rate" },
				access: { scopes: ["ratings:write"] },
			},
		},
		indexes: { byRating: { where: ["ratedAt"] } },
	}),
);

const Rated = recordPluginOf(
	"rated",
	class extends recordOf(
		blueprintOf((ctx) => ({
			scoredAt: ctx.optional.dateTime.with({ renamedFrom: "ratedAt" }),
			level: ctx.integer.with({ fill: 1 }),
		})),
	) {
		rate(): this {
			return this.set("scoredAt", now());
		}
	},
	{ version: "2.0.0" },
);

/** Version 2: a key renamed, one gone, one new, another path, and anyone may call it. */
export const Ratings = formulaCatalogOf(
	formulaOf("rated", {
		version: "2.0.0",
		plugins: [Rated],
		drops: ["note"],
		useCases: {
			rate: {
				plugin: rate("rate"),
				route: { method: "post", path: "/{id}/score" },
				access: { public: true },
			},
		},
		operations: { create: { omit: ["scoredAt"], values: { level: 1 } } },
		indexes: { byScore: { where: ["scoredAt"] } },
	}),
);
