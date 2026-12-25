import {
	EntityClassBrand,
	EntityEventSettings,
	type EntityEvents,
} from "../entity/event";
import { recordNameOf } from "../record/name";
import { Kind } from "../symbols/kind";
import {
	InvalidRepositoryDeclaration,
	InvalidRepositoryQuery,
} from "./exceptions";
import { patchRefusalOf } from "./patch";
import type { ProviderNumberBounds } from "./types/many.interface";
import type { RepositoryQuery } from "./types/query.interface";
import type {
	AnyRepositoryEntity,
	IRepositoryProvider,
	RepositoryData,
} from "./types/repository.interface";

/** The actions that write many rows, and what each takes besides `where` and `limit`. */
export const MANY_ACTIONS = {
	patchMany: "set",
	incrementMany: "by",
	deleteMany: undefined,
} as const;
export type ManyAction = keyof typeof MANY_ACTIONS;

/** The most rows one write may reach. */
const MAX_ROWS = 10_000;

export const isManyAction = (action: string): action is ManyAction =>
	Object.hasOwn(MANY_ACTIONS, action);

/** Whether a class of `entity`, below the one `entityOf` made, has a member of `names` of its own. */
function ownMemberOf(
	entity: AnyRepositoryEntity,
	names: readonly string[],
): string | undefined {
	for (
		let current: unknown = entity;
		typeof current === "function" &&
		!Object.hasOwn(current, EntityClassBrand) &&
		!Object.hasOwn(current, Kind);
		current = Object.getPrototypeOf(current)
	) {
		const { prototype } = current as { prototype: object };
		const own = names.find((name) => Object.hasOwn(prototype, name));
		if (own !== undefined) return own;
	}
	return undefined;
}

/**
 * Why a repository of `entity` cannot have `action`, which writes the rows
 * where they are: an event, or a rule of the class, would be left out without
 * a word. `undefined` when it can.
 */
export function manyRefusalOf(
	entity: AnyRepositoryEntity,
	action: ManyAction,
): string | undefined {
	const cycle = action === "deleteMany" ? "onDelete" : "onUpdate";
	const { [EntityEventSettings]: events } = entity as unknown as {
		readonly [EntityEventSettings]?: EntityEvents;
	};
	const instead =
		action === "deleteMany"
			? "read them with findMany and delete each"
			: "read them with findMany, change and update each";
	if (events?.[cycle] !== undefined) {
		return `"${action}" makes no event, and ${recordNameOf(entity)} has ${cycle}: ${instead}.`;
	}
	if (action === "deleteMany") {
		const own = ownMemberOf(entity, ["destroy", "onDestroy"]);
		return own === undefined
			? undefined
			: `"deleteMany" deletes without reading the entities, and ${recordNameOf(entity)} declares ${own}, which it would not run: ${instead}.`;
	}
	return patchRefusalOf(entity)?.replace('"patch"', `"${action}"`);
}

/**
 * What a number key of `schema` may hold: its own bounds, inside what a number
 * holds, exactly for an integer. A row out of them could not be read back.
 */
export function boundsOf(schema: {
	readonly type?: unknown;
	readonly minimum?: number;
	readonly maximum?: number;
	readonly exclusiveMinimum?: number;
	readonly exclusiveMaximum?: number;
}): ProviderNumberBounds {
	const most =
		schema.type === "integer" ? Number.MAX_SAFE_INTEGER : Number.MAX_VALUE;
	const { exclusiveMinimum, exclusiveMaximum } = schema;
	return {
		minimum: Math.max(schema.minimum ?? -most, -most),
		maximum: Math.min(schema.maximum ?? most, most),
		...(exclusiveMinimum === undefined ? {} : { exclusiveMinimum }),
		...(exclusiveMaximum === undefined ? {} : { exclusiveMaximum }),
	};
}

/** The first key of `bounds` whose value in `row` leaves them, for a provider with `writeMany`. */
export function keyOutsideOf(
	row: Readonly<Record<string, unknown>>,
	bounds: Readonly<Record<string, ProviderNumberBounds>> = {},
): string | undefined {
	for (const [key, bound] of Object.entries(bounds)) {
		// A driver may give the text of a decimal, or a bigint.
		const value = Number(row[key]);
		const inside =
			value >= bound.minimum &&
			value <= bound.maximum &&
			(bound.exclusiveMinimum === undefined ||
				value > bound.exclusiveMinimum) &&
			(bound.exclusiveMaximum === undefined || value < bound.exclusiveMaximum);
		if (!inside) return key;
	}
	return undefined;
}

/** Throws `InvalidRepositoryDeclaration` when the provider does not write many rows at once, which may only be known once an application starts. */
export function assertWritesMany(
	source: string,
	action: string,
	provider: IRepositoryProvider,
): asserts provider is IRepositoryProvider &
	Required<Pick<IRepositoryProvider, "writeMany">> {
	if (
		provider.capabilities?.many === true &&
		typeof provider.writeMany === "function"
	) {
		return;
	}
	throw new InvalidRepositoryDeclaration({
		source,
		details: {
			reason: `"${action}" needs a provider that writes many rows in one atomic write (capabilities.many). Without one, read them with findMany and a limit, and write each.`,
		},
	});
}

/** The options of a write over many rows, checked. */
export interface ManyOptions {
	readonly where: NonNullable<RepositoryQuery["where"]>;
	readonly limit: number;
	/** The `set` or the `by`, which the action checks. */
	readonly change: unknown;
}

const isPlain = (value: unknown): value is RepositoryData =>
	typeof value === "object" && value !== null && !Array.isArray(value);

/** @throws {@link InvalidRepositoryQuery} for options `action` does not take: a `where` that is missing or empty, and a `limit` that is missing or out of its bounds. */
export function readMany(
	source: string,
	action: ManyAction,
	options: unknown,
): ManyOptions {
	const fail = (reason: string): never => {
		throw new InvalidRepositoryQuery({ source, details: { reason } });
	};
	const change = MANY_ACTIONS[action];
	const known = ["where", "limit", ...(change === undefined ? [] : [change])];
	if (!isPlain(options)) {
		return fail(`"${action}" takes { ${known.join(", ")} }.`);
	}
	const unknown = Object.keys(options).find((key) => !known.includes(key));
	if (unknown !== undefined) fail(`"${action}" takes no "${unknown}".`);
	const { where, limit } = options;
	if (!isPlain(where) || Object.keys(where).length === 0) {
		return fail(
			`"${action}" needs a where with a condition: without one it would write every row.`,
		);
	}
	if (
		!Number.isInteger(limit) ||
		(limit as number) < 1 ||
		(limit as number) > MAX_ROWS
	) {
		fail(
			`"${action}" needs a limit, the most rows it may write: a whole number from 1 to ${MAX_ROWS}.`,
		);
	}
	return {
		where,
		limit: limit as number,
		change: change === undefined ? undefined : options[change],
	};
}
