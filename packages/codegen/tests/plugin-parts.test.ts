import { expect, test } from "bun:test";
import {
	applicationOf,
	blueprintOf,
	commandOf,
	entityOf,
	inMemoryProvider,
	repositoryOf,
	useCasePluginOf,
} from "@afora/core";
import { extractSpec } from "../src";

test("a use case of a plugin that answers in parts is extracted as a hand-written one, with them (#676)", () => {
	class Note extends entityOf(
		blueprintOf((ctx) => ({ title: ctx.string })),
		{
			name: "Note",
		},
	) {}
	const provider = inMemoryProvider();
	const Notes = repositoryOf({ entity: Note, provider, actions: ["create"] });
	const Speak = useCasePluginOf("speak", {
		compile: (target) => ({
			name: "SpeakNote",
			blueprint: blueprintOf((ctx) => ({ words: ctx.string })),
			response: blueprintOf((ctx) => ({ total: ctx.integer })),
			parts: blueprintOf((ctx) => ({ text: ctx.string })),
			dependencies: { repository: target.repository },
			async *stream() {
				yield { text: "a" };
				return { total: 1 };
			},
		}),
	}).make(Notes);
	const App = applicationOf({
		name: "talk",
		provider,
		entities: { Note },
		repositories: { Notes },
		useCases: { SpeakNote: Speak },
		commands: {
			Talk: commandOf({ name: "Talk", useCases: { speak: Speak } }),
		},
	});

	const { useCases } = extractSpec(App, {
		imports: { "useCases.SpeakNote": "../speak#Speak" },
	});

	expect(useCases?.SpeakNote).toMatchObject({
		parts: { fields: { text: "string" } },
		implementation: { import: "../speak#Speak" },
	});
});
