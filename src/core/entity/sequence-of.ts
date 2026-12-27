import { type TInteger, type TOptional, Type } from "typebox";
import { recordPropertyLineage } from "../property/lineage";
import { type PropertyClass, propertyOf } from "../property/property";
import type {
	SequenceMark,
	SequenceSettings,
} from "../property/types/property-type.interface";
import { InvalidSequence } from "./exceptions";

/** What `sequenceOf` takes. */
export interface SequenceOptions {
	/**
	 * The key of the entity its numbers are counted by, as `projectId`: a
	 * required text or number, or an entity (counted by its id). Without it,
	 * they are counted in the whole repository, or in each tenant of one with
	 * a `scope`.
	 */
	readonly per?: string;
}

/**
 * A number `repository.create` assigns, counted from 1 inside the value of
 * the key `per` (and inside the tenant, in a repository with a `scope`): the
 * deploys of a project are 1, 2, 3..., and so are those of another one. Only a
 * key of an entity is counted. It reads `undefined` until the entity is
 * created, no input takes it, and neither it nor the key of `per` ever
 * changes. The repository needs a provider with `capabilities.sequences`.
 *
 * @throws {@link InvalidSequence} when the options are not `{ per?: key }`.
 *
 * @example
 * ```ts
 * import { blueprintOf, entityOf, repositoryOf } from "@afora/core";
 *
 * class Deploy extends entityOf(
 * 	blueprintOf((ctx) => ({
 * 		projectId: ctx.string,
 * 		number: ctx.sequence({ per: "projectId" }),
 * 	})),
 * 	{ name: "Deploy" },
 * ) {}
 * const Deploys = repositoryOf({ entity: Deploy, actions: ["create"] });
 *
 * (await Deploys.create({ projectId: "site" })).number; // 1
 * (await Deploys.create({ projectId: "site" })).number; // 2
 * (await Deploys.create({ projectId: "docs" })).number; // 1
 * ```
 */
export function sequenceOf(
	options: SequenceOptions = {},
): PropertyClass<TOptional<TInteger>, number> & SequenceMark {
	const fail = (reason: string): never => {
		throw new InvalidSequence({ source: "sequenceOf", details: { reason } });
	};
	if (typeof options !== "object" || options === null) {
		fail('expected { per: key }, e.g. { per: "projectId" }.');
	}
	const { per, ...extra } = options;
	if (Object.keys(extra).length > 0) {
		fail(`it takes "per", not ${Object.keys(extra).join(", ")}.`);
	}
	if (per !== undefined && (typeof per !== "string" || per === "")) {
		fail("expected per to be the name of a key of the entity.");
	}
	const settings: SequenceSettings = Object.freeze(
		per === undefined ? {} : { per },
	);
	const Property = propertyOf({
		name: "sequence",
		schema: Type.Integer({
			minimum: 1,
			maximum: Number.MAX_SAFE_INTEGER,
			readOnly: true,
		}),
		// It has no value until `create` assigns it.
		optional: true,
		default: 1,
	});
	Object.assign(Property.type, { sequence: settings });
	recordPropertyLineage(Property, {
		kind: "factory",
		factory: "sequenceOf",
		args: Object.freeze({ ...settings }),
	});
	return Property as typeof Property & SequenceMark;
}
