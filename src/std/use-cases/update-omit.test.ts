import { expect, test } from "bun:test";
import {
	applicationOf,
	blueprintOf,
	commandOf,
	entityOf,
	inMemoryProvider,
	repositoryOf,
} from "../../index";

class Note extends entityOf(
	blueprintOf((ctx) => ({ title: ctx.string, pinnedAt: ctx.dateTime })),
	{ change: ["title", "pinnedAt"] },
) {}

test("update takes no input for a key left out by omit (#676)", async () => {
	const Notes = repositoryOf({
		entity: Note,
		actions: ["findById", "create", "update"],
	});
	const App = applicationOf({
		name: "omit",
		commands: {
			Desk: commandOf({
				name: "Desk",
				useCases: (ctx) => ({
					UpdateNote: ctx.update(Notes, { omit: ["pinnedAt"] }),
				}),
			}),
		},
		repositories: { Notes },
		entities: { Note },
		provider: inMemoryProvider(),
	});
	const [update] = Object.values(
		(App.describe() as unknown as { useCases: Record<string, object> })
			.useCases,
	) as { input: object }[];
	expect(Object.keys(update?.input ?? {})).toEqual(["id", "title"]);
});
