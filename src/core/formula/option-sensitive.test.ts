import { expect, test } from "bun:test";
import { Type } from "typebox";
import {
	formulaCatalogOf,
	formulaOf,
	formulaOption,
	formulasOf,
} from "../../experimental";
import {
	blueprintOf,
	commandOf,
	entityOf,
	propertyOf,
	repositoryOf,
	resourceOf,
	useCasePluginOf,
} from "../../index";

const Secret = propertyOf({
	name: "Secret",
	schema: Type.String(),
	sensitive: true,
});

test("a sensitive option of a formula reaches its use case as a function, and nothing describes it (#676)", () => {
	let given: unknown;
	const read = useCasePluginOf("read", {
		compile: (_target, options) => {
			given = options.key;
			return {
				name: "Read",
				blueprint: blueprintOf(() => ({})),
				response: blueprintOf(() => ({})),
				steps: [{ return: {} }],
			};
		},
	});
	const keyed = formulaOf("keyed", {
		options: { key: { type: "value", field: Secret } },
		useCases: {
			read: {
				plugin: read,
				options: { key: formulaOption("key") },
				access: { public: true },
			},
		},
	});
	const { context } = formulaCatalogOf(keyed);
	class Note extends entityOf(
		blueprintOf(() => ({})),
		{ name: "Note", formulas: [context.keyed({ key: "hunter2" })] },
	) {}
	const Notes = repositoryOf({ entity: Note, actions: ["create"] });
	commandOf({
		name: "Desk",
		useCases: resourceOf(Notes, { path: "/notes", actions: [] }),
	});
	expect((given as () => string)()).toBe("hunter2");
	expect(JSON.stringify(formulasOf(Note))).not.toContain("hunter2");
});
