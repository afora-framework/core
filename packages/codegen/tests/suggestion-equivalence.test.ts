import { describe, expect, test } from "bun:test";
import { type Spec, validateSpec } from "../src";
import baseline from "./suggestion-equivalence/baseline.json";
import { SPECS } from "./suggestion-equivalence/specs";

/**
 * The issues each spec gives as `code @ path -> suggestion`, only those that
 * carry one. One entry per place a suggestion comes from.
 */
const SUGGESTIONS: Readonly<Record<string, readonly string[]>> = {
	"type: a Std property misspelled": [
		"unknown_type @ entities.User.fields.email.type -> email",
	],
	"type: a Std property in the wrong case": [
		"unknown_type @ entities.User.fields.email.type -> email",
		"unknown_type @ entities.User.fields.name.type -> text",
	],
	"type: a declared type in the wrong case": [
		"unknown_type @ entities.User.fields.home.type -> Address",
	],
	"type: a declared type misspelled": [
		"unknown_type @ entities.User.fields.home.type -> Address",
	],
	// A name of one or two characters is matched only by case.
	"type: one- and two-character names": [],
	"type: nothing close": [],
	"key: misspelled entity key": ["unknown_key @ entities.User.uniqe -> unique"],
	"unique: a field misspelled": [
		"unknown_field @ entities.User.unique.0 -> email",
	],
	"sensitive: a field misspelled": [
		"unknown_field @ entities.User.sensitive.0 -> name",
	],
	"change: a field misspelled": [
		"unknown_field @ entities.User.change.0 -> name",
	],
	"repository: entity misspelled": [
		"unknown_entity @ repositories.Users.entity -> User",
	],
	"repository: entity in the wrong case": [
		"unknown_entity @ repositories.Users.entity -> User",
	],
	"actions: a key and an action misspelled": [
		"action_unknown_key @ repositories.Users.actions.0 -> findByEmail",
		"unknown_action @ repositories.Users.actions.1 -> create",
	],
	// `name` is not unique: findByName would fail with action_not_unique.
	"actions: findBy of a key that is not unique": [],
	"actions: findManyBy of a key misspelled": [
		"action_unknown_key @ repositories.Users.actions.0 -> findManyByName",
	],
	"actions: a bare prefix": [],
	"errors: an exception misspelled": [
		"unknown_exception @ useCases.Get.errors.0 -> UserMissing",
		"unknown_exception @ useCases.Get.errors.1 -> RepositoryUniqueViolation",
	],
	"dependencies: a repository misspelled": [
		"unknown_dependency @ useCases.Get.dependencies.users -> Users",
	],
	"dependencies: an environment in the wrong case": [
		"unknown_dependency @ useCases.Get.dependencies.mail -> Mail",
	],
	"step: kind misspelled": [
		"unknown_step @ useCases.Get.implementation.steps.0 -> find",
	],
	"step: ensure kind misspelled": [
		"invalid_step @ useCases.Get.implementation.steps.1.ensure -> exists",
	],
	"step: action of a dependency misspelled": [
		"unknown_action @ useCases.Get.implementation.steps.0.find -> findById",
	],
	"step: error misspelled": [
		"unknown_exception @ useCases.Get.implementation.steps.1.error -> UserMissing",
	],
	"$reference: a binding misspelled": [
		"unbound_reference @ useCases.Get.implementation.steps.1.return.user -> $user",
	],
	"$reference: input misspelled": [
		"unbound_reference @ useCases.Get.implementation.steps.0.args.0 -> $input.id",
	],
	"$reference: an environment misspelled": [
		"unknown_dependency @ useCases.Get.implementation.steps.1.return.url -> $env.mail.URL",
	],
	"layer: misspelled": [
		"invalid_layer @ exceptions.UserMissing.layer -> use-case",
	],
	"layer: wrong case": [
		"invalid_layer @ exceptions.UserMissing.layer -> repository",
	],
	"provider and stage misspelled": [
		"unknown_stage @ outputs.Api.pipe.0.sink -> openapi",
		"unknown_provider @ provider -> inMemory",
	],
};

const before = baseline as Readonly<
	Record<
		string,
		readonly {
			code: string;
			path: readonly (string | number)[];
			message: string;
		}[]
	>
>;

describe("suggestion changes only the message, against 27.1.0-beta.5", () => {
	test("every spec has a baseline and an expected list", () => {
		expect(Object.keys(before).sort()).toEqual(Object.keys(SPECS).sort());
		expect(Object.keys(SUGGESTIONS).sort()).toEqual(Object.keys(SPECS).sort());
	});

	for (const [name, spec] of Object.entries(SPECS)) {
		test(name, () => {
			const issues = validateSpec(spec as Spec);
			// The same codes and paths, in the same order and number.
			expect(issues.map(({ code, path }) => ({ code, path }))).toEqual(
				(before[name] ?? []).map(({ code, path }) => ({ code, path })),
			);
			// The message is the old one, plus the fix when there is one.
			for (const [index, found] of issues.entries()) {
				const old = before[name]?.[index]?.message;
				expect(found.message).toBe(
					found.suggestion === undefined
						? (old as string)
						: `${old} Did you mean "${found.suggestion}"?`,
				);
			}
			expect(
				issues
					.filter((found) => found.suggestion !== undefined)
					.map(
						(found) =>
							`${found.code} @ ${found.path.join(".")} -> ${found.suggestion}`,
					),
			).toEqual([...(SUGGESTIONS[name] ?? [])]);
		});
	}
});
