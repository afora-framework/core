import { describe, expect, test } from "bun:test";
import { type Spec, validateSpec } from "../src";

const secret = { env: "JWT_SECRET" };
const short = { secret, issuer: "clinic" };
const long = { ...short, refresh: { expiresIn: 604_800 } };

const specOf = (login: unknown, refresh: unknown): Spec =>
	({
		version: 1,
		name: "clinic",
		output: { dir: "src/domain" },
		provider: "inMemory",
		entities: {
			User: { fields: { name: "text" }, plugins: ["authenticatable"] },
			Admin: { fields: { name: "text" }, plugins: ["authenticatable"] },
		},
		repositories: {
			Users: { entity: "User", actions: ["findById", "findByEmail"] },
			Admins: { entity: "Admin", actions: ["findById", "findByEmail"] },
		},
		useCases: { Login: login, Refresh: refresh },
	}) as Spec;

const useCase = (generic: string, options?: unknown, repository = "Users") => ({
	generic,
	repository,
	...(options === undefined ? {} : { options }),
});
const at = (issues: readonly { code: string; path: readonly unknown[] }[]) =>
	issues.map((issue) => `${issue.code}@${issue.path.join(".")}`);

describe("the refresh token of the standard use cases", () => {
	test.each([
		["a token without refresh", { token: short }],
		["no token", {}],
		["no options", undefined],
	])("a refresh with %s is refused at its token (#553)", (_name, options) => {
		const issues = validateSpec(
			specOf(useCase("login", { token: long }), useCase("refresh", options)),
		);
		expect(at(issues)).toEqual([
			"invalid_generic_option@useCases.Refresh.options.token",
		]);
		expect(issues[0]?.message).toContain("token.refresh");
	});

	test("a login and a refresh whose tokens have refresh are valid (#553)", () => {
		const spec = specOf(
			useCase("login", { token: long }),
			useCase("refresh", { token: long }),
		);
		expect(validateSpec(spec)).toEqual([]);
	});

	test("a login needs no refresh in its token (#553)", () => {
		for (const options of [{ token: short }, undefined]) {
			const spec = specOf(useCase("login", options), useCase("get"));
			expect(validateSpec(spec)).toEqual([]);
		}
	});
});
