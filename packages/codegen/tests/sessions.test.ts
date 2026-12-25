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

// #215: the `sessions` option of login, refresh and logout names a
// repository of an entity with the `session` plugin.

process.env.AFORA_CODEGEN_SESSIONS_SECRET =
	"a-secret-of-at-least-thirty-two-characters";

const projects: string[] = [];
afterAll(async () => {
	await Promise.all(projects.map(removeProject));
});

const token = {
	secret: { env: "AFORA_CODEGEN_SESSIONS_SECRET" },
	refresh: { expiresIn: 3600 },
};

const spec: Spec = {
	version: 1,
	name: "devices",
	output: { dir: "src/domain" },
	provider: "inMemory",
	entities: {
		Member: { fields: { name: "text" }, plugins: ["authenticatable"] },
		Device: { fields: {}, plugins: ["session"] },
	},
	repositories: {
		Members: {
			entity: "Member",
			actions: ["findById", "findByEmail", "create"],
		},
		Devices: {
			entity: "Device",
			actions: ["create", "findById", "increment", "delete"],
		},
	},
	useCases: {
		Register: { generic: "register", repository: "Members" },
		Login: {
			generic: "login",
			repository: "Members",
			options: { token, sessions: "Devices" },
		},
		Refresh: {
			generic: "refresh",
			repository: "Members",
			options: { token, sessions: "Devices" },
		},
		Logout: {
			generic: "logout",
			repository: "Members",
			options: { sessions: "Devices" },
		},
	},
	commands: {
		Auth: {
			useCases: {
				register: "Register",
				login: "Login",
				refresh: "Refresh",
				logout: "Logout",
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

describe("sessions in afora.json (#215)", () => {
	test.each([
		["serial", "serial", true],
		["key", undefined, true],
		["serial", "key", true],
		[undefined, "uuid", false],
		["serial", "uuid7", false],
	])(
		"SEC-112: accounts with the ids %p and %p that share an entity of sessions, refused: %p",
		(one, other, refused) => {
			const changed = draft((c) => {
				c.entities.Admin = { ...c.entities.Member, id: other };
				c.entities.Member.id = one;
				for (const name of ["Admin", "Member"]) {
					if (c.entities[name].id === undefined) delete c.entities[name].id;
				}
				c.repositories.Admins = { ...c.repositories.Members, entity: "Admin" };
				c.repositories.Others = c.repositories.Devices;
				c.useCases.AdminLogin = {
					generic: "login",
					repository: "Admins",
					options: { token, sessions: "Others" },
				};
				c.commands.Auth.useCases.adminLogin = "AdminLogin";
			});
			const messages = validateSpec(changed).map(({ message }) => message);
			if (refused) {
				expect(messages.join()).toContain("give them an entity each");
			} else expect(messages).toEqual([]);
		},
	);

	test("names a repository of an entity with the session plugin", () => {
		expect(issuesOf(spec)).toEqual([]);
		expect(Value.Check(specSchema, spec)).toBe(true);
	});

	test.each([
		[
			"an unknown repository",
			(c: Draft) => (c.useCases.Login.options.sessions = "Nope"),
		],
		["not a name", (c: Draft) => (c.useCases.Login.options.sessions = 1)],
		[
			"an entity without the plugin",
			(c: Draft) => (c.entities.Device.plugins = []),
		],
		[
			"a missing action",
			(c: Draft) => (c.repositories.Devices.actions = ["create", "findById"]),
		],
	])("refuses %s", (_name, change) => {
		expect(issuesOf(draft(change))).toContain(
			"invalid_generic_option@useCases.Login.options.sessions",
		);
	});

	test("generates the repository, runs, and extracts the name back", async () => {
		const files = generate(spec);
		const useCases = files.find(
			(file) => file.path === "src/domain/use-cases.ts",
		)?.contents as string;
		expect(useCases).toContain("sessions: Devices");
		const dir = await makeProject(files);
		projects.push(dir);
		const domain = await import(join(dir, "src/domain/index.ts"));
		const { Auth } = domain.App.commands;
		const ana = { name: "Ana", email: "ana@x.dev", password: "S3nha!forte" };
		await Auth.run("register", ana);
		const login = await Auth.run("login", {
			email: ana.email,
			password: ana.password,
		});
		const next = await Auth.run("refresh", {
			refreshToken: login.refreshToken,
		});
		const reused = await Auth.run("refresh", {
			refreshToken: login.refreshToken,
		}).then(
			() => "accepted",
			(error: Error) => error.name,
		);
		expect(reused).toBe("UseCaseInvalidCredentials");
		expect(
			await Auth.run("logout", { refreshToken: next.refreshToken }),
		).toEqual({ token: "", refreshToken: "" });

		const tsc = await run(dir, "bunx", "tsc", "--noEmit", "-p", dir);
		expect(tsc.output).toBe("");
		expect(normalizeSpec(extractSpec(domain.App))).toEqual(normalizeSpec(spec));
	}, 120_000);
});
