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

test("a sensitive option may name a variable of the environment, read when it is used (#676)", () => {
	let given: unknown;
	const read = useCasePluginOf("readEnv", {
		compile: (_target, options) => {
			given = options.key;
			return {
				name: "ReadEnv",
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
		{
			name: "Note",
			formulas: [context.keyed({ key: { env: "AFORA_TEST_KEY" } })],
		},
	) {}
	const Notes = repositoryOf({ entity: Note, actions: ["create"] });
	commandOf({
		name: "Desk",
		useCases: resourceOf(Notes, { path: "/notes", actions: [] }),
	});
	const value = given as () => string;
	expect(value).toThrow("AFORA_TEST_KEY is not set");
	process.env.AFORA_TEST_KEY = "hunter2";
	try {
		expect(value()).toBe("hunter2");
		const described = JSON.stringify(formulasOf(Note));
		expect(described).toContain('{"env":"AFORA_TEST_KEY"}');
		expect(described).not.toContain("hunter2");
	} finally {
		delete process.env.AFORA_TEST_KEY;
	}
});
