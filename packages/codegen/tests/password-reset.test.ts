import { afterAll, describe, expect, test } from "bun:test";
import { join } from "node:path";
import { Value } from "typebox/value";
import {
	extractSpec,
	generate,
	normalizeSpec,
	type Spec,
	specSchema,
	validateSpec,
} from "../src";
import { makeProject, removeProject, run } from "./project";

// #666: `passwordResetStart`, `passwordResetSend` and `passwordResetFinish` in afora.json.

process.env.AFORA_CODEGEN_RESET_SECRET =
	"a-secret-of-at-least-thirty-two-characters";

const projects: string[] = [];
afterAll(async () => {
	await Promise.all(projects.map(removeProject));
});

const token = {
	secret: { env: "AFORA_CODEGEN_RESET_SECRET" },
	refresh: { expiresIn: 3600 },
	versionFrom: "sessionVersion",
};

const spec: Spec = {
	version: 1,
	name: "accounts",
	output: { dir: "src/domain" },
	provider: "inMemory",
	entities: {
		User: {
			fields: { sessionVersion: "integer" },
			plugins: ["authenticatable"],
			sensitive: ["sessionVersion"],
			change: ["sessionVersion"],
		},
		ResetLink: { fields: {}, plugins: ["accountLink"], versioned: true },
	},
	repositories: {
		Users: {
			entity: "User",
			actions: ["findById", "findByEmail", "create", "patch"],
		},
		ResetLinks: {
			entity: "ResetLink",
			actions: ["findBySlot", "findByDigest", "create", "update"],
		},
	},
	services: { mail: { import: "./mail.ts#mail" } },
	delivery: {},
	jobs: { sendReset: { run: "SendReset" } },
	useCases: {
		Register: {
			generic: "register",
			repository: "Users",
			options: { values: { sessionVersion: 0 } },
			access: { public: true },
		},
		Login: {
			generic: "login",
			repository: "Users",
			options: { token },
			access: { public: true },
		},
		Refresh: {
			generic: "refresh",
			repository: "Users",
			options: { token },
			access: { public: true },
		},
		StartReset: {
			generic: "passwordResetStart",
			repository: "Users",
			options: {
				job: "sendReset",
				expiresIn: { minutes: 10 },
				attempts: {
					max: 5,
					window: { minutes: 15 },
					by: ["email", "context.address"],
				},
			},
			route: { method: "post", path: "/reset" },
			access: { public: true },
		},
		SendReset: {
			generic: "passwordResetSend",
			repository: "Users",
			options: {
				links: "ResetLinks",
				mail: "mail",
				url: "https://app.example/reset",
				noticeText: "Your password changed.",
			},
		},
		FinishReset: {
			generic: "passwordResetFinish",
			repository: "Users",
			options: {
				links: "ResetLinks",
				token: { versionFrom: "sessionVersion" },
				job: "sendReset",
			},
			access: { public: true },
		},
	},
	commands: {
		Entrance: {
			useCases: {
				register: "Register",
				login: "Login",
				refresh: "Refresh",
				start: "StartReset",
				finish: "FinishReset",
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

describe("a password reset in afora.json (#666)", () => {
	test("is valid, and fits the schema (#666)", () => {
		expect(issuesOf(spec)).toEqual([]);
		expect(Value.Check(specSchema, spec)).toBe(true);
	});

	test("derives the actions its repositories need, of a versioned entity too (#666)", () => {
		for (const versioned of [false, true]) {
			const derived = draft((c) => {
				if (versioned) c.entities.User.versioned = true;
				for (const repository of Object.values<Draft>(c.repositories)) {
					delete repository.actions;
				}
			});
			expect(issuesOf(derived)).toEqual([]);
			const code = JSON.stringify(generate(derived));
			expect(code.includes(String.raw`\"patch\"`)).toBe(!versioned);
		}
	});

	test.each<[string, string, (c: Draft) => void]>([
		[
			"a job that is not there",
			"StartReset.options.job",
			(c) => {
				c.useCases.StartReset.options.job = "nope";
			},
		],
		[
			"a job that runs something else",
			"FinishReset.options.job",
			(c) => {
				c.jobs.sendReset.run = "Login";
			},
		],
		[
			"no limit",
			"StartReset.options.attempts",
			(c) => {
				delete c.useCases.StartReset.options.attempts;
			},
		],
		[
			"a limit by caller only",
			"StartReset.options.attempts",
			(c) => {
				c.useCases.StartReset.options.attempts.by = "context.address";
			},
		],
		[
			"a life of a day",
			"StartReset.options.expiresIn",
			(c) => {
				c.useCases.StartReset.options.expiresIn = { days: 1 };
			},
		],
		[
			"a life that is a number",
			"StartReset.options.expiresIn",
			(c) => {
				c.useCases.StartReset.options.expiresIn = 900;
			},
		],
		[
			"links without the plugin",
			"SendReset.options.links",
			(c) => {
				c.entities.ResetLink.plugins = ["emailLink"];
				delete c.repositories.ResetLinks.actions;
			},
		],
		[
			"links without an action",
			"FinishReset.options.links",
			(c) => {
				c.repositories.ResetLinks.actions = ["findBySlot", "create", "update"];
			},
		],
		[
			"links that are not versioned",
			"SendReset.options.links",
			(c) => {
				delete c.entities.ResetLink.versioned;
			},
		],
		[
			"a page from a request",
			"SendReset.options.url",
			(c) => {
				c.useCases.SendReset.options.url = "/reset";
			},
		],
		[
			"a notice with a link",
			"SendReset.options.noticeText",
			(c) => {
				c.useCases.SendReset.options.noticeText = "Open {link}";
			},
		],
		[
			"no token version",
			"FinishReset.options.token",
			(c) => {
				delete c.useCases.FinishReset.options.token;
			},
		],
		[
			"a token version an input could set",
			"FinishReset.options.token",
			(c) => {
				delete c.entities.User.sensitive;
			},
		],
		[
			"a token version that is not there",
			"FinishReset.options.token",
			(c) => {
				c.useCases.FinishReset.options.token.versionFrom = "nope";
			},
		],
		[
			"a login whose refresh tokens would outlive it",
			"FinishReset.options.token",
			(c) => {
				delete c.useCases.Login.options.token.versionFrom;
			},
		],
		[
			"a repository that cannot check what it writes",
			"FinishReset.options",
			(c) => {
				c.repositories.Users.actions = [
					"findById",
					"findByEmail",
					"create",
					"update",
				];
			},
		],
		[
			"a get",
			"FinishReset.options",
			(c) => {
				c.useCases.FinishReset.route = { method: "get", path: "/reset" };
			},
		],
		[
			"a route on the job",
			"SendReset.options",
			(c) => {
				c.useCases.SendReset.route = { method: "post", path: "/send" };
			},
		],
	])("refuses %s (#666)", (_name, at, change) => {
		expect(issuesOf(draft(change))).toContain(
			`invalid_generic_option@useCases.${at}`,
		);
	});

	test("generates, runs, and extracts back unchanged (#666)", async () => {
		const dir = await makeProject(generate(spec), {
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
		const email = "ana@x.dev";
		await Entrance.run("register", { email, password: "S3nha!antiga" });
		const before = await Entrance.run("login", {
			email,
			password: "S3nha!antiga",
		});
		await Entrance.run(
			"start",
			{ email },
			{ context: { address: "10.0.0.1" } },
		);
		await App.deliveries.drain();
		const secret = outbox.at(-1).text.match(/#token=([\w-]+)/)[1];
		expect(
			await Entrance.run("finish", { token: secret, password: "S3nha!nova" }),
		).toEqual({ done: true });
		await App.deliveries.drain();
		expect(outbox.at(-1)).toMatchObject({
			to: email,
			text: "Your password changed.",
		});
		expect(
			await Entrance.run("refresh", {
				refreshToken: before.refreshToken,
			}).catch((error: Error) => error.name),
		).toBe("UseCaseInvalidCredentials");
		expect(JSON.stringify(App.describe())).not.toContain(secret);

		const tsc = await run(dir, "bunx", "tsc", "--noEmit", "-p", dir);
		expect(tsc.output).toBe("");
		expect(
			normalizeSpec(
				extractSpec(App, { imports: { "services.mail": "./mail.ts#mail" } }),
			),
		).toEqual(normalizeSpec(spec));
	}, 120_000);
});
