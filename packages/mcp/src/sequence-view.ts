type Json = Record<string, unknown>;

const isObject = (value: unknown): value is Json =>
	typeof value === "object" && value !== null && !Array.isArray(value);

/** The settings of the sequence `field` is, in a spec or in a description. */
function sequenceOfField(field: unknown): Json | undefined {
	if (!isObject(field)) return undefined;
	if (isObject(field.sequence)) return field.sequence;
	const { lineage } = field;
	return isObject(lineage) && lineage.factory === "sequenceOf"
		? isObject(lineage.args)
			? lineage.args
			: {}
		: undefined;
}

/**
 * The sequences among the `fields` of an entity, by key, each with the key it
 * is counted by (`null` for none); nothing when it has none.
 */
export function sequencesViewOf(fields: unknown): {
	readonly sequences?: Readonly<Record<string, string | null>>;
} {
	const found = Object.entries(isObject(fields) ? fields : {}).flatMap(
		([key, field]) => {
			const sequence = sequenceOfField(field);
			return sequence === undefined
				? []
				: [[key, typeof sequence.per === "string" ? sequence.per : null]];
		},
	);
	return found.length === 0 ? {} : { sequences: Object.fromEntries(found) };
}
