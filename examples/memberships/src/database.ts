import { inMemoryProvider, providerFrom } from "@afora/core";
import { Settings } from "./domain/environments";

/**
 * The database of the application, made by `App.start()` from the `Settings`
 * variables; afora.json names it as the key `database` of its `providers`.
 * Only memory is wired: a `MEMBERSHIPS_DB` fails the start, so that nothing
 * is kept in memory by surprise.
 */
export const database = providerFrom(Settings, (env) => {
	if (env.MEMBERSHIPS_DB !== undefined) {
		throw new Error("MEMBERSHIPS_DB is not supported yet: leave it unset.");
	}
	return inMemoryProvider();
});
