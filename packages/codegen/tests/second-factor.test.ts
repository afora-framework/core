import { afterAll, describe, expect, test } from "bun:test";
import { join } from "node:path";
import { outputOf } from "@afora/core";
import { operationToolsOf } from "@afora/core/experimental";
import { Value } from "typebox/value";
import { stepOf, totpOf } from "../../../src/core/auth/totp";
import {
	compactSpec,
	deriveSpec,
	extractSpec,
	generate,
	normalizeSpec,
	type Spec,
	specSchema,
	validateSpec,
} from "../src";
import { makeProject, removeProject, run } from "./project";

// #668: a second factor for sign-in, declared in afora.json.

const SECRET = "AFORA_CODEGEN_SECOND_FACTOR_SECRET";
process.env[SECRET] = "a-secret-of-at-least-thirty-two-characters";

const projects: string[] = [];
afterAll(async () => {
	await Promise.all(projects.map(removeProject));
});

const token = {
	secret: { env: SECRET },
	versionFrom: "sessionVersion",
	refresh: { expiresIn: 3600 },
};
const access = { context: { userId: "subject" } };
const mine = {
	factors: "Factors",
	attempts: { max: 5, window: { minutes: 15 } },
	owner: { key: "id", context: "userId" },
};

const spec: Spec = {
	version: 1,
	name: "factors",
	output: { dir: "src/domain" },
	provider: "inMemory",
	entities: {
		Member: {
			fields: { sessionVersion: "integer" },
			change: ["sessionVersion"],
			sensitive: ["sessionVersion"],
			plugins: ["authenticatable"],
		},
		Factor: { fields: {}, versioned: true, plugins: ["secondFactor"] },
	},
	repositories: {
		Members: {
			entity: "Member",
			actions: ["findById", "findByEmail", "create", "update"],
		},
		Factors: {
			entity: "Factor",
			actions: ["findBySubject", "findByChallenge", "create", "update"],
		},
	},
	useCases: {
		Register: {
			generic: "register",
			repository: "Members",
			options: { values: { sessionVersion: 0 } },
		},
		Login: {
			generic: "login",
			repository: "Members",
			options: { token, factors: "Factors" },
			route: { method: "post", path: "/login" },
		},
		LoginVerify: {
			generic: "loginVerify",
			repository: "Members",
			options: { token, factors: "Factors", attempts: mine.attempts },
			route: { method: "post", path: "/login/verify" },
		},
		StartFactor: {
			generic: "totpStart",
			repository: "Members",
			options: { ...mine, issuer: "Shop" },
			access,
			route: { method: "post", path: "/factor" },
		},
		ConfirmFactor: {
			generic: "totpConfirm",
			repository: "Members",
			options: mine,
			access,
			route: { method: "post", path: "/factor/confirm" },
		},
		StopFactor: {
			generic: "totpStop",
			repository: "Members",
			options: mine,
			access,
			route: { method: "post", path: "/factor/stop" },
		},
		NewCodes: {
			generic: "totpRecovery",
			repository: "Members",
			options: mine,
			access,
			route: { method: "post", path: "/factor/codes" },
		},
	},
	commands: {
		Auth: {
			useCases: {
				register: "Register",
				login: "Login",
				verify: "LoginVerify",
				start: "StartFactor",
				confirm: "ConfirmFactor",
				stop: "StopFactor",
				codes: "NewCodes",
			},
		},
	},
};

// biome-ignore lint/suspicious/noExplicitAny: a JSON draft the tests mutate freely
type Draft = any;
const draft = (change: (spec: Draft) => void): Draft => {
	const copy = JSON.parse(JSON.stringify(spec));
	change(copy);
	return copy;
};
const issuesOf = (value: unknown) =>
	validateSpec(value).map((i) => `${i.code}@${i.path.join(".")}`);

describe("a second factor in afora.json (#668)", () => {
	test("is declared by the schema and accepted (#668)", () => {
		expect(validateSpec(spec)).toEqual([]);
		expect(Value.Check(specSchema, spec)).toBe(true);
	});

	test("SEC-112: two entities of accounts need an entity of factors each, whatever their repositories", () => {
		const second = (factors: string) =>
			draft((c) => {
				c.entities.Admin = c.entities.Member;
				c.repositories.Admins = { ...c.repositories.Members, entity: "Admin" };
				c.entities.AdminFactor = c.entities.Factor;
				c.repositories.AdminFactors = {
					...c.repositories.Factors,
					entity: factors,
				};
				c.useCases.AdminLogin = {
					generic: "login",
					repository: "Admins",
					options: { token, factors: "AdminFactors" },
				};
				c.commands.Auth.useCases.adminLogin = "AdminLogin";
			});
		expect(
			validateSpec(second("Factor")).map(({ message }) => message),
		).toContain(
			'"Factor" keeps the second factors of "Login", which is of another entity of accounts, whose ids may be the same: give them an entity each.',
		);
		expect(validateSpec(second("AdminFactor"))).toEqual([]);
	});

	const at = (useCase: string, key: string) =>
		`invalid_generic_option@useCases.${useCase}.options.${key}`;
	test.each<[string, string, (c: Draft) => void]>([
		[
			"a login that does not ask for it",
			at("Login", "factors"),
			(c) => delete c.useCases.Login.options.factors,
		],
		[
			"a second step with another token version",
			at("LoginVerify", "token"),
			(c) => delete c.useCases.LoginVerify.options.token.versionFrom,
		],
		[
			"factors of an entity with no plugin",
			at("Login", "factors"),
			(c) => (c.useCases.Login.options.factors = "Members"),
		],
		[
			"factors that are not versioned",
			at("Login", "factors"),
			(c) => delete c.entities.Factor.versioned,
		],
		[
			"factors that expire",
			at("Login", "factors"),
			(c) => (c.entities.Factor.expires = { after: { days: 1 } }),
		],
		[
			"factors with a field nothing gives",
			at("StartFactor", "factors"),
			(c) => (c.entities.Factor.fields.note = "string"),
		],
		[
			"factors with no action to find a challenge",
			at("LoginVerify", "factors"),
			(c) =>
				(c.repositories.Factors.actions = [
					"findBySubject",
					"create",
					"update",
				]),
		],
		[
			"a second step with no attempts",
			at("LoginVerify", "attempts"),
			(c) => delete c.useCases.LoginVerify.options.attempts,
		],
		[
			"more attempts than a code stands",
			at("StopFactor", "attempts"),
			(c) => (c.useCases.StopFactor.options.attempts.max = 11),
		],
		[
			"attempts counted by what the input says",
			at("NewCodes", "attempts"),
			(c) => (c.useCases.NewCodes.options.attempts.by = "email"),
		],
		[
			"the second factor of whoever the input names",
			at("ConfirmFactor", "owner"),
			(c) => delete c.useCases.ConfirmFactor.options.owner,
		],
		[
			"no issuer",
			at("StartFactor", "issuer"),
			(c) => delete c.useCases.StartFactor.options.issuer,
		],
	])("refuses %s (#668)", (_name, expected, change) => {
		expect(issuesOf(draft(change))).toContain(expected);
	});

	test("no key of it is opened to change (#668)", () => {
		const opened = draft((c) => (c.entities.Factor.change = ["secret"]));
		expect(issuesOf(opened).some((at) => at.includes("Factor.change"))).toBe(
			true,
		);
	});

	test("derives the actions of its repository (#668)", () => {
		const bare = draft((c) => delete c.repositories.Factors.actions);
		const { actions } = (deriveSpec(bare).spec as Draft).repositories.Factors;
		expect([...actions].sort()).toEqual(
			[...(spec as Draft).repositories.Factors.actions].sort(),
		);
	});

	test("generates, runs, and extracts the same spec (#668)", async () => {
		const dir = await makeProject(generate(spec));
		projects.push(dir);
		const domain = await import(join(dir, "src/domain/index.ts"));
		const { Auth } = domain.App.commands;
		const ana = { email: "ana@x.dev", password: "S3nha!forte" };
		const { item } = await Auth.run("register", ana);
		const own = { context: { userId: item.id } };
		const { secret } = await Auth.run(
			"start",
			{ id: item.id, currentPassword: ana.password },
			own,
		);
		const { recoveryCodes } = await Auth.run(
			"confirm",
			{ id: item.id, code: await totpOf(secret, stepOf(Date.now())) },
			own,
		);
		const { token, challenge } = await Auth.run("login", ana);
		expect(token).toBeUndefined();
		const entered = await Auth.run("verify", {
			challenge,
			code: recoveryCodes[0],
		});
		expect(entered.token).toBeString();

		const tsc = await run(dir, "bunx", "tsc", "--noEmit", "-p", dir);
		expect(tsc.output).toBe("");
		expect(normalizeSpec(extractSpec(domain.App))).toEqual(normalizeSpec(spec));
	}, 120_000);
});

// `access.secondFactor`.

const strong = { scopes: ["notes:write"], secondFactor: true } as const;

const vault: Spec = {
	version: 1,
	name: "vault",
	output: { dir: "src/domain" },
	entities: { Note: { fields: { title: "text" } } },
	repositories: {
		Notes: {
			entity: "Note",
			actions: ["create", "findById", "update", "delete"],
		},
	},
	useCases: {
		Close: {
			input: { fields: {} },
			response: { fields: { closed: "boolean" } },
			access: strong,
			implementation: { steps: [{ return: { closed: true } }] },
		},
	},
	commands: {
		Things: {
			useCases: { close: "Close" },
			resources: {
				Notes: {
					path: "/notes",
					actions: ["create", "delete"],
					access: { secondFactor: true },
				},
			},
		},
	},
};

const closing = (given: object) => ({
	...vault,
	useCases: { Close: { ...vault.useCases?.Close, access: given } },
});

describe("afora.json access.secondFactor", () => {
	test("secondFactor is validated, generated and extracted back (#668)", async () => {
		expect(validateSpec(vault)).toEqual([]);
		expect(Value.Check(specSchema, vault)).toBe(true);
		for (const secondFactor of [false, "true", 1]) {
			const wrong = closing({ secondFactor });
			expect(issuesOf(wrong)).toContain(
				"invalid_access@useCases.Close.access.secondFactor",
			);
			expect(Value.Check(specSchema, wrong)).toBe(false);
		}
		expect(issuesOf(closing({ public: true, secondFactor: true }))).toContain(
			"invalid_access@useCases.Close.access",
		);

		const files = generate(vault);
		const dir = await makeProject(files, {});
		projects.push(dir);
		const checked = await run(dir, "bun", "check");
		expect(checked.code).toBe(0);
		const { App } = await import(join(dir, "src/domain/index.ts"));
		const canonical = (given: Spec) => compactSpec(normalizeSpec(given));
		const extracted = extractSpec(App);
		expect(extracted.useCases?.Close).toMatchObject({ access: strong });
		expect(canonical(extracted)).toEqual(canonical(vault));
	});

	test("the generated app refuses (#668)", async () => {
		const dir = await makeProject(generate(vault), {});
		projects.push(dir);
		const { App } = await import(join(dir, "src/domain/index.ts"));
		const tools = operationToolsOf(
			outputOf({ name: "Api", commands: [App.commands.Things] }).operations,
		);
		const ana = { subject: "ana", scopes: ["notes:write"] };
		const factored = { ...ana, secondFactor: true };
		for (const [name, input] of [
			["things_close", {}],
			["things_create", { title: "a" }],
		] as const) {
			expect(await tools.call(name, input, { principal: ana })).toMatchObject({
				problem: { title: "SecondFactorRequired" },
			});
			expect(
				await tools.call(name, input, { principal: factored }),
			).toHaveProperty("value");
		}
	});

	test("a message is never from a sign-in with a second factor (#668)", () => {
		const received: Spec = {
			...vault,
			queues: { orders: { backend: { use: "pigeon" } } },
			outputs: {
				Incoming: {
					commands: ["Things"],
					pipe: [
						{
							sink: "messages",
							options: {
								queue: "orders",
								operation: "Things.close",
								principal: { subject: "erp", scopes: ["notes:write"] },
							},
						},
					],
				},
			},
		};
		expect(
			validateSpec(
				received,
				{},
				{
					queues: [
						{ name: "pigeon", module: "@acme/pigeon", export: "pigeonQueue" },
					],
				},
			).map(({ message }) => message),
		).toContainEqual(
			expect.stringContaining("a message is nobody who typed a code"),
		);
	});
});
