/*
 * The steps, and the actions, that write every row a `where` matches (#664).
 * No import here: the lists of kinds are read while modules load.
 */

/** The fields of each step. */
export const MANY_SHAPES = {
	patchMany: {
		required: ["patchMany", "where", "set", "limit"],
		optional: ["as"],
	},
	incrementMany: {
		required: ["incrementMany", "where", "by", "limit"],
		optional: ["as"],
	},
	deleteMany: { required: ["deleteMany", "where", "limit"], optional: ["as"] },
} as const;

export type ManyKind = keyof typeof MANY_SHAPES;

export const MANY_KINDS = ["patchMany", "incrementMany", "deleteMany"] as const;

export const isManyKind = (kind: unknown): kind is ManyKind =>
	(MANY_KINDS as readonly unknown[]).includes(kind);

/** The kind of a step that writes many rows, and the repository it names. */
export function manyOf(
	step: Readonly<Record<string, unknown>>,
): { readonly kind: ManyKind; readonly repository: string } | undefined {
	for (const kind of MANY_KINDS) {
		const repository = step[kind];
		if (typeof repository === "string") return { kind, repository };
	}
	return undefined;
}

/** The most rows one step may write. */
export const MAX_MANY = 10_000;
