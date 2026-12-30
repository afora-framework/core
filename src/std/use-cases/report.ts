import { listOf } from "../../core/blueprint/list";
import { optionalOf } from "../../core/blueprint/optional";
import { ownInputOf } from "../../core/record/mask";
import { readAggregate } from "../../core/repository/aggregate";
import { aggregateFields } from "../../core/repository/aggregate-fields";
import { InvalidRepositoryQuery } from "../../core/repository/exceptions";
import { readsOnly } from "../../core/use-case/origin";
import { useCasePluginOf } from "../../core/use-case/plugin";
import type { UseCaseTargetInfo } from "../../core/use-case/types/plugin.interface";
import { matchedKeys } from "./crud";
import { listFiltersOf, matchedOf } from "./list-filter";
import {
	checkOptions,
	contextOf,
	fields,
	metaOf,
	type Options,
	OWNER_KEY,
	ownerOf,
} from "./shared";
import type { ReportMaker } from "./types";

/** `by`, `give` and `maxGroups` as `aggregate` reads them: what it refuses, the use case is not made with. */
function shapeOf(target: UseCaseTargetInfo, options: Options) {
	const { by, give, maxGroups } = options;
	try {
		return readAggregate(
			{ name: target.repositoryName, entity: target.entity },
			{ by, give, maxGroups },
		).shape;
	} catch (error) {
		if (!(error instanceof InvalidRepositoryQuery)) throw error;
		const { reason } = error.details as { readonly reason: string };
		return target.unavailable(reason);
	}
}

/** Gives the groups of the entities: counts, sums and more, by key and by period. */
export const report = useCasePluginOf<"report", ReportMaker>("report", {
	description:
		"Gives what aggregate gives of the entities the caller may list: { items }, each a group with what it is grouped by and what give asks of it. Experimental.",
	requires: { actions: ["aggregate"], reads: { repository: [OWNER_KEY] } },
	compile: (target, options) => {
		checkOptions(target, options, [
			"owner",
			"where",
			"filter",
			"by",
			"give",
			"maxGroups",
		]);
		const owner = ownerOf(target, options);
		const { filters, filtered } = matchedKeys(target, options, owner);
		const meta = metaOf(target, options, "Report");
		const source = String(meta.name);
		const optional = listFiltersOf(target, options, owner, filtered, source);
		const shape = shapeOf(target, options);
		const { by, give, maxGroups } = options;
		return {
			...meta,
			// The keys of `where` are the entity's, and none is sensitive.
			blueprint: ownInputOf(
				fields(() => ({
					...Object.fromEntries(
						filters.map((plan) => [plan.input.key, plan.input.field]),
					),
					...optional?.input,
				})),
			),
			response: fields(() => ({
				items: listOf(
					fields(() => aggregateFields(target.entity, shape)) as never,
				),
			})),
			...contextOf(owner),
			dependencies: { repository: target.repository },
			steps: [
				{
					run: "reportWhere",
					// What the use case matches itself comes last: no filter replaces it.
					fn: (input: Readonly<Record<string, unknown>>, caller?: unknown) => ({
						...optional?.whereOf(input),
						...Object.fromEntries(
							filters.map((plan) => [
								plan.key,
								matchedOf(source, input, plan.input.key),
							]),
						),
						...(owner ? { [owner.plan.key]: caller } : {}),
					}),
					args: ["$input", ...(owner ? [`$context.${owner.context}`] : [])],
					as: "where",
				},
				{
					find: "repository.aggregate",
					args: [
						{
							where: "$where",
							// Data: no name of them is read as a reference.
							...(by === undefined ? {} : { by: { literal: by } }),
							give: { literal: give },
							...(maxGroups === undefined ? {} : { maxGroups }),
						},
					],
					as: "groups",
				},
				{ return: { items: "$groups" } },
			],
		};
	},
});
readsOnly(report);
