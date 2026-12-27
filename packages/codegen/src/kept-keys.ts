import { recordPlugin } from "./catalog";

/** The Std record plugins whose keys an entity cannot open to change, as the core has it. */
const KEEPING: ReadonlySet<string> = new Set([
	"accountLink",
	"apiKey",
	"emailLink",
	"identity",
	"secondFactor",
	"session",
	"sessionDevice",
	"teamInvitation",
	"teamMember",
	"verifiable",
]);

/**
 * The plugin, of `plugins`, that keeps `key` out of the `change` of its
 * entities: an update would take it from its input.
 */
export const keeperOf = (
	key: string,
	plugins: Iterable<string>,
): string | undefined =>
	[...plugins].find((name) => {
		const plugin = KEEPING.has(name) ? recordPlugin(name) : undefined;
		return plugin?.keys.includes(key) && !plugin.change.includes(key);
	});
