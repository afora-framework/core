import { isAppendOnly } from "../../core/audit/append-only";
import { listOf } from "../../core/blueprint/list";
import { optionalOf } from "../../core/blueprint/optional";
import type { BlueprintField } from "../../core/blueprint/types/blueprint.interface";
import { isEntityClass } from "../../core/entity/entity";
import { recordNameOf } from "../../core/record/name";
import { isPublicAccess } from "../../core/use-case/access";
import { useCasePluginOf } from "../../core/use-case/plugin";
import { isPlain } from "../../core/use-case/steps/references";
import type { AccessDeclaration } from "../../core/use-case/types/access.interface";
import type {
	UseCaseCompilation,
	UseCaseTargetInfo,
} from "../../core/use-case/types/plugin.interface";
import { Integer, StringProperty } from "../properties/primitives";
import type { AuditLogMaker, AuditOfMaker } from "./audit.types";
import { listFiltersOf, matchedOf } from "./list-filter";
import { checkOptions, fields, metaOf, type Options } from "./shared";

type Input = Readonly<Record<string, unknown>>;

const MAX_LIMIT = 100;
/** What `auditLog` filters by, as the option `filter` of `list` takes it. */
const FILTER = [
	"principal",
	"entity",
	"operation",
	"action",
	{ key: "createdAt", range: true },
];

/** The use case that gives a page of the entries `whereOf` says, the last first. */
function pageOf(
	target: UseCaseTargetInfo,
	options: Options,
	name: string,
	input: Readonly<Record<string, BlueprintField>>,
	whereOf: (input: Input) => object,
): UseCaseCompilation {
	const { maxLimit = MAX_LIMIT, access } = options;
	if (!isAppendOnly(target.entity)) {
		target.unavailable(
			"it reads the audit log: give it the repository of auditEntriesOf()",
		);
	}
	if (!isPlain(access) || isPublicAccess(access as AccessDeclaration)) {
		target.unavailable(
			"it needs access, and not a public one: whoever calls it reads the values of the entities the log tells of",
		);
	}
	for (const key of ["idempotent", "live", "errors"]) {
		if (options[key] !== undefined) {
			target.unavailable(`it has no option "${key}"`);
		}
	}
	if (!Number.isInteger(maxLimit) || (maxLimit as number) < 1) {
		target.unavailable("the option maxLimit must be a whole number above 0");
	}
	return {
		...metaOf(target, { ...options, name: options.name ?? name }, name),
		blueprint: fields(() => ({
			...input,
			limit: optionalOf(Integer.with({ min: 1, max: maxLimit as number })),
			after: optionalOf(StringProperty),
		})),
		response: fields(() => ({
			items: listOf(target.entity),
			limit: Integer,
			next: optionalOf(StringProperty),
		})),
		dependencies: { repository: target.repository },
		steps: [
			{ run: "whichEntries", fn: whereOf, args: ["$input"], as: "where" },
			{
				find: "repository.findCursor",
				args: [
					{
						where: "$where",
						orderBy: [{ key: "createdAt", direction: "desc" }],
						limit: "$input.limit",
						after: "$input.after",
					},
				],
				as: "page",
			},
			{
				return: {
					items: "$page.items",
					limit: "$page.limit",
					next: "$page.next",
				},
			},
		],
	};
}

/** The history of one entity. */
export const auditOf = useCasePluginOf<"auditOf", AuditOfMaker>("auditOf", {
	description:
		"Gives the audit entries of one entity, by its id, the last first: { items, limit, next }. Experimental.",
	requires: { actions: ["findCursor"] },
	compile: (target, options) => {
		checkOptions(target, options, ["entity", "maxLimit"]);
		const { entity } = options;
		if (!isEntityClass(entity) || isAppendOnly(entity as never)) {
			return target.unavailable(
				"the option entity must be the entity whose history it gives",
			);
		}
		const told = recordNameOf(entity);
		const name = String(options.name ?? `AuditOf${told}`);
		return pageOf(target, options, name, { id: StringProperty }, (input) => ({
			entity: told,
			entityId: matchedOf(name, input, "id"),
		}));
	},
});

/** The entries of every entity. */
export const auditLog = useCasePluginOf<"auditLog", AuditLogMaker>("auditLog", {
	description:
		"Gives the audit entries, the last first, filtered by principal, entity, operation, action and time: { items, limit, next }. Experimental.",
	requires: { actions: ["findCursor"] },
	compile: (target, options) => {
		checkOptions(target, options, ["maxLimit"]);
		const name = String(options.name ?? "AuditLog");
		const filters = isAppendOnly(target.entity)
			? listFiltersOf(target, { filter: FILTER }, undefined, new Set(), name)
			: undefined;
		return pageOf(
			target,
			options,
			name,
			filters?.input ?? {},
			(input) => filters?.whereOf(input) ?? {},
		);
	},
});
