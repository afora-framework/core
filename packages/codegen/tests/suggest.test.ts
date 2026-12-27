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

	test("unknown_type: a name in the other family is matched only by case", () => {
		expect(
			suggestions({
				...base,
				entities: {
					User: {
						fields: {
							name: "Text",
							email: "Email",
							home: "address",
							work: "Emial",
							other: "adress",
						},
						unique: ["name"],
					},
				},
			}),
		).toEqual([
			"unknown_type @ entities.User.fields.email.type -> email",
			"unknown_type @ entities.User.fields.home.type -> Address",
			"unknown_type @ entities.User.fields.name.type -> text",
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

describe("a suggestion is only a name that would pass", () => {
	const getUser = (
		fields: Record<string, unknown>,
		steps: unknown[],
		errors: string[] = ["UserMissing"],
	) => ({
		...base,
		useCases: {
			Get: {
				input: { fields: { id: "id" } },
				response: { fields: { user: "User" } },
				...fields,
				errors,
				implementation: { steps },
			},
		},
	});
	const found = [{ find: "users.findById", args: ["$input.id"], as: "user" }];

	test("a field type: across Std properties and declared types, only by case", () => {
		// `Emal` is one edit from the Std `email`, but differs in more than case.
		expect(
			suggestions({
				...base,
				entities: {
					User: { fields: { email: "Emal" }, unique: ["email"] },
				},
			}),
		).toEqual([]);
	});

	test("$context only when the use case declares a context", () => {
		expect(
			suggestions(
				getUser({ dependencies: { users: "Users" } }, [
					...found,
					{ return: { user: "$contxt.user" } },
				]),
			),
		).toEqual([]);
	});

	test("a dependency: only a use case, a repository, an environment, a service or Logger", () => {
		// `Adress` is one edit from the blueprint `Address`, which is not a dependency.
		expect(
			suggestions(
				getUser({ dependencies: { users: "Users", home: "Adress" } }, [
					...found,
					{ return: { user: "$user" } },
				]),
			),
		).toEqual([]);
	});

	test("ensure.error: only an exception the use case lists in its errors", () => {
		const ensure = (errors: string[]) =>
			suggestions(
				getUser(
					{ dependencies: { users: "Users" } },
					[
						...found,
						{ ensure: "exists", value: "$user", error: "UserMisin" },
						{ return: { user: "$user" } },
					],
					errors,
				),
			);
		expect(ensure([])).toEqual([]);
		expect(ensure(["UserMissing"])).toEqual([
			"unknown_exception @ useCases.Get.implementation.steps.1.error -> UserMissing",
		]);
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
					indexes: { words: { where: [], search: ["name"] } },
				},
			},
		} as unknown as Spec);
		expect(issues.map((found) => found.code)).toEqual(["unknown_action"]);
		expect(issues[0]?.message).toContain(
			`Use ${KEYLESS_REPOSITORY_ACTIONS.join(", ")}, findBy<Key> or findManyBy<Key>.`,
		);
	});
});

describe("editDistance with a limit (#465)", () => {
	test("is the distance up to the limit, and above it past the limit (#465)", () => {
		const words = ["", "a", "ab", "post", "posts", "pots", "stop", "title"];
		for (const a of words) {
			for (const b of words) {
				const whole = editDistance(a, b);
				for (const limit of [0, 1, 2, 3]) {
					const found = editDistance(a, b, limit);
					if (whole <= limit) expect(found).toBe(whole);
					else expect(found).toBeGreaterThan(limit);
				}
			}
		}
	});

	test("a long name is compared along the diagonal only (#465)", () => {
		// Whole, these are 10,000,000,000 comparisons: more than the test may take.
		const long = "a".repeat(100_000);
		expect(suggestionOf(`${long}b`, [`${long}c`])).toBe(`${long}c`);
		expect(suggestionOf(`P${long}`, [`P${"b".repeat(100_000)}`])).toBe(
			undefined,
		);
	});
});
