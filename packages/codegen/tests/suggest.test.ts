import { describe, expect, test } from "bun:test";
import { type Spec, validateSpec } from "../src";
import { catalog, KEYLESS_REPOSITORY_ACTIONS } from "../src/catalog";
import { editDistance, suggestionOf } from "../src/suggest";

describe("suggestionOf", () => {
	test("the one close name, else nothing", () => {
		expect(editDistance("emial", "email")).toBe(2);
		expect(suggestionOf("emial", ["email", "text", "slug"])).toBe("email");
		expect(suggestionOf("Email", ["email", "url"])).toBe("email");
		expect(suggestionOf("lessThen", ["lessThan", "atMost"])).toBe("lessThan");
		// Nothing close.
		expect(suggestionOf("password2fa", ["email", "text"])).toBeUndefined();
		// Two names as close as each other: no single fix.
		expect(suggestionOf("cat", ["bat", "hat"])).toBeUndefined();
		// A short name only within one edit.
		expect(suggestionOf("ab", ["xy"])).toBeUndefined();
		// The name itself is not a suggestion.
		expect(suggestionOf("email", ["email"])).toBeUndefined();
	});

	test("a name of one or two characters is matched only by case", () => {
		expect(suggestionOf("d", ["id", "url"])).toBeUndefined();
		expect(suggestionOf("ur", ["id", "url"])).toBeUndefined();
		expect(suggestionOf("ID", ["id", "url"])).toBe("id");
		expect(suggestionOf("Ip", ["ip", "id"])).toBe("ip");
		// Three characters: one edit again.
		expect(suggestionOf("urk", ["id", "url"])).toBe("url");
	});
});

/** The issues of a spec as `code @ path -> suggestion`. */
function suggestions(spec: unknown): string[] {
	return validateSpec(spec as Spec)
		.filter((issue) => issue.suggestion !== undefined)
		.map(
			(issue) =>
				`${issue.code} @ ${issue.path.join(".")} -> ${issue.suggestion}`,
		);
}

const base = {
	version: 1,
	blueprints: { Address: { fields: { street: "string" } } },
	entities: {
		User: { fields: { name: "text", email: "email" }, unique: ["email"] },
	},
	repositories: { Users: { entity: "User", actions: ["findById", "create"] } },
	exceptions: { UserMissing: { layer: "use-case" } },
};

describe("an issue carries the fix when it is one name", () => {
	test("unknown_type: a Std property and a declared type", () => {
		expect(
			suggestions({
				...base,
				entities: {
					User: {
						fields: { name: "text", email: "emial", home: "Adress" },
						unique: ["name"],
					},
				},
			}),
		).toEqual([
			"unknown_type @ entities.User.fields.email.type -> email",
			"unknown_type @ entities.User.fields.home.type -> Address",
		]);
	});

	test("the message ends with the fix, and the code and path stay", () => {
		const [found] = validateSpec({
			...base,
			entities: { User: { fields: { email: "emial" }, unique: ["email"] } },
		} as unknown as Spec).filter((issue) => issue.code === "unknown_type");
		expect(found?.message).toEndWith('Did you mean "email"?');
		expect(found?.path).toEqual([
			"entities",
			"User",
			"fields",
			"email",
			"type",
		]);
	});

	test("unknown_key, unknown_action and action_unknown_key", () => {
		expect(
			suggestions({
				...base,
				entities: {
					User: {
						fields: { name: "text", email: "email" },
						uniqe: ["email"],
					},
				},
			}),
		).toEqual(["unknown_key @ entities.User.uniqe -> unique"]);
		expect(
			suggestions({
				...base,
				repositories: {
					Users: { entity: "User", actions: ["findByEmial", "craete"] },
				},
			}),
		).toEqual([
			"action_unknown_key @ repositories.Users.actions.0 -> findByEmail",
			"unknown_action @ repositories.Users.actions.1 -> create",
		]);
	});

	test("a step: its kind, an ensure kind, an action of a dependency", () => {
		const useCase = (steps: unknown[]) => ({
			...base,
			useCases: {
				Get: {
					input: { fields: { id: "id" } },
					response: { fields: { user: "User" } },
					dependencies: { users: "Users" },
					errors: ["UserMissing"],
					implementation: { steps },
				},
			},
		});
		expect(
			suggestions(
				useCase([
					{ fnd: "users.findById", args: ["$input.id"], as: "user" },
					{ return: { user: "$user" } },
				]),
			),
		).toContainEqual(
			"unknown_step @ useCases.Get.implementation.steps.0 -> find",
		);
		expect(
			suggestions(
				useCase([
					{ find: "users.findById", args: ["$input.id"], as: "user" },
					{ ensure: "exist", value: "$user", error: "UserMissing" },
					{ return: { user: "$user" } },
				]),
			),
		).toEqual([
			"invalid_step @ useCases.Get.implementation.steps.1.ensure -> exists",
		]);
		expect(
			suggestions(
				useCase([
					{ find: "users.findByld", args: ["$input.id"], as: "user" },
					{ return: { user: "$user" } },
				]),
			),
		).toEqual([
			"unknown_action @ useCases.Get.implementation.steps.0.find -> findById",
		]);
	});

	test("unknown_stage and unknown_provider", () => {
		expect(
			suggestions({
				...base,
				provider: "inMemroy",
				useCases: {},
				commands: { Accounts: { useCases: {} } },
				outputs: {
					Api: { commands: ["Accounts"], pipe: [{ sink: "openap" }] },
				},
			}).sort(),
		).toEqual([
			"unknown_provider @ provider -> inMemory",
			"unknown_stage @ outputs.Api.pipe.0.sink -> openapi",
		]);
	});

	test("no suggestion when nothing is close, or two are as close", () => {
		expect(
			suggestions({
				...base,
				entities: {
					User: { fields: { name: "text", email: "zzzzzz" }, unique: ["name"] },
				},
			}),
		).toEqual([]);
	});
});

describe("the repository actions come from the catalog", () => {
	test("the keyless actions are the catalog's, findById and the keyed ones aside", () => {
		expect([...KEYLESS_REPOSITORY_ACTIONS]).toEqual(
			catalog()
				.repositoryActions.map(({ action }) => action)
				.filter((action) => action !== "findById" && !action.includes("<")),
		);
	});

	test("the validator accepts each of them and lists them in the message", () => {
		const issues = validateSpec({
			...base,
			entities: {
				User: {
					fields: { name: "text", email: "email", views: "integer" },
					unique: ["email"],
					change: ["views"],
				},
			},
			repositories: {
				Users: {
					entity: "User",
					deletion: "soft",
					actions: [...KEYLESS_REPOSITORY_ACTIONS, "nope"],
				},
			},
		} as unknown as Spec);
		expect(issues.map((found) => found.code)).toEqual(["unknown_action"]);
		expect(issues[0]?.message).toContain(
			`Use ${KEYLESS_REPOSITORY_ACTIONS.join(", ")}, findBy<Key> or findManyBy<Key>.`,
		);
	});
});
