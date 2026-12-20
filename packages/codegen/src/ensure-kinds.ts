/** One `ensure` kind of a steps implementation: whether it takes `other`, and its rule. */
export interface EnsureKindInfo {
	readonly kind: string;
	/** Whether the kind compares `value` with `other` (then required) or checks `value` alone (then `other` is refused). */
	readonly other: boolean;
	readonly rule: string;
}

const ORDER =
	"Both sides are finite numbers or both are Dates (compared by time); anything else throws InvalidUseCaseStep with invalid_comparison.";

/** The kinds an `ensure` step may name, in the order the schema lists them. */
export const ENSURE_KINDS: readonly EnsureKindInfo[] = [
	{
		kind: "exists",
		other: false,
		rule: "Passes when value is neither undefined nor null.",
	},
	{
		kind: "absent",
		other: false,
		rule: "Passes when value is undefined or null.",
	},
	{ kind: "true", other: false, rule: "Passes when value is exactly true." },
	{ kind: "false", other: false, rule: "Passes when value is exactly false." },
	{
		kind: "holds",
		other: false,
		rule: "Passes when the caller has the scope value names (a text, or a reference to one): in the tenant of the call when the use case declares access.tenant, everywhere otherwise. Without a caller, as in a job or a call in process, it fails.",
	},
	{
		kind: "equals",
		other: true,
		rule: "Passes when value equals other, structurally as in queries.",
	},
	{
		kind: "notEquals",
		other: true,
		rule: "Passes when value does not equal other, structurally as in queries.",
	},
	{
		kind: "lessThan",
		other: true,
		rule: `Passes when value < other. ${ORDER} A count guard is find <repo>.count + ensure lessThan the capacity.`,
	},
	{ kind: "atMost", other: true, rule: `Passes when value <= other. ${ORDER}` },
	{
		kind: "atLeast",
		other: true,
		rule: `Passes when value >= other. ${ORDER}`,
	},
	{
		kind: "greaterThan",
		other: true,
		rule: `Passes when value > other. ${ORDER}`,
	},
];
