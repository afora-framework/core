import {
	applicationOf,
	blueprintOf,
	commandOf,
	entityOf,
	inMemoryProvider,
	repositoryOf,
	resourceOf,
} from "@afora/core";
import type { IRepositoryProvider } from "@afora/core/adapters";
import { NotificationFormulas } from "../src/index";

const formulas = [
	NotificationFormulas.context.notificationPreferences({
		notifications: ["orderShipped", "mention"],
	}),
] as const;

/** New classes each time: the notices that read one are kept by its class. */
function entities() {
	class Preference extends entityOf(
		blueprintOf(() => ({})),
		{ name: "Preference", formulas },
	) {}
	class TeamPreference extends entityOf(
		blueprintOf((ctx) => ({ teamId: ctx.string })),
		{ name: "Preference", formulas },
	) {}
	return { Preference, TeamPreference };
}

/** An application with the preferences, in one tenant or in none. */
export function preferencesOf({
	tenants = false,
	provider = inMemoryProvider() as IRepositoryProvider,
} = {}) {
	const { Preference, TeamPreference } = entities();
	const entity = (tenants ? TeamPreference : Preference) as typeof Preference;
	const Preferences = repositoryOf({
		entity,
		actions: ["findByChoice", "findMany", "create", "update"],
		...(tenants ? { scope: { key: "teamId", context: "teamId" } } : {}),
	} as never) as never;
	const Notices = commandOf({
		name: "Notices",
		transaction: true,
		context: blueprintOf((ctx) => ({
			userId: ctx.optional.string,
			teamId: ctx.optional.string,
		})),
		useCases: resourceOf(Preferences, { path: "/preferences", actions: [] }),
	});
	const App = applicationOf({
		name: "shop",
		provider,
		entities: { Preference: entity },
		repositories: { Preferences },
		commands: { Notices },
	});
	return {
		App,
		Entity: entity,
		Preferences,
		run: (name: string, input: unknown, userId?: string, teamId?: string) =>
			// biome-ignore lint/suspicious/noExplicitAny: the operations of a formula, by name
			(App.commands.Notices as any).run(name, input, {
				context: {
					...(userId === undefined ? {} : { userId }),
					...(teamId === undefined ? {} : { teamId }),
				},
			}) as Promise<{ items: unknown[] } & Record<string, unknown>>,
	};
}
