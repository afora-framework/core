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

// #560: `emailLinkStart`, `emailLinkSend` and `emailLinkFinish` in afora.json.

process.env.AFORA_CODEGEN_LINK_SECRET =
	"a-secret-of-at-least-thirty-two-characters";

const projects: string[] = [];
afterAll(async () => {
	await Promise.all(projects.map(removeProject));
});

const token = {
	secret: { env: "AFORA_CODEGEN_LINK_SECRET" },
	refresh: { expiresIn: 3600 },
};

const spec: Spec = {
	version: 1,
	name: "readers",
	output: { dir: "src/domain" },
	provider: "inMemory",
	entities: {
		Reader: { fields: { email: "email", plan: "text" }, unique: ["email"] },
		Link: { fields: {}, plugins: ["emailLink"], versioned: true },
		Device: { fields: {}, plugins: ["session"] },
	},
	repositories: {
		Readers: {
			entity: "Reader",
			actions: ["findById", "findByEmail", "create"],
		},
		Links: {
			entity: "Link",
			actions: ["findByEmail", "findByDigest", "create", "update"],
		},
		Devices: {
			entity: "Device",
			actions: ["create", "findById", "increment", "delete"],
		},
	},
	services: { mail: { import: "./mail.ts#mail" } },
	delivery: {},
	jobs: { sendLink: { run: "SendLink" } },
	useCases: {
		StartLink: {
			generic: "emailLinkStart",
			repository: "Readers",
			options: { job: "sendLink", expiresIn: 600 },
			route: { method: "post", path: "/link" },
			access: { public: true },
		},
		SendLink: {
			generic: "emailLinkSend",
			repository: "Readers",
			options: {
				links: "Links",
				mail: "mail",
				url: "https://app.example/enter",
				signUp: true,
			},
		},
		FinishLink: {
			generic: "emailLinkFinish",
			repository: "Readers",
			options: {
				links: "Links",
				token,
				sessions: "Devices",
				create: { values: { plan: "free" } },
			},
			access: { public: true },
		},
	},
	commands: {
		Entrance: { useCases: { start: "StartLink", finish: "FinishLink" } },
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

describe("the email link in afora.json (#560)", () => {
	test("is valid, and fits the schema (#560)", () => {
		expect(issuesOf(spec)).toEqual([]);
		expect(Value.Check(specSchema, spec)).toBe(true);
	});

	test("derives the actions its repositories need (#560)", () => {
		const derived = draft((c) => {
			for (const repository of Object.values<Draft>(c.repositories)) {
				delete repository.actions;
			}
		});
		expect(issuesOf(derived)).toEqual([]);
	});

	test.each<[string, string, (c: Draft) => void]>([
		[
			"a job that is not there",
			"StartLink.options.job",
			(c) => {
				c.useCases.StartLink.options.job = "nope";
			},
		],
		[
			"no job",
			"StartLink.options.job",
			(c) => {
				delete c.useCases.StartLink.options;
			},
		],
		[
			"a job that runs something else",
			"StartLink.options.job",
			(c) => {
				c.jobs.sendLink.run = "FinishLink";
			},
		],
		[
			"links without the plugin",
			"SendLink.options.links",
			(c) => {
				c.useCases.SendLink.options.links = "Devices";
			},
		],
		[
			"links without an action",
			"FinishLink.options.links",
			(c) => {
				c.repositories.Links.actions = ["findByEmail", "create", "update"];
			},
		],
		[
			"links that are not versioned",
			"SendLink.options.links",
			(c) => {
				delete c.entities.Link.versioned;
			},
		],
		[
			"links that require another key",
			"FinishLink.options.links",
			(c) => {
				c.entities.Link.fields = { campaign: "text" };
			},
		],
		[
			"the email in the path",
			"StartLink.options",
			(c) => {
				c.useCases.StartLink.route.path = "/link/{email}";
			},
		],
		[
			"a mail that is no service",
			"SendLink.options.mail",
			(c) => {
				c.useCases.SendLink.options.mail = "Links";
			},
		],
		[
			"a relative url",
			"SendLink.options.url",
			(c) => {
				c.useCases.SendLink.options.url = "/enter";
			},
		],
		[
			"an http url",
			"SendLink.options.url",
			(c) => {
				c.useCases.SendLink.options.url = "http://app.example/enter";
			},
		],
		[
			"a life of a day",
			"StartLink.options.expiresIn",
			(c) => {
				c.useCases.StartLink.options.expiresIn = 86_400;
			},
		],
		[
			"create without a required value",
			"FinishLink.options.create",
			(c) => {
				c.useCases.FinishLink.options.create = true;
			},
		],
		[
			"a text without the link",
			"SendLink.options.text",
			(c) => {
				c.useCases.SendLink.options.text = "Hello";
			},
		],
		[
			"no token",
			"FinishLink.options.token",
			(c) => {
				delete c.useCases.FinishLink.options.token;
			},
		],
		[
			"a get",
			"FinishLink.options",
			(c) => {
				c.useCases.FinishLink.route = { method: "get", path: "/enter" };
			},
		],
		[
			"an account with a password",
			"FinishLink.options.verified",
			(c) => {
				c.entities.Reader = {
					fields: { plan: "text" },
					plugins: ["authenticatable"],
				};
			},
		],
	])("refuses %s (#560)", (_name, at, change) => {
		expect(issuesOf(draft(change))).toContain(
			`invalid_generic_option@useCases.${at}`,
		);
	});

	test("takes the key of the proven email of an account with a password (#560)", () => {
		const members = draft((c) => {
			c.entities.Reader = {
				fields: { plan: "text", verifiedEmail: "email?" },
				plugins: ["authenticatable"],
				sensitive: ["verifiedEmail"],
			};
			c.useCases.SendLink.options.verified = "verifiedEmail";
			c.useCases.FinishLink.options.verified = "verifiedEmail";
			delete c.useCases.FinishLink.options.create;
			delete c.useCases.SendLink.options.signUp;
		});
		expect(issuesOf(members)).toEqual([]);
	});

	test.each(["create", "register"])(
		"%s cannot take the key of the proven email from its input (#560)",
		(generic) => {
			const members = (options?: Draft) =>
				draft((c) => {
					c.entities.Reader = {
						fields: { plan: "text", verifiedEmail: "email?" },
						plugins: ["authenticatable"],
						sensitive: ["verifiedEmail"],
					};
					c.useCases.SendLink.options.verified = "verifiedEmail";
					c.useCases.FinishLink.options.verified = "verifiedEmail";
					delete c.useCases.FinishLink.options.create;
					delete c.useCases.SendLink.options.signUp;
					c.useCases.Add = { generic, repository: "Readers", options };
					if (options === undefined) delete c.useCases.Add.options;
				});
			expect(issuesOf(members())).toEqual([
				"invalid_generic_option@useCases.Add.options.omit",
			]);
			expect(issuesOf(members({ omit: ["verifiedEmail"] }))).toEqual([]);
			expect(
				issuesOf(members({ values: { verifiedEmail: "a@x.dev" } })),
			).toEqual([]);
		},
	);

	test("a create of an extended spec that takes the key of the proven email is told on the link (#560)", () => {
		const base = draft((c) => {
			c.name = "base";
			c.entities = {
				Reader: {
					fields: { plan: "text", verifiedEmail: "email?" },
					plugins: ["authenticatable"],
					sensitive: ["verifiedEmail"],
				},
			};
			c.repositories = { Readers: c.repositories.Readers };
			c.useCases = { Add: { generic: "create", repository: "Readers" } };
			for (const key of ["services", "delivery", "jobs", "commands"]) {
				delete c[key];
			}
		});
		const app = draft((c) => {
			c.extends = ["../base"];
			delete c.entities.Reader;
			delete c.repositories.Readers;
			const { FinishLink } = c.useCases;
			FinishLink.options.verified = "verifiedEmail";
			delete FinishLink.options.create;
			c.useCases = { FinishLink };
			for (const key of ["services", "delivery", "jobs", "commands"]) {
				delete c[key];
			}
		});
		const codes = () =>
			validateSpec(app, { "../base": { spec: base } }).map(
				(i) => `${i.code}@${i.path.join(".")}`,
			);
		expect(codes()).toEqual([
			"invalid_generic_option@useCases.FinishLink.options.verified",
		]);
		base.useCases.Add.options = { omit: ["verifiedEmail"] };
		expect(codes()).toEqual([]);
	});

	test("create takes a value for a key of a plugin or of a formula (#340)", () => {
		const given = (reader: object, values: object) =>
			issuesOf(
				draft((c) => {
					Object.assign(c.entities.Reader, reader);
					Object.assign(c.useCases.FinishLink.options.create.values, values);
				}),
			);
		const publishedAt = "2027-01-01T00:00:00.000Z";
		const refused = [
			"invalid_generic_option@useCases.FinishLink.options.create",
		];
		const plugin = { plugins: ["publishable"] };
		expect(given(plugin, { publishedAt })).toEqual([]);
		expect(given({ formulas: ["publishable"] }, { publishedAt })).toEqual([]);
		expect(given({}, { publishedAt })).toEqual(refused);
		for (const values of [
			{ email: "ana@x.dev" },
			{ id: "1" },
			{ createdAt: publishedAt },
			{ plam: "free" },
		]) {
			expect(given(plugin, values)).toEqual(refused);
		}
	});

	test("create asks for no value of a sequence, which the repository assigns (#560)", () => {
		const counted = draft((c) => {
			c.entities.Reader.fields.number = { sequence: { per: "plan" } };
		});
		expect(issuesOf(counted)).toEqual([]);
	});

	test("create asks for no value of a key the entity derives (#416)", () => {
		const derived = draft((c) => {
			c.entities.Reader.fields.handle = "slug";
			c.entities.Reader.derive = { handle: "email" };
		});
		expect(issuesOf(derived)).toEqual([]);
	});

	test("generates, runs, and extracts back unchanged (#560)", async () => {
		const files = generate(spec);
		const dir = await makeProject(files, {
			"src/domain/mail.ts": `export const outbox: { to: string; text: string }[] = [];
export const mail = () => ({
	send: async (message: { readonly to: string; readonly text: string }) => {
		outbox.push(message);
		return { id: "1" };
	},
});
`,
			"mail.ts": `export * from "./src/domain/mail";\n`,
		});
		projects.push(dir);
		const domain = await import(join(dir, "src/domain/index.ts"));
		const mailbox = await import(join(dir, "src/domain/mail.ts"));
		const { App } = domain;
		const { Entrance } = App.commands;
		const { browser } = await Entrance.run("start", { email: "Ana@X.dev" });
		await App.deliveries.drain();
		const root = await import(join(dir, "mail.ts"));
		const sent = [...mailbox.outbox, ...root.outbox].at(-1);
		expect(sent.to).toBe("ana@x.dev");
		const [, secret] = sent.text.match(/#token=([\w-]+)/);
		const entered = await Entrance.run("finish", { token: secret, browser });
		expect(entered.item.plan).toBe("free");
		expect(typeof entered.refreshToken).toBe("string");

		const tsc = await run(dir, "bunx", "tsc", "--noEmit", "-p", dir);
		expect(tsc.output).toBe("");
		expect(
			normalizeSpec(
				extractSpec(App, { imports: { "services.mail": "./mail.ts#mail" } }),
			),
		).toEqual(normalizeSpec(spec));
	}, 120_000);
});
