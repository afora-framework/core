import { describe, expect, test } from "bun:test";
import { type Spec, validateSpec } from "../src";

// biome-ignore lint/suspicious/noExplicitAny: a JSON draft the tests change freely
type Any = any;

const spec: Any = {
	version: 1,
	name: "vault",
	output: { dir: "src/domain" },
	provider: "inMemory",
	delivery: {},
	idempotency: {},
	entities: {
		Owner: { fields: { name: "text" } },
		Device: {
			fields: { name: "text", token: "text", holder: "Owner" },
			sensitive: ["token", "holder"],
			change: ["name"],
		},
		Account: {
			fields: { pin: "text" },
			sensitive: ["pin"],
			plugins: ["authenticatable"],
		},
		Vault: {
			fields: { card: { fields: { secret: "password" } } },
			change: ["card"],
		},
	},
	repositories: {
		Owners: { entity: "Owner", actions: ["findById"] },
		Devices: {
			entity: "Device",
			relations: ["Owners"],
			actions: ["create", "findById", "update"],
		},
		Accounts: {
			entity: "Account",
			actions: ["create", "findById", "findByEmail", "update"],
		},
		Vaults: { entity: "Vault", actions: ["create", "findById", "update"] },
	},
	useCases: {},
	commands: {},
};

/** The issues of the spec with the standard use case `useCase`, run by a job when `job`. */
const issuesOf = (useCase: object, job = false): string[] => {
	const copy = structuredClone(spec);
	copy.useCases.Work = useCase;
	copy.commands.Desk = { useCases: { work: "Work" } };
	if (job) copy.jobs = { work: { run: "Work" } };
	return validateSpec(copy as Spec).map(
		({ code, path, message }) =>
			`${code}@${path.join(".")} ${/"([^"]+)"(?:, and the input| is sensitive)/.exec(message)?.[1] ?? ""}`,
	);
};
const limits = (key: string) => [
	{ max: 3, per: `input.${key}`, window: { hours: 1 } },
];

describe("SEC-96: the validator knows what is sensitive in a standard input", () => {
	const token = { secret: { env: "JWT_SECRET" }, refresh: { expiresIn: 3600 } };
	const create = { generic: "create", repository: "Devices" };
	const cases: [name: string, useCase: object, keys: string[]][] = [
		["create", create, ["token", "holderId"]],
		[
			"register",
			{ generic: "register", repository: "Accounts" },
			["pin", "password"],
		],
		["login", { generic: "login", repository: "Accounts" }, ["password"]],
		[
			"changePassword",
			{ generic: "changePassword", repository: "Accounts" },
			["currentPassword", "password"],
		],
		[
			"refresh",
			{ generic: "refresh", repository: "Accounts", options: { token } },
			["refreshToken"],
		],
	];

	test.each(cases)("SEC-96: %s, in limits and in a job", (_name, use, keys) => {
		expect(issuesOf(use)).toEqual([]);
		expect(issuesOf(use, true)).toEqual([
			`sensitive_job_input@jobs.work.run ${keys[0]}`,
		]);
		for (const key of keys) {
			expect(issuesOf({ ...use, limits: limits(key) })).toEqual([
				`invalid_limits@useCases.Work.limits.0.per input.${key}`,
			]);
		}
	});

	test("SEC-96: a nested value, and an idempotent create", () => {
		for (const generic of ["create", "update"]) {
			expect(issuesOf({ generic, repository: "Vaults" }, true)).toEqual([
				"sensitive_job_input@jobs.work.run card.secret",
			]);
		}
		expect(issuesOf({ ...create, idempotent: true })).toEqual([
			"invalid_idempotent@useCases.Work.idempotent token",
		]);
	});

	test("SEC-96: a key the input does not take changes nothing", () => {
		const kept = {
			...create,
			options: {
				values: { token: "x" },
				owner: { key: "holder", context: "userId" },
			},
		};
		expect(issuesOf(kept, true)).toEqual([]);
		expect(issuesOf({ ...kept, idempotent: true })).toEqual([]);
		expect(
			issuesOf({ generic: "update", repository: "Devices" }, true),
		).toEqual([]);
		expect(issuesOf({ ...create, limits: limits("name") })).toEqual([]);
	});
});
