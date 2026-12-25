type Json = Record<string, unknown>;

const isObject = (value: unknown): value is Json =>
	typeof value === "object" && value !== null && !Array.isArray(value);

/**
 * The events of an entity that carry a payload, by name in order, each with
 * the blueprint that is its payload, or its keys; nothing when none does. Reads
 * the `events` of a spec and those of a description.
 */
export function payloadsViewOf(events: unknown): {
	readonly payloads?: Readonly<Record<string, string | readonly string[]>>;
} {
	const found = new Map<string, string | readonly string[]>();
	for (const event of Object.values(isObject(events) ? events : {}).flat()) {
		if (!isObject(event)) continue;
		const { name, payload } = event;
		if (typeof payload === "string") found.set(String(name), payload);
		else if (isObject(payload)) {
			found.set(
				String(name),
				typeof payload.ref === "string"
					? payload.ref
					: Object.keys(isObject(payload.fields) ? payload.fields : {}),
			);
		}
	}
	return found.size === 0
		? {}
		: {
				payloads: Object.fromEntries(
					[...found].sort(([a], [b]) => (a < b ? -1 : 1)),
				),
			};
}
