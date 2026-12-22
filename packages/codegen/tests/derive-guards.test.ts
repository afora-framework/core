import { describe, expect, test } from "bun:test";
import { keptFromCaller, validateSpec } from "../src";
import { ownerNotesOf } from "../src/owner-notes";

// biome-ignore lint/suspicious/noExplicitAny: specs are edited into invalid ones
type Any = any;

const spec = (derive: Any, register: Any = {}, token: Any = {}): Any => ({
	version: 1,
	name: "app",
	output: { dir: "src/domain" },
	provider: "inMemory",
	entities: {
		User: {
			fields: {
				company: "string",
				team: "string?",
				tenant: "string?",
				seat: "integer",
				generation: "integer",
			},
			plugins: ["authenticatable"],
			sensitive: ["generation"],
			change: ["generation"],
			...(derive === undefined ? {} : { derive }),
		},
	},
	repositories: {
		Users: {
			entity: "User",
			actions: ["findById", "findByEmail", "create", "increment"],
		},
	},
	useCases: {
		Login: {
			generic: "login",
			repository: "Users",
			access: { public: true },
			options: {
				token: {
					secret: { env: "SECRET" },
					claims: { tenant: "tenant" },
					...token,
				},
			},
		},
		Register: {
			generic: "register",
			repository: "Users",
			access: { public: true },
			options: { omit: ["team", "tenant"], ...register },
		},
	},
	commands: {
		Accounts: { useCases: { login: "Login", register: "Register" } },
	},
});
const told = (value: Any) =>
	validateSpec(value).map((issue) => `${issue.code}@${issue.path.join(".")}`);
const OMIT = "invalid_generic_option@useCases.Register.options.omit";

describe("SEC-82: a spec whose derive fills a guarded key from the input", () => {
	test("SEC-82: a key of the token, through any chain, is an issue at omit", () => {
		expect(told(spec(undefined))).toEqual([]);
		expect(told(spec({ team: "company" }))).toEqual([]);
		expect(told(spec({ tenant: "company" }))).toEqual([OMIT]);
		expect(told(spec({ tenant: "team", team: "company" }))).toEqual([OMIT]);
		expect(
			told(
				spec(
					{ tenant: "team", team: "company" },
					{ values: { team: "none" }, omit: ["tenant"] },
				),
			),
		).toEqual([]);
	});

	test("SEC-82: takesTokenKeys lifts it for a claim, never for the token version", () => {
		const admin = { takesTokenKeys: true };
		const scoped = (value: Any) => {
			value.useCases.Register.access = { scopes: ["admin"] };
			return value;
		};
		expect(told(scoped(spec({ tenant: "company" }, admin)))).toEqual([]);
		expect(
			told(
				scoped(
					spec(
						{ generation: "seat" },
						{ ...admin, omit: ["team", "tenant", "generation"] },
						{ refresh: { expiresIn: 60 }, versionFrom: "generation" },
					),
				),
			),
		).toEqual([OMIT]);
	});

	test("SEC-82: the key of the proven email is an issue at omit", () => {
		const value = spec(
			{ verifiedEmail: "contact" },
			{ omit: ["verifiedEmail"] },
		);
		value.entities.User.fields = { contact: "email", verifiedEmail: "email?" };
		value.entities.User.sensitive = ["verifiedEmail"];
		value.entities.User.change = ["verifiedEmail"];
		delete value.useCases.Login.options.token.claims;
		value.repositories.Users.actions = ["findById", "findByEmail", "create"];
		value.entities.Link = {
			fields: {},
			versioned: true,
			plugins: ["emailLink"],
		};
		value.repositories.Links = {
			entity: "Link",
			actions: ["findByEmail", "findByDigest", "create", "update", "findMany"],
		};
		value.useCases.Finish = {
			generic: "emailLinkFinish",
			repository: "Users",
			access: { public: true },
			options: {
				links: "Links",
				verified: "verifiedEmail",
				token: { secret: { env: "SECRET" } },
			},
		};
		value.commands.Accounts.useCases.finish = "Finish";
		expect(told(value)).toEqual([OMIT]);
		delete value.entities.User.derive;
		expect(told(value)).toEqual([]);
	});

	test("SEC-82: an owner derived from the input is noted, and is not kept from the caller", () => {
		const owned = (derive: Any): Any => ({
			version: 1,
			name: "app",
			output: { dir: "src/domain" },
			provider: "inMemory",
			entities: {
				Task: {
					fields: { author: "string", owner: "string?" },
					...(derive ? { derive } : {}),
				},
			},
			repositories: {
				Tasks: { entity: "Task", actions: ["create", "findById"] },
			},
			useCases: {
				GetTask: {
					generic: "get",
					repository: "Tasks",
					access: { context: { userId: "subject" } },
					options: { owner: { key: "owner", context: "userId" } },
				},
				AddTask: {
					generic: "create",
					repository: "Tasks",
					access: {},
					options: { omit: ["owner"] },
				},
			},
			commands: { Work: { useCases: { get: "GetTask", add: "AddTask" } } },
			outputs: { Api: { commands: ["Work"], pipe: [] } },
		});
		expect(ownerNotesOf(owned(undefined), {})).toEqual([]);
		expect(ownerNotesOf(owned({ owner: "author" }), {})).toMatchObject([
			{ code: "owner_not_declared" },
		]);
		expect([...keptFromCaller(owned(undefined))]).toEqual([
			["AddTask", ["owner"]],
		]);
		expect([...keptFromCaller(owned({ owner: "author" }))]).toEqual([]);
	});
});

test("a sensitive key that a plugin adds to a nested entity is not copied into a key that is not sensitive (#416)", () => {
	const nested = (source: string): Any => ({
		version: 1,
		name: "app",
		output: { dir: "src/domain" },
		provider: "inMemory",
		entities: {
			User: { fields: { name: "string" }, plugins: ["authenticatable"] },
			Post: {
				fields: { author: "User", copy: "string" },
				derive: { copy: source },
			},
		},
		repositories: { Users: { entity: "User", actions: ["create"] } },
	});
	expect(told(nested("author.name"))).toEqual([]);
	expect(told(nested("author.password"))).toEqual([
		"invalid_derive@entities.Post.derive.copy",
	]);
});
