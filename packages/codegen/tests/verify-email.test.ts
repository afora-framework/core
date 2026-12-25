import { afterAll, describe, expect, test } from "bun:test";
import { join } from "node:path";
import { Value } from "typebox/value";
import {
	diagramOf,
	extractSpec,
	generate,
	normalizeSpec,
	type Spec,
	specSchema,
	specWarnings,
	useCaseIdsOf,
	validateSpec,
} from "../src";
import { makeProject, removeProject, run } from "./project";

// #667: a verified email in afora.json: `emailVerifyStart`, `emailVerifySend`,
// `emailVerifyFinish`, `changeEmail`, `access.verified` and `auth.verified`.

process.env.AFORA_CODEGEN_VERIFY_SECRET =
	"a-secret-of-at-least-thirty-two-characters";

const projects: string[] = [];
afterAll(async () => {
	await Promise.all(projects.map(removeProject));
});

const stages = [
	{ name: "hono", module: "@afora/hono", export: "hono", kind: "sink" },
] as const;

/** A sink in the project: what a published one does, without its build. */
const STAGE = `import {
	compileRoutes,
	type HttpOptions,
	sinkOf,
} from "@afora/core/adapters";

export const hono = sinkOf({
	name: "hono",
	build: (operations, options: HttpOptions, context) => {
		const { routes } = compileRoutes(operations, options, context, {
			source: "hono",
		});
		return {
			post: async (name: string, credential: string, body: object) => {
				const route = routes.find(({ path }) => path.endsWith(name));
				if (!route) throw new Error("no route");
				const sent = await route.handle({
					native: undefined,
					param: () => undefined,
					query: () => ({}),
					header: (header) =>
						({
							authorization: "Bearer " + credential,
							"content-type": "application/json",
						})[header.toLowerCase()],
					text: async () => JSON.stringify(body),
					variable: () => undefined,
				});
				return { status: sent.status, body: JSON.parse(String(sent.body)) };
			},
		};
	},
});
`;

const secret = { env: "AFORA_CODEGEN_VERIFY_SECRET" };
const attempts = {
	max: 5,
	window: { minutes: 15 },
	by: ["email", "context.address"],
};
const links = { links: "Links" };

const spec: Spec = {
	version: 1,
	name: "accounts",
	output: { dir: "src/domain" },
	provider: "inMemory",
	entities: {
		User: {
			fields: {},
			plugins: ["authenticatable", "verifiable"],
			versioned: true,
		},
		Link: { fields: {}, plugins: ["accountLink"], versioned: true },
	},
	repositories: {
		Users: {
			entity: "User",
			actions: ["findById", "findByEmail", "create", "patch", "update"],
		},
		Links: {
			entity: "Link",
			actions: ["findBySlot", "findByDigest", "create", "update"],
		},
	},
	services: { mail: { import: "./mail.ts#mail" } },
	delivery: {},
	jobs: {
		sendVerification: { run: "SendVerification" },
		sendCode: { run: "SendCode" },
	},
	useCases: {
		Register: {
			generic: "register",
			repository: "Users",
			options: {
				omit: ["emailVerifiedAt"],
				verify: { job: "sendVerification", expiresIn: { hours: 12 } },
			},
			access: { public: true },
		},
		Login: {
			generic: "login",
			repository: "Users",
			options: { token: { secret }, verified: true },
			access: { public: true },
		},
		StartVerification: {
			generic: "emailVerifyStart",
			repository: "Users",
			options: { job: "sendCode", attempts },
			route: { method: "post", path: "/verify/start" },
			access: { public: true },
		},
		SendVerification: {
			generic: "emailVerifySend",
			repository: "Users",
			options: {
				...links,
				mail: "mail",
				url: "https://app.example/verify",
				noticeText: "A change was asked for.",
			},
		},
		SendCode: {
			generic: "emailVerifySend",
			repository: "Users",
			options: { ...links, mail: "mail", code: true, text: "Code: {code}." },
		},
		FinishVerification: {
			generic: "emailVerifyFinish",
			repository: "Users",
			options: links,
			access: { public: true },
		},
		FinishCode: {
			generic: "emailVerifyFinish",
			repository: "Users",
			options: {
				...links,
				code: true,
				attempts: { max: 5, window: { minutes: 15 }, by: "email" },
			},
			access: { public: true },
		},
		ChangeEmail: {
			generic: "changeEmail",
			repository: "Users",
			options: {
				job: "sendVerification",
				attempts,
				owner: { key: "id", context: "userId" },
			},
			access: { context: { userId: "subject" } },
		},
		ChangeByCode: {
			generic: "changeEmail",
			repository: "Users",
			options: {
				job: "sendCode",
				attempts,
				owner: { key: "id", context: "userId" },
			},
			access: { context: { userId: "subject" } },
		},
		ChangePassword: {
			generic: "changePassword",
			repository: "Users",
			options: {
				owner: { key: "id", context: "userId" },
				attempts: { max: 5, window: { minutes: 15 } },
			},
			access: { context: { userId: "subject" } },
		},
		Pay: {
			input: { fields: { amount: "integer" } },
			response: { fields: { paid: "integer" } },
			access: { verified: true },
			implementation: { steps: [{ return: { paid: "$input.amount" } }] },
		},
	},
	commands: {
		Entrance: {
			useCases: {
				register: "Register",
				login: "Login",
				start: "StartVerification",
				finish: "FinishVerification",
				finishCode: "FinishCode",
				change: "ChangeEmail",
				changeByCode: "ChangeByCode",
				changePassword: "ChangePassword",
				pay: "Pay",
			},
		},
	},
	outputs: {
		Api: {
			commands: ["Entrance"],
			pipe: [
				{
					sink: "hono",
					options: {
						auth: { jwt: { secret }, verified: { repository: "Users" } },
					},
				},
			],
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
	validateSpec(value, {}, { stages }).map(
		(i) => `${i.code}@${i.path.join(".")}`,
	);
const OPTION = "invalid_generic_option@useCases.";
const VERIFIED =
	"invalid_stage_options@outputs.Api.pipe.0.options.auth.verified";

describe("a verified email in afora.json (#667)", () => {
	test("is valid, fits the schema, and warns of nothing (#667)", () => {
		expect(issuesOf(spec)).toEqual([]);
		expect(Value.Check(specSchema, spec)).toBe(true);
		expect(
			specWarnings(spec, {}, { stages }).filter(({ code }) =>
				code.includes("verified"),
			),
		).toEqual([]);
		expect(diagramOf(spec, { view: "operations" })).toContain("verified email");
	});

	test("derives the actions its repositories need (#667)", () => {
		const derived = draft((c) => {
			for (const repository of Object.values<Draft>(c.repositories)) {
				delete repository.actions;
			}
		});
		expect(issuesOf(derived)).toEqual([]);
		const code = JSON.stringify(generate(derived, {}, { stages }));
		expect(code).toContain(String.raw`\"update\"`);
		expect(code).toContain(String.raw`\"findById\"`);
	});

	test("a code is used with the id of the account a change moves (#667)", () => {
		expect(Object.keys(useCaseIdsOf(spec, "FinishCode").input)).toEqual(["id"]);
		expect(useCaseIdsOf(spec, "FinishVerification").input).toEqual({});
	});

	const on = (useCase: string, key: string, value: unknown) => (c: Draft) => {
		if (value === undefined) delete c.useCases[useCase].options[key];
		else c.useCases[useCase].options[key] = value;
	};
	const window = { minutes: 15 };
	test.each<[string, string, (c: Draft) => void]>([
		[
			"an input that says the email is proven",
			`${OPTION}Register.options.omit`,
			on("Register", "omit", undefined),
		],
		[
			"a verify with no job",
			`${OPTION}Register.options.verify`,
			on("Register", "verify", {}),
		],
		[
			"a verify whose job runs something else",
			`${OPTION}Register.options.verify`,
			(c) => {
				c.jobs.sendVerification.run = "Login";
			},
		],
		[
			"a verify of a month",
			`${OPTION}Register.options.verify`,
			on("Register", "verify", {
				job: "sendVerification",
				expiresIn: { days: 30 },
			}),
		],
		[
			"verified: false in a login",
			`${OPTION}Login.options.verified`,
			on("Login", "verified", false),
		],
		[
			"a login that asks an entity without the plugin",
			`${OPTION}Login.options.verified`,
			(c) => {
				c.entities.User.plugins = ["authenticatable"];
			},
		],
		[
			"an entity without the plugin",
			"generic_requires_plugin@useCases.ChangeEmail.repository",
			(c) => {
				c.entities.User.plugins = ["authenticatable"];
			},
		],
		[
			"an email any update changes",
			`${OPTION}ChangeEmail.options`,
			(c) => {
				c.entities.User.change = ["email"];
			},
		],
		[
			"a start with no limit",
			`${OPTION}StartVerification.options.attempts`,
			on("StartVerification", "attempts", undefined),
		],
		[
			"a change with no limit by email",
			`${OPTION}ChangeEmail.options.attempts`,
			on("ChangeEmail", "attempts", { max: 5, window, by: "context.address" }),
		],
		[
			"a change counted by its owner",
			`${OPTION}ChangeEmail.options.attempts`,
			on("ChangeEmail", "attempts", {
				max: 5,
				window,
				by: ["email", "context.userId"],
			}),
		],
		[
			"a change that lives a week",
			`${OPTION}ChangeEmail.options.expiresIn`,
			on("ChangeEmail", "expiresIn", { days: 7 }),
		],
		[
			"codes with no limit",
			`${OPTION}FinishCode.options.attempts`,
			on("FinishCode", "attempts", undefined),
		],
		[
			"codes with too many tries",
			`${OPTION}FinishCode.options.attempts`,
			on("FinishCode", "attempts", { max: 11, window, by: "email" }),
		],
		[
			"codes with too short a window",
			`${OPTION}FinishCode.options.attempts`,
			on("FinishCode", "attempts", {
				max: 5,
				window: { minutes: 1 },
				by: "email",
			}),
		],
		[
			"a limit on a link",
			`${OPTION}FinishVerification.options.attempts`,
			on("FinishVerification", "attempts", attempts),
		],
		[
			"a page for a code",
			`${OPTION}SendCode.options.url`,
			on("SendCode", "url", "https://app.example/verify"),
		],
		[
			"a text without the code",
			`${OPTION}SendCode.options.text`,
			on("SendCode", "text", "Open {link}"),
		],
		[
			"no page for a link",
			`${OPTION}SendVerification.options.url`,
			on("SendVerification", "url", undefined),
		],
		[
			"a notice that opens something",
			`${OPTION}SendVerification.options.noticeText`,
			on("SendVerification", "noticeText", "{link}"),
		],
		[
			"a repository that cannot check what it writes",
			`${OPTION}FinishCode.options`,
			(c) => {
				c.repositories.Users.actions = ["findById", "findByEmail", "create"];
			},
		],
		[
			"an entity that is not versioned",
			`${OPTION}FinishCode.options`,
			(c) => {
				delete c.entities.User.versioned;
			},
		],
		[
			"a change with too many tries",
			`${OPTION}ChangeByCode.options.attempts`,
			on("ChangeByCode", "attempts", { max: 11, window, by: "email" }),
		],
		[
			"a change of password counted by something else",
			`${OPTION}ChangePassword.options.attempts`,
			on("ChangePassword", "attempts", { max: 5, window, by: "email" }),
		],
		[
			"a change of password with no window",
			`${OPTION}ChangePassword.options.attempts`,
			on("ChangePassword", "attempts", { max: 5 }),
		],
		[
			"access.verified that is not true",
			"invalid_access@useCases.Pay.access.verified",
			(c) => {
				c.useCases.Pay.access.verified = false;
			},
		],
		[
			"auth.verified that is no object",
			VERIFIED,
			(c) => {
				c.outputs.Api.pipe[0].options.auth.verified = true;
			},
		],
		[
			"auth.verified of an entity without the plugin",
			`${VERIFIED}.repository`,
			(c) => {
				c.outputs.Api.pipe[0].options.auth.verified.repository = "Links";
			},
		],
	])("refuses %s (#667)", (_name, at, change) => {
		expect(issuesOf(draft(change))).toContain(at);
	});

	test("warns of an output that asks for a verified email and does not say who has one (#667)", () => {
		const silent = draft((c) => {
			delete c.outputs.Api.pipe[0].options.auth.verified;
		});
		expect(issuesOf(silent)).toEqual([]);
		expect(
			specWarnings(silent, {}, { stages }).map(
				({ code, path }) => `${code}@${path.join(".")}`,
			),
		).toContain("verified_without_accounts@outputs.Api.pipe.0");
		const unread = draft((c) => {
			c.outputs.Api.pipe[0].options.auth.verified.repository = "Nobody";
		});
		expect(
			specWarnings(unread, {}, { stages }).map(({ code }) => code),
		).toContain("auth_check_without_find_by_id");
	});

	test("generates, runs, and extracts back unchanged (#667)", async () => {
		const local = [
			{ name: "hono", module: "../stage", export: "hono", kind: "sink" },
		] as const;
		const dir = await makeProject(generate(spec, {}, { stages: local }), {
			"src/stage.ts": STAGE,
			"src/domain/mail.ts": `export const outbox: { to: string; text: string }[] = [];
export const mail = () => ({
	send: async (message: { readonly to: string; readonly text: string }) => {
		outbox.push(message);
		return { id: "1" };
	},
});
`,
		});
		projects.push(dir);
		const { App } = await import(join(dir, "src/domain/index.ts"));
		const { outbox } = await import(join(dir, "src/domain/mail.ts"));
		const { Entrance } = App.commands;
		const api = App.outputs.Api.build();
		const pay = (token: string) => api.post("/pay", token, { amount: 3 });
		const nameOf = (error: Error) => error.name;
		const email = "ana@x.dev";
		const password = "S3nha!antiga";
		const { item } = await Entrance.run("register", { email, password });
		await App.deliveries.drain();
		const link = outbox.at(-1).text.match(/#token=([\w-]+)/)[1];
		expect(await Entrance.run("login", { email, password }).catch(nameOf)).toBe(
			"EmailNotVerified",
		);
		expect(await Entrance.run("finish", { token: link })).toEqual({
			done: true,
		});
		const { token } = await Entrance.run("login", { email, password });
		expect(await pay(token)).toEqual({ status: 200, body: { paid: 3 } });

		await Entrance.run(
			"change",
			{ id: item.id, email: "eva@x.dev", currentPassword: password },
			{ context: { address: "10.0.0.1", userId: item.id } },
		);
		await App.deliveries.drain();
		expect(
			outbox.find((message: { to: string; text: string }) =>
				message.text.startsWith("A change"),
			),
		).toMatchObject({ to: email });
		const change = outbox
			.find(({ to }: { to: string }) => to === "eva@x.dev")
			.text.match(/#token=([\w-]+)/)[1];
		await Entrance.run("finish", { token: change });
		expect(await Entrance.run("login", { email, password }).catch(nameOf)).toBe(
			"UseCaseInvalidCredentials",
		);

		await Entrance.run("register", { email, password });
		await Entrance.run(
			"start",
			{ email },
			{ context: { address: "10.0.0.1" } },
		);
		await App.deliveries.drain();
		const code = outbox.at(-1).text.match(/Code: (\d{6})\./)[1];
		expect(await Entrance.run("finishCode", { email, code })).toEqual({
			done: true,
		});
		// A code moves the account it is given with.
		await Entrance.run(
			"changeByCode",
			{ id: item.id, email: "bia@x.dev", currentPassword: password },
			{ context: { address: "10.0.0.2", userId: item.id } },
		);
		await App.deliveries.drain();
		const moves = outbox
			.findLast(({ to }: { to: string }) => to === "bia@x.dev")
			.text.match(/Code: (\d{6})\./)[1];
		expect(
			await Entrance.run("finishCode", {
				email: "bia@x.dev",
				code: moves,
				id: item.id,
			}),
		).toEqual({ done: true });
		expect(JSON.stringify(App.describe())).toContain('"verified":true');

		const tsc = await run(dir, "bunx", "tsc", "--noEmit", "-p", dir);
		expect(tsc.output).toBe("");
		expect(
			normalizeSpec(
				extractSpec(App, { imports: { "services.mail": "./mail.ts#mail" } }),
			),
		).toEqual(normalizeSpec(spec));
	}, 120_000);
});
