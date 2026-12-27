import { afterAll, describe, expect, test } from "bun:test";
import { join } from "node:path";
import { Value } from "typebox/value";
import { oidcFake } from "../../../tests/support/oidc-fake";
import {
	extractSpec,
	generate,
	normalizeSpec,
	type Spec,
	specSchema,
	validateSpec,
} from "../src";
import { makeProject, removeProject, run } from "./project";

// #340: `oauthStart`, `oauthCallback`, `oauthLinkStart` and `oauthLink` in
// afora.json, with the provider as data.

const fake = await oidcFake();
process.env.AFORA_CODEGEN_OAUTH_SECRET =
	"a-secret-of-at-least-thirty-two-characters";
process.env.AFORA_CODEGEN_OAUTH_CLIENT = fake.clientSecret;

const projects: string[] = [];
afterAll(async () => {
	fake.stop();
	await Promise.all(projects.map(removeProject));
});

const token = { secret: { env: "AFORA_CODEGEN_OAUTH_SECRET" } };
const provider = {
	issuer: fake.url,
	clientId: fake.clientId,
	clientSecret: { env: "AFORA_CODEGEN_OAUTH_CLIENT" },
	redirectUri: "https://app.example/back",
	allowLoopback: true,
};
const linking = { ...provider, redirectUri: "https://app.example/linked" };
const owner = { key: "id", context: "userId" };

const spec: Spec = {
	version: 1,
	name: "readers",
	output: { dir: "src/domain" },
	provider: "inMemory",
	entities: {
		Reader: {
			fields: { email: { type: "email", optional: true }, plan: "text" },
			unique: ["email"],
		},
		Account: { fields: {}, plugins: ["identity"] },
	},
	repositories: {
		Readers: { entity: "Reader", actions: ["findById", "create", "delete"] },
		Accounts: { entity: "Account", actions: ["findByIdentity", "create"] },
	},
	useCases: {
		Start: {
			generic: "oauthStart",
			repository: "Readers",
			options: { provider, token },
			route: { method: "post", path: "/start" },
			access: { public: true },
		},
		Back: {
			generic: "oauthCallback",
			repository: "Readers",
			options: {
				provider,
				identities: "Accounts",
				token,
				create: { values: { plan: "free" } },
			},
			route: { method: "post", path: "/back" },
			access: { public: true },
		},
		StartLink: {
			generic: "oauthLinkStart",
			repository: "Readers",
			options: { provider: linking, token, owner },
			access: { context: { userId: "subject" } },
		},
		Link: {
			generic: "oauthLink",
			repository: "Readers",
			options: { provider: linking, identities: "Accounts", token, owner },
			access: { context: { userId: "subject" } },
		},
	},
	commands: {
		Entrance: {
			useCases: {
				start: "Start",
				back: "Back",
				startLink: "StartLink",
				link: "Link",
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

describe("a sign-in with a provider in afora.json (#340)", () => {
	test("is valid, and fits the schema (#340)", () => {
		expect(issuesOf(spec)).toEqual([]);
		expect(Value.Check(specSchema, spec)).toBe(true);
	});

	test("derives the actions its repositories need (#340)", () => {
		const derived = draft((c) => {
			for (const repository of Object.values<Draft>(c.repositories)) {
				delete repository.actions;
			}
		});
		expect(issuesOf(derived)).toEqual([]);
		const code = generate(derived)
			.map(({ contents }) => contents)
			.join("\n");
		expect(code).toContain('"findByIdentity"');
		expect(code).toContain('"delete"');
	});

	test.each<[string, string, (c: Draft) => void]>([
		[
			"no provider",
			"Start.options.provider",
			(c) => {
				delete c.useCases.Start.options.provider;
			},
		],
		[
			"an issuer without https",
			"Start.options.provider",
			(c) => {
				c.useCases.Start.options.provider.issuer = "http://login.example";
			},
		],
		[
			"an http address of this machine that was not allowed",
			"Start.options.provider",
			(c) => {
				delete c.useCases.Start.options.provider.allowLoopback;
			},
		],
		[
			"a secret written in the spec",
			"Back.options.provider",
			(c) => {
				c.useCases.Back.options.provider.clientSecret = "s3cret";
			},
		],
		[
			"a page without https",
			"Start.options.provider",
			(c) => {
				c.useCases.Start.options.provider.redirectUri = "http://app.example/x";
			},
		],
		[
			"scopes without openid",
			"Start.options.provider",
			(c) => {
				c.useCases.Start.options.provider.scopes = ["email"];
			},
		],
		[
			"an option to turn a check off",
			"Start.options.provider",
			(c) => {
				c.useCases.Start.options.provider.pkce = false;
			},
		],
		[
			"no token",
			"Back.options.token",
			(c) => {
				delete c.useCases.Back.options.token;
			},
		],
		[
			"identities of an entity without the plugin",
			"Back.options.identities",
			(c) => {
				c.useCases.Back.options.identities = "Readers";
			},
		],
		[
			"identities without an action",
			"Back.options.identities",
			(c) => {
				c.repositories.Accounts.actions = ["findByIdentity"];
				delete c.useCases.Link;
				delete c.commands.Entrance.useCases.link;
			},
		],
		[
			"create without the delete that takes it back",
			"Back.options.create",
			(c) => {
				c.repositories.Readers.actions = ["findById", "create"];
			},
		],
		[
			"create without a value for a required key",
			"Back.options.create",
			(c) => {
				c.useCases.Back.options.create = true;
			},
		],
		[
			"create with a token made from the email",
			"Back.options.create",
			(c) => {
				c.useCases.Back.options.token.claims = { mail: "email" };
			},
		],
		[
			"verified without the plugin",
			"Back.options.verified",
			(c) => {
				c.useCases.Back.options.verified = true;
			},
		],
		[
			"a link without its owner",
			"Link.options.owner",
			(c) => {
				delete c.useCases.Link.options.owner;
			},
		],
		[
			"attempts where there is no password",
			"StartLink.options.attempts",
			(c) => {
				c.useCases.StartLink.options.attempts = {
					max: 5,
					window: { minutes: 15 },
				};
			},
		],
		[
			"a get",
			"Back.options",
			(c) => {
				c.useCases.Back.route.method = "get";
			},
		],
	])("refuses %s (#340)", (_, path, change) => {
		const issues = issuesOf(draft(change));
		expect(issues).toHaveLength(1);
		expect(issues[0]).toEndWith(`@useCases.${path}`);
	});

	test("two providers cannot send the browser back to the same page (#340)", () => {
		const mixed = draft((c) => {
			c.useCases.Back.options.provider.clientId = "other";
		});
		expect(issuesOf(mixed).sort()).toEqual([
			"invalid_generic_option@useCases.Back.options.provider",
			"invalid_generic_option@useCases.Start.options.provider",
		]);
	});

	test("a login with a second factor asks the provider for it too (#340)", () => {
		const factored = draft((c) => {
			c.entities.Reader.fields = { plan: "text" };
			delete c.entities.Reader.unique;
			c.entities.Reader.plugins = ["authenticatable"];
			c.entities.Factor = {
				fields: {},
				plugins: ["secondFactor"],
				versioned: true,
			};
			c.repositories.Readers.actions.push("findByEmail");
			c.repositories.Factors = {
				entity: "Factor",
				actions: ["findBySubject", "update"],
			};
			delete c.useCases.Back.options.create;
			c.useCases.StartLink.options.attempts = {
				max: 5,
				window: { minutes: 15 },
			};
			c.useCases.Enter = {
				generic: "login",
				repository: "Readers",
				options: { token, factors: "Factors" },
			};
			c.commands.Entrance.useCases.enter = "Enter";
		});
		expect(issuesOf(factored)).toEqual([
			"invalid_generic_option@useCases.Back.options.factors",
		]);
		factored.useCases.Back.options.factors = "Factors";
		expect(issuesOf(factored)).toEqual([]);
	});

	test("generates, runs, and extracts back unchanged (#340)", async () => {
		const dir = await makeProject(generate(spec));
		projects.push(dir);
		const { App } = await import(join(dir, "src/domain/index.ts"));
		const { Entrance } = App.commands;
		const enter = async () => {
			const { url, flow } = await Entrance.run("start", {});
			const user = { sub: "ana-1", email: "ana@x.dev", email_verified: true };
			return Entrance.run("back", { ...fake.signIn(url, user), flow });
		};
		const first = await enter();
		expect(first.item.plan).toBe("free");
		expect(first.item.email).toBe("ana@x.dev");
		expect((await enter()).item.id).toBe(first.item.id);

		const tsc = await run(dir, "bunx", "tsc", "--noEmit", "-p", dir);
		expect(tsc.output).toBe("");
		expect(normalizeSpec(extractSpec(App))).toEqual(normalizeSpec(spec));
	}, 120_000);
});
