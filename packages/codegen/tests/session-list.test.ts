import { afterAll, describe, expect, test } from "bun:test";
import { join } from "node:path";
import { Value } from "typebox/value";
import {
	deriveSpec,
	extractSpec,
	generate,
	normalizeSpec,
	type Spec,
	specSchema,
	validateSpec,
} from "../src";
import { makeProject, removeProject, run } from "./project";

// #669: the sessions of the caller, and what a session keeps of the device.

process.env.AFORA_CODEGEN_SESSION_LIST_SECRET =
	"a-secret-of-at-least-thirty-two-characters";

const projects: string[] = [];
afterAll(async () => {
	await Promise.all(projects.map(removeProject));
});

const token = {
	secret: { env: "AFORA_CODEGEN_SESSION_LIST_SECRET" },
	refresh: { expiresIn: 3600 },
};
const owner = { key: "subject", context: "userId" };
const access = { context: { userId: "subject" } };

const spec: Spec = {
	version: 1,
	name: "devices",
	output: { dir: "src/domain" },
	provider: "inMemory",
	entities: {
		Member: { fields: { name: "text" }, plugins: ["authenticatable"] },
		Device: {
			fields: {},
			plugins: ["session", "sessionDevice"],
			expires: { after: { days: 30 } },
		},
	},
	repositories: {
		Members: {
			entity: "Member",
			actions: ["findById", "findByEmail", "create", "update"],
		},
		Devices: {
			entity: "Device",
			actions: [
				"findById",
				"create",
				"delete",
				"increment",
				"findMany",
				"findPage",
			],
		},
	},
	useCases: {
		Register: { generic: "register", repository: "Members" },
		Login: {
			generic: "login",
			repository: "Members",
			options: {
				token,
				sessions: "Devices",
				device: { label: "context.agent", address: "context.ip" },
			},
		},
		ChangePassword: {
			generic: "changePassword",
			repository: "Members",
			options: {
				owner: { key: "id", context: "userId" },
				attempts: { max: 5, window: { minutes: 15 } },
				sessions: "Devices",
			},
			access,
		},
		Sessions: {
			generic: "sessionList",
			repository: "Devices",
			options: { owner },
			access,
		},
		EndSession: {
			generic: "sessionRevoke",
			repository: "Devices",
			options: { owner },
			access,
		},
		EndSessions: {
			generic: "sessionRevokeAll",
			repository: "Devices",
			options: { owner },
			access,
		},
	},
	commands: {
		Auth: {
			useCases: {
				register: "Register",
				login: "Login",
				changePassword: "ChangePassword",
				list: "Sessions",
				end: "EndSession",
				endAll: "EndSessions",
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

describe("the sessions of the caller in afora.json (#669)", () => {
	test("are declared by the schema and accepted (#669)", () => {
		expect(issuesOf(spec)).toEqual([]);
		expect(Value.Check(specSchema, spec)).toBe(true);
	});

	const at = (useCase: string, key: string) =>
		`invalid_generic_option@useCases.${useCase}.options${key && `.${key}`}`;
	test.each<[string, string, (c: Draft) => void]>([
		[
			"a list by another key",
			at("Sessions", "owner"),
			(c) => (c.useCases.Sessions.options.owner.key = "id"),
		],
		[
			"an end of every session with no owner",
			at("EndSessions", "owner"),
			(c) => (c.useCases.EndSessions.options = {}),
		],
		[
			"a list of sessions that never end",
			at("Sessions", ""),
			(c) => delete c.entities.Device.expires,
		],
		[
			"a device with no plugin",
			at("Login", "device"),
			(c) => (c.entities.Device.plugins = ["session"]),
		],
		[
			"a device that is no context key",
			at("Login", "device"),
			(c) => (c.useCases.Login.options.device.label = "agent"),
		],
		[
			"a device with no sessions",
			at("Login", "device"),
			(c) => delete c.useCases.Login.options.sessions,
		],
		[
			"a claim ver beside a token version",
			at("Login", "token"),
			(c) => {
				c.useCases.Login.options.token.claims = { ver: "name" };
				c.useCases.Login.options.token.versionFrom = "sessionVersion";
			},
		],
		[
			"a claim sid beside sessions",
			at("Login", "token"),
			(c) => (c.useCases.Login.options.token.claims = { sid: "name" }),
		],
		[
			"a new password with no action to end sessions",
			at("ChangePassword", "sessions"),
			(c) =>
				(c.repositories.Devices.actions = [
					"create",
					"findById",
					"increment",
					"delete",
				]),
		],
		[
			"attempts counted for whoever the input names",
			at("ChangePassword", "owner"),
			(c) => delete c.useCases.ChangePassword.options.owner,
		],
	])("refuses %s (#669)", (_name, expected, change) => {
		expect(issuesOf(draft(change))).toContain(expected);
	});

	test("the subject of a session is not opened to change (#669)", () => {
		const opened = draft((c) => (c.entities.Device.change = ["subject"]));
		expect(issuesOf(opened).some((at) => at.includes("Device.change"))).toBe(
			true,
		);
	});

	test("derives the actions of the sessions repository (#669)", () => {
		const bare = draft((c) => delete c.repositories.Devices.actions);
		const { actions } = (deriveSpec(bare).spec as Draft).repositories.Devices;
		expect([...actions].sort()).toEqual(
			[...(spec as Draft).repositories.Devices.actions].sort(),
		);
	});

	test("generates, runs, and extracts the same spec (#669)", async () => {
		const dir = await makeProject(generate(spec));
		projects.push(dir);
		const domain = await import(join(dir, "src/domain/index.ts"));
		const { Auth } = domain.App.commands;
		const { item } = await Auth.run("register", {
			name: "Ana",
			email: "ana@x.dev",
			password: "S3nha!forte",
		});
		await Auth.run(
			"login",
			{ email: "ana@x.dev", password: "S3nha!forte" },
			{ context: { agent: "Phone", ip: "10.0.0.1" } },
		);
		const own = { context: { userId: item.id } };
		const { items } = await Auth.run("list", {}, own);
		expect(items).toEqual([
			expect.objectContaining({
				label: "Phone",
				address: "10.0.0.1",
				current: false,
			}),
		]);
		expect(await Auth.run("end", { id: items[0].id }, own)).toEqual({
			done: true,
		});
		expect(await Auth.run("endAll", {}, own)).toEqual({ revoked: 0 });

		const tsc = await run(dir, "bunx", "tsc", "--noEmit", "-p", dir);
		expect(tsc.output).toBe("");
		expect(normalizeSpec(extractSpec(domain.App))).toEqual(normalizeSpec(spec));
	}, 120_000);
});
