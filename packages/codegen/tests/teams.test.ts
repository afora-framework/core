import { afterAll, describe, expect, test } from "bun:test";
import { join } from "node:path";
import { outputOf } from "@afora/core";
import { Value } from "typebox/value";
import {
	compactSpec,
	deriveSpec,
	extractSpec,
	generate,
	normalizeSpec,
	repairSpec,
	type Spec,
	specGraphOf,
	specSchema,
	specWarnings,
	validateSpec,
} from "../src";
import { BIOME, makeProject, removeProject, run } from "./project";

const projects: string[] = [];
afterAll(async () => {
	await Promise.all(projects.map(removeProject));
});

// biome-ignore lint/suspicious/noExplicitAny: a JSON draft the tests mutate freely
type Any = any;

const access = { context: { userId: "subject" } };
const crew = {
	teams: "Workspaces",
	members: "Members",
	accounts: "People",
	context: "workspaceId",
	roles: { boss: ["entries:read", "crew:manage"], reader: ["entries:read"] },
	owner: "boss",
	manage: "crew:manage",
};

/** A workspace, who is in it, and the use cases that keep it right. */
const site: Spec = {
	version: 1,
	name: "site",
	output: { dir: "src/domain" },
	provider: "inMemory",
	teams: { Crew: crew },
	entities: {
		Workspace: { fields: { title: "string" } },
		Person: { fields: { email: "email" }, unique: ["email"] },
		Member: {
			fields: { nickname: "string?" },
			change: ["nickname"],
			versioned: true,
			plugins: ["teamMember"],
		},
	},
	repositories: {
		Workspaces: { entity: "Workspace", actions: ["findById", "create"] },
		People: { entity: "Person", actions: ["findById", "create"] },
		Members: {
			entity: "Member",
			actions: ["findMany", "count", "create", "update", "delete"],
		},
	},
	useCases: {
		Open: {
			generic: "teamCreate",
			repository: "Workspaces",
			options: { team: "Crew" },
			access,
		},
		GiveRole: {
			generic: "teamRole",
			repository: "Workspaces",
			options: { team: "Crew", as: "member" },
			access: {
				...access,
				tenant: { context: "workspaceId" },
				scopes: ["crew:manage"],
			},
		},
		Leave: {
			generic: "teamRemove",
			repository: "Workspaces",
			options: { team: "Crew" },
			access,
		},
	},
	commands: {
		Crews: {
			transaction: true,
			useCases: { open: "Open", role: "GiveRole", leave: "Leave" },
		},
	},
};

/** The same, with the API keys that end with who made them, served by a sink that reads both. */
const keyed = (): Any => {
	const spec: Any = structuredClone(site);
	spec.teams.Crew.keys = "Keys";
	spec.entities.TeamKey = {
		fields: { workspaceId: "string" },
		versioned: true,
		plugins: ["apiKey"],
	};
	spec.repositories.Keys = {
		entity: "TeamKey",
		scope: { key: "workspaceId", context: "workspaceId" },
		actions: ["create", "findMany", "update"],
	};
	spec.repositories.AllKeys = { entity: "TeamKey", actions: ["findById"] };
	spec.useCases.NewKey = {
		generic: "apiKeyCreate",
		repository: "Keys",
		options: { team: "Crew", scopes: ["entries:read"] },
		access: {
			...access,
			tenant: { context: "workspaceId" },
			scopes: ["crew:manage"],
		},
	};
	spec.commands.Crews.useCases.key = "NewKey";
	return spec;
};
const auth = {
	jwt: { secret: { env: "JWT_SECRET" } },
	apiKey: { repository: "AllKeys", tenant: "workspaceId" },
	team: { repository: "Members" },
};
const served = (change: (copy: Any) => void = () => {}): Any => {
	const spec = keyed();
	spec.outputs = {
		Api: {
			commands: ["Crews"],
			pipe: [{ sink: "hono", options: { auth: structuredClone(auth) } }],
		},
	};
	change(spec);
	return spec;
};

const edit = (change: (copy: Any) => void): Any => {
	const copy = structuredClone(site);
	change(copy);
	return copy;
};
const stages = [
	{ name: "hono", module: "@afora/hono", export: "hono", kind: "sink" },
] as const;
const codes = (spec: unknown, extended = {}) =>
	validateSpec(spec, extended, { stages }).map(
		(i) => `${i.code}@${i.path.join(".")}`,
	);

describe("teams: validation", () => {
	test("the fixture is valid and fits the schema (#643)", () => {
		expect(validateSpec(site)).toEqual([]);
		expect(Value.Check(specSchema, site)).toBe(true);
		for (const change of [
			(c: Any) => delete c.teams.Crew.owner,
			(c: Any) => (c.teams.Crew.seats = 3),
			(c: Any) => (c.teams.crew = c.teams.Crew),
		]) {
			expect(Value.Check(specSchema, edit(change))).toBe(false);
		}
	});

	const team = "teams.Crew";
	const table: [string, (copy: Any) => void, string | string[]][] = [
		[
			"teams that are not by name",
			(c) => (c.teams = []),
			[
				"invalid_team@teams",
				"invalid_generic_option@useCases.Open.options.team",
				"invalid_generic_option@useCases.GiveRole.options.team",
				"invalid_generic_option@useCases.Leave.options.team",
			],
		],
		[
			"an unknown key",
			(c) => (c.teams.Crew.seats = 3),
			`unknown_key@${team}.seats`,
		],
		[
			"a repository that is not there",
			(c) => (c.teams.Crew.accounts = "Peeple"),
			`unknown_repository@${team}.accounts`,
		],
		[
			"a repository that is something else",
			(c) => (c.teams.Crew.accounts = "Person"),
			`wrong_kind@${team}.accounts`,
		],
		[
			"a repository with a scope",
			(c) =>
				(c.repositories.People.scope = {
					key: "email",
					context: "workspaceId",
				}),
			`invalid_team@${team}.accounts`,
		],
		[
			"an action it lacks",
			(c) => c.repositories.Members.actions.splice(1, 1),
			`invalid_team@${team}.members`,
		],
		[
			"members that delete softly",
			(c) => (c.repositories.Members.deletion = "soft"),
			`invalid_team@${team}.members`,
		],
		[
			"members without the plugin",
			(c) => delete c.entities.Member.plugins,
			`invalid_team@${team}.members`,
		],
		[
			"members that are not versioned",
			(c) => delete c.entities.Member.versioned,
			`invalid_team@${team}.members`,
		],
		[
			"members that expire",
			(c) => (c.entities.Member.expires = { after: { days: 1 } }),
			`invalid_team@${team}.members`,
		],
		[
			"a role in change",
			(c) => c.entities.Member.change.push("role"),
			"plugin_conflict@entities.Member.change.1",
		],
		[
			"a member that requires a key",
			(c) => (c.entities.Member.fields.nickname = "string"),
			`invalid_team@${team}.members`,
		],
		[
			"a member whose id is given",
			(c) => (c.entities.Member.id = "key"),
			`invalid_team@${team}.members`,
		],
		[
			"no context",
			(c) => (c.teams.Crew.context = ""),
			[
				`invalid_team@${team}.context`,
				"invalid_access@useCases.GiveRole.access.tenant.context",
			],
		],
		["no role", (c) => (c.teams.Crew.roles = {}), `invalid_team@${team}.roles`],
		[
			"a scope with a space",
			(c) => (c.teams.Crew.roles.reader = ["a b"]),
			`invalid_team@${team}.roles.reader`,
		],
		[
			"an owner that is no role",
			(c) => (c.teams.Crew.owner = "captain"),
			`invalid_team@${team}.owner`,
		],
		[
			"an owner that lacks a scope",
			(c) => c.teams.Crew.roles.reader.push("entries:print"),
			`invalid_team@${team}.roles.boss`,
		],
		[
			"a second team of the same members",
			(c) => (c.teams.Other = { ...crew }),
			"invalid_team@teams.Other.members",
		],
		[
			"the name of a declaration",
			(c) => {
				c.entities.Crew = { fields: { title: "string" } };
			},
			"name_collision@teams.Crew",
		],
		[
			"a use case of no team",
			(c) => delete c.useCases.Leave.options,
			"invalid_generic_option@useCases.Leave.options.team",
		],
		[
			"a use case of another repository",
			(c) => (c.useCases.Leave.repository = "People"),
			"invalid_generic_option@useCases.Leave.options.team",
		],
		[
			"a caller the request would name",
			(c) => delete c.useCases.Leave.access,
			"invalid_access@useCases.Leave.access",
		],
		[
			"a caller read from the key of the team",
			(c) =>
				(c.useCases.Leave.access = { context: { workspaceId: "subject" } }),
			"invalid_access@useCases.Leave.access.context.workspaceId",
		],
		[
			"an access held in another tenant",
			(c) => (c.useCases.GiveRole.access.tenant.context = "projectId"),
			"invalid_access@useCases.GiveRole.access.tenant.context",
		],
		[
			"a command without a transaction",
			(c) => delete c.commands.Crews.transaction,
			[
				"lock_without_transaction@commands.Crews.useCases.open",
				"lock_without_transaction@commands.Crews.useCases.role",
				"lock_without_transaction@commands.Crews.useCases.leave",
			],
		],
	];
	for (const [name, change, expected] of table) {
		test(`refuses ${name} (#643)`, () => {
			expect(codes(edit(change)).sort()).toEqual([expected].flat().sort());
		});
	}

	test("the use cases take the team of an extended spec, and no two share a name (#643)", () => {
		const app: Any = {
			version: 1,
			name: "app",
			extends: ["../site"],
			useCases: {
				Quit: {
					generic: "teamRemove",
					repository: "Workspaces",
					options: { team: "Crew" },
					access,
				},
			},
			commands: { Quits: { transaction: true, useCases: { quit: "Quit" } } },
		};
		const extended: Any = { "../site": { spec: site } };
		expect(codes(app, extended)).toEqual([]);
		const files = generate(app, extended);
		expect(files.map(({ path }) => path)).not.toContain("src/domain/teams.ts");
		const contents = (name: string) =>
			files.find(({ path }) => path.endsWith(name))?.contents;
		expect(contents("/use-cases.ts")).toContain("Crew, Workspaces");
		expect(contents("/index.ts")).toContain("Crew,");
		app.teams = { Crew: { ...crew } };
		expect(codes(app, extended)).toEqual([
			"name_collision@teams.Crew",
			"invalid_team@teams.Crew.members",
		]);
	});
});

describe("the keys of a team, and auth.team", () => {
	const at = "outputs.Api.pipe.0.options.auth.team";
	test("the fixtures are valid and fit the schema (#643)", () => {
		expect(codes(keyed())).toEqual([]);
		expect(codes(served())).toEqual([]);
		expect(Value.Check(specSchema, served())).toBe(true);
	});

	const table: [string, (copy: Any) => void, string | string[]][] = [
		[
			"keys of another plugin",
			(c) => (c.teams.Crew.keys = "People"),
			[
				"invalid_generic_option@useCases.NewKey.options.team",
				"invalid_team@teams.Crew.keys",
				"invalid_team@teams.Crew.keys",
			],
		],
		[
			"keys of no tenant",
			(c) => {
				c.teams.Crew.keys = "AllKeys";
				c.repositories.AllKeys.actions = ["findById", "findMany", "update"];
			},
			[
				"invalid_generic_option@useCases.NewKey.options.team",
				"invalid_team@teams.Crew.keys",
			],
		],
		[
			"a key made for no team",
			(c) => delete c.useCases.NewKey.options.team,
			"invalid_generic_option@useCases.NewKey.options.team",
		],
		[
			"a key of a team that does not end it",
			(c) => delete c.teams.Crew.keys,
			"invalid_generic_option@useCases.NewKey.options.team",
		],
		[
			"a maker the request would name",
			(c) => delete c.useCases.NewKey.access.context,
			"invalid_access@useCases.NewKey.access",
		],
		[
			"a key made without a transaction",
			(c) => {
				delete c.commands.Crews.transaction;
				c.commands.Crews.useCases = { key: "NewKey" };
			},
			"lock_without_transaction@commands.Crews.useCases.key",
		],
		[
			"auth.team of what is no team",
			(c) => (c.outputs.Api.pipe[0].options.auth.team.repository = "People"),
			`invalid_stage_options@${at}.repository`,
		],
		[
			"auth.team beside the tenants of a token",
			(c) => (c.outputs.Api.pipe[0].options.auth.jwt.tenants = "teams"),
			"invalid_stage_options@outputs.Api.pipe.0.options.auth",
		],
		[
			"auth.team with an operation of another tenant",
			(c) => {
				c.useCases.GiveRole = {
					generic: "create",
					repository: "People",
					access: { scopes: ["a"], tenant: { context: "regionId" } },
				};
			},
			`invalid_stage_options@${at}.repository`,
		],
	];
	for (const [name, change, expected] of table) {
		test(`refuses ${name} (#643)`, () => {
			expect(codes(served(change)).sort()).toEqual([expected].flat().sort());
		});
	}

	test("a sink that takes keys no team ends is warned of (#643)", () => {
		const warned = (spec: Any) =>
			specWarnings(spec, {}, { stages }).map(({ code }) => code);
		expect(warned(served())).toEqual([]);
		const open = served((c) => {
			delete c.teams.Crew.keys;
			delete c.useCases.NewKey.options.team;
		});
		expect(warned(open)).toEqual(["team_without_keys"]);
	});

	test("a sink that reads roles and does not say who calls is warned of (#643)", () => {
		const warned = (change: (auth: Any) => void) =>
			specWarnings(
				served((c) => change(c.outputs.Api.pipe[0].options.auth)),
				{},
				{ stages },
			).map(({ code }) => code);
		const alone = ["team_without_authentication"];
		expect(warned((a) => delete a.jwt)).toEqual(alone);
		expect(
			warned((a) => {
				delete a.jwt;
				delete a.apiKey;
			}),
		).toEqual(alone);
	});

	test("two teams do not end the same keys (#643)", () => {
		const spec = keyed();
		spec.entities.Other = structuredClone(spec.entities.Member);
		spec.repositories.Others = {
			...spec.repositories.Members,
			entity: "Other",
		};
		spec.teams.Zone = { ...spec.teams.Crew, members: "Others" };
		expect(codes(spec)).toEqual(["invalid_team@teams.Zone.keys"]);
	});

	test("a use case of an extended spec that makes the keys for no team is refused (#643)", () => {
		const { entities, repositories, useCases } = keyed();
		const maker = structuredClone(useCases.NewKey);
		delete maker.options.team;
		const base = {
			version: 1,
			name: "base",
			output: { dir: "src/base" },
			entities: { TeamKey: entities.TeamKey },
			repositories: {
				Keys: repositories.Keys,
				AllKeys: repositories.AllKeys,
			},
			useCases: { NewKey: maker },
		};
		const app = keyed();
		app.extends = ["base"];
		delete app.entities.TeamKey;
		delete app.repositories.Keys;
		delete app.repositories.AllKeys;
		delete app.useCases.NewKey;
		delete app.commands.Crews.useCases.key;
		const extended = { base: { spec: base, extended: {} } } as Any;
		expect(codes(base, {})).toEqual([]);
		expect(codes(app, extended)).toEqual(["invalid_team@teams.Crew.keys"]);
		base.useCases = {} as Any;
		expect(codes(app, extended)).toEqual([]);
	});

	test("the tenant of a key is an id of the team (#643)", () => {
		const spec = keyed();
		spec.entities.TeamKey.fields.workspaceId = "integer";
		expect(codes(spec)).toEqual(["invalid_team@teams.Crew.keys"]);
		spec.entities.Workspace.id = "serial";
		expect(codes(spec)).toEqual([]);
	});

	test("the actions they need are derived (#643)", () => {
		const { spec } = deriveSpec(
			served((c) => {
				delete c.repositories.Keys.actions;
				delete c.repositories.AllKeys.actions;
				delete c.repositories.Members.actions;
			}),
		);
		const { repositories } = spec as Any;
		expect([...repositories.Keys.actions].sort()).toEqual([
			"create",
			"findMany",
			"update",
		]);
		expect(repositories.AllKeys.actions).toEqual(["findById"]);
		expect(repositories.Members.actions).toContain("findMany");
	});
});

test("a hook dependency with a name of the use case's own is refused (#643)", () => {
	for (const useCase of ["Open", "GiveRole", "Leave"]) {
		for (const name of ["repository", "members", "accounts"]) {
			const spec = edit((c) => {
				c.useCases[useCase].options.dependencies = { [name]: "People" };
			});
			expect(codes(spec)).toEqual([
				`invalid_generic_option@useCases.${useCase}.options.dependencies`,
			]);
		}
		const other = edit((c) => {
			c.useCases[useCase].options.dependencies = { people: "People" };
		});
		expect(codes(other)).toEqual([]);
	}
	const keys = (useCase: string, spec: Any) => {
		spec.useCases[useCase].options.dependencies = { keys: "People" };
		return codes(spec);
	};
	for (const useCase of ["GiveRole", "Leave"]) {
		expect(keys(useCase, keyed())).toEqual([
			`invalid_generic_option@useCases.${useCase}.options.dependencies`,
		]);
	}
	expect(keys("Open", keyed())).toEqual([]);
	expect(keys("Leave", structuredClone(site))).toEqual([]);
});

test("a repository renamed by a repair is renamed in its team (#643)", () => {
	const spec = edit((c) => {
		c.repositories.Member = c.repositories.Members;
		delete c.repositories.Members;
		c.teams.Crew.members = "Member";
	});
	const issues = validateSpec(spec);
	const repaired = repairSpec(spec, issues).spec as Any;
	expect(repaired.teams.Crew.members).toBe("MemberRepository");
	expect(codes(repaired)).toEqual([]);
});

test("the actions a team needs are derived, and the graph has the team (#643)", () => {
	const open = edit((c) => {
		for (const name of ["Workspaces", "People", "Members"]) {
			delete c.repositories[name].actions;
		}
	});
	const { spec } = deriveSpec(open);
	const { repositories } = spec as Any;
	expect(repositories.Members.actions).toEqual(
		expect.arrayContaining(["findMany", "count", "create", "update", "delete"]),
	);
	expect(repositories.People.actions).toEqual(["findById"]);
	expect(validateSpec(open)).toEqual([]);
	const graph = specGraphOf(site);
	expect(graph.get("teams.Crew")?.references).toEqual([
		"Workspaces",
		"Members",
		"People",
	]);
	expect(graph.get("Leave")?.references).toContain("teams.Crew");
});

test("JSON -> generate -> compile -> run -> extract is equal (#643)", async () => {
	const whole: Spec = keyed();
	const files = generate(whole);
	const dir = await makeProject(files, {});
	projects.push(dir);
	await Bun.write(
		join(dir, "biome.json"),
		JSON.stringify({
			formatter: { indentStyle: "tab" },
			javascript: { formatter: { quoteStyle: "double" } },
			linter: { rules: { preset: "recommended" } },
			assist: { actions: { source: { organizeImports: "on" } } },
		}),
	);
	const biome = await run(
		dir,
		BIOME,
		"check",
		`--config-path=${dir}`,
		join(dir, "src/domain"),
	);
	expect(biome.output).not.toContain("error");
	const tsc = await run(dir, "bunx", "tsc", "--noEmit", "-p", dir);
	expect(tsc.output).toBe("");

	const { App } = (await import(join(dir, "src/domain/index.ts"))) as Any;
	const { People, Members } = App.repositories;
	const [ana, bia] = [
		await People.create({ email: "ana@example.com" }),
		await People.create({ email: "bia@example.com" }),
	];
	const { item } = await App.commands.Crews.run(
		"open",
		{ title: "Docs" },
		{ context: { userId: ana.id } },
	);
	const context = { workspaceId: item.id, userId: ana.id };
	await Members.create({ teamId: item.id, memberId: bia.id, role: "reader" });
	const leave = () =>
		App.commands.Crews.run("leave", { memberId: ana.id }, { context });
	await expect(leave()).rejects.toMatchObject({ name: "TeamNeedsOwner" });
	const { member } = await App.commands.Crews.run(
		"role",
		{ memberId: bia.id, role: "boss" },
		{ context },
	);
	expect(member.role).toBe("boss");
	const { operations } = outputOf({
		name: "Api",
		commands: [App.commands.Crews],
	});
	const newKey = () =>
		(operations as Any)
			.find(({ name }: Any) => name === "key")
			.invoke(
				{ scopes: ["entries:read"] },
				{
					context: { workspaceId: item.id },
					principal: { subject: ana.id, scopes: ["crew:manage"] },
				},
			);
	const made: Any = await newKey();
	expect(made.item.createdBy).toBe(ana.id);
	expect(made.item.isRevoked).toBe(false);
	await leave();
	expect(await Members.count()).toBe(1);
	const kept = await App.repositories.AllKeys.findById(made.item.id);
	expect(kept.isRevoked).toBe(true);
	await expect(newKey()).rejects.toMatchObject({ name: "Forbidden" });

	const canonical = (spec: Spec) => compactSpec(normalizeSpec(spec));
	expect(canonical(extractSpec(App))).toEqual(canonical(whole));
}, 180_000);

test("a spec without teams keeps a module named teams of its own (#643)", () => {
	const spec = {
		version: 1,
		name: "plain",
		output: { dir: "src/domain" },
		entities: { Post: { fields: { title: "string" } } },
		publishers: { bus: { import: "./teams.ts#bus" } },
	};
	expect(codes(spec)).toEqual([]);
	expect(codes({ ...site, publishers: spec.publishers })).toEqual([
		"generated_file@publishers.bus",
	]);
});
