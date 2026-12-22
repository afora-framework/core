import { describe, expect, test } from "bun:test";
import { checkSpec, type Spec } from "../src";

const specOf = (repository: string, actions?: readonly string[]): Spec =>
	({
		version: 1,
		name: "blog",
		output: { dir: "src/domain" },
		provider: "inMemory",
		entities: {
			Member: {
				fields: { name: "text", sessionVersion: "integer" },
				plugins: ["authenticatable"],
			},
		},
		repositories: {
			Members: {
				entity: "Member",
				...(actions === undefined ? {} : { actions }),
			},
		},
		useCases: {
			Register: {
				generic: "register",
				repository: "Members",
				options: { values: { sessionVersion: 0 } },
				access: { public: true },
			},
		},
		commands: { Auth: { useCases: { register: "Register" } } },
		outputs: {
			Api: {
				commands: ["Auth"],
				pipe: [
					{
						sink: "hono",
						options: {
							auth: {
								jwt: { secret: { env: "JWT_SECRET" }, issuer: "blog" },
								check: { repository, versionFrom: "sessionVersion" },
							},
						},
					},
				],
			},
		},
	}) as Spec;

const PATH = "outputs.Api.pipe.0.options.auth.check.repository";
const stages = [
	{ name: "hono", module: "@afora/hono", export: "hono", kind: "sink" },
] as const;
const check = (spec: Spec) => {
	const { issues, warnings } = checkSpec(spec, {}, { stages });
	expect(issues).toEqual([]);
	return warnings;
};

describe("auth.check of a sink", () => {
	test("a repository whose written actions lack findById is a warning that names both (#526)", () => {
		const warnings = check(specOf("Members", ["create", "findByEmail"]));
		expect(warnings.map(({ code, path }) => [code, path.join(".")])).toEqual([
			["auth_check_without_find_by_id", PATH],
		]);
		expect(warnings[0]?.message).toContain("repositories.Members.actions");
		expect(warnings[0]?.message).toContain('"findById"');
	});

	test("a repository the spec does not declare is the same warning (#526)", () => {
		// "Member" is declared, but as an entity.
		for (const name of ["Users", "Member"]) {
			const warnings = check(
				specOf(name, ["create", "findByEmail", "findById"]),
			);
			expect(warnings.map(({ code, path }) => [code, path.join(".")])).toEqual([
				["auth_check_without_find_by_id", PATH],
			]);
			expect(warnings[0]?.message).toContain(`"${name}"`);
		}
	});

	test("nothing is said when actions is left out, or lists findById (#526)", () => {
		expect(check(specOf("Members"))).toEqual([]);
		expect(
			check(specOf("Members", ["create", "findByEmail", "findById"])),
		).toEqual([]);
	});

	test("a repository of an extended spec with no actions names that spec, where they go (#526)", () => {
		const { commands, outputs, ...base } = specOf("Members");
		const spec = {
			version: 1,
			name: "site",
			output: { dir: "src/domain" },
			provider: "inMemory",
			extends: ["./accounts.json"],
			commands,
			outputs,
		} as Spec;
		const { warnings } = checkSpec(
			spec,
			{ "./accounts.json": { spec: { ...base, name: "accounts" } as Spec } },
			{ stages },
		);
		const [warning, ...others] = warnings;
		expect(others).toEqual([]);
		expect(warning?.code).toBe("auth_check_without_find_by_id");
		expect(warning?.path.join(".")).toBe(PATH);
		expect(warning?.message).toContain(
			'the extended spec "accounts" (./accounts.json)',
		);
		expect(warning?.message).toContain(
			'write repositories.Members.actions there, with "findById"',
		);
	});
});
