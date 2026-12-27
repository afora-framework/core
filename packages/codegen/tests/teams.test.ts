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

/** The keyed team, with invitations by a link and by a proven email. */
const invited = (change: (copy: Any) => void = () => {}): Any => {
	const spec = keyed();
	Object.assign(spec.teams.Crew, {
		invitations: "Invitations",
		verified: "provenEmail",
	});
	spec.entities.Person.fields.provenEmail = "email?";
	spec.entities.Person.sensitive = ["provenEmail"];
	spec.entities.Invitation = {
		fields: {},
		versioned: true,
		plugins: ["teamInvitation"],
	};
	spec.repositories.Workspaces.actions.push("findMany");
	spec.repositories.Invitations = {
		entity: "Invitation",
		actions: [
			"findById",
			"findMany",
			"findCursor",
			"create",
			"update",
			"delete",
		],
	};
	spec.repositories.TeamInvitations = {
		entity: "Invitation",
		scope: { key: "teamId", context: "workspaceId" },
		actions: ["findById", "delete"],
	};
	spec.services = { mail: { import: "./mail.ts#mail" } };
	spec.delivery = {};
	spec.jobs = { sendInvite: { run: "SendInvite" } };
	const ofTeam = { repository: "Workspaces", access };
	Object.assign(spec.useCases, {
		Invite: {
			...ofTeam,
			generic: "teamInvite",
			options: { team: "Crew", job: "sendInvite", expiresIn: 86_400 },
			limits: [{ max: 20, per: "subject", window: { hours: 1 } }],
		},
		SendInvite: {
			generic: "teamInviteSend",
			repository: "Workspaces",
			options: {
				team: "Crew",
				mail: "mail",
				url: "https://app.example/join",
			},
		},
		Mine: {
			...ofTeam,
			generic: "teamInvitations",
			options: { team: "Crew", show: ["title"] },
		},
		Join: { ...ofTeam, generic: "teamJoin", options: { team: "Crew" } },
		Revoke: { generic: "delete", repository: "TeamInvitations" },
	});
	Object.assign(spec.commands.Crews.useCases, {
		invite: "Invite",
		mine: "Mine",
		join: "Join",
		revoke: "Revoke",
	});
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

	const warned = (spec: Any) =>
		specWarnings(spec, {}, { stages }).map(
			({ code, path }) => `${code}@${path.join(".")}`,
		);
	const inTeam = (scopes: string[]) => ({
		...access,
		scopes,
		tenant: { context: "workspaceId" },
	});

	test("the message names keys of the team and of who invites (#643)", () => {
		const saying = (subject: string, text = "{link}") =>
			validateSpec(
				invited((c) => {
					c.properties = { ...c.properties, Site: { base: "url" } };
					const [tenant] = Object.keys(c.entities).filter(
						(name) => c.repositories.Workspaces.entity === name,
					);
					Object.assign(c.entities[tenant as string].fields, {
						page: "url?",
						site: "Site?",
					});
					Object.assign(c.useCases.SendInvite.options, { subject, text });
				}),
				{},
				{ stages },
			).map(({ path, message }) => [path.at(-1), message]);
		expect(saying("{inviter.email} invites you to {team.title}")).toEqual([]);
		for (const [subject, why] of [
			["{link}", "secret"],
			["{team.name}", "not a key"],
			["{inviter.provenEmail}", "sensitive"],
			["{team.page}", "a URL"],
			["{team.site}", "a URL"],
			["{tenant.title}", "none of"],
		] as const) {
			const [[key, message] = []] = saying(subject);
			expect(key).toBe("subject");
			expect(message).toContain(why);
		}
	});

	test("SEC-93: teamInvitations needs its invitations in pages", () => {
		const without = invited((c) => {
			c.repositories.Invitations.actions =
				c.repositories.Invitations.actions.filter(
					(action: string) => action !== "findCursor",
				);
		});
		expect(
			validateSpec(without, {}, { stages }).some(({ message }) =>
				message.includes('needs the action "findCursor"'),
			),
		).toBe(true);
		const derived = invited((c) => {
			delete c.repositories.Invitations.actions;
		});
		expect(codes(derived)).toEqual([]);
	});

	test("SEC-91: restore is refused over the keys of a team", () => {
		const spec = keyed();
		const [name, repository] = Object.entries<Any>(spec.repositories).find(
			([, { entity }]) => spec.entities[entity].plugins?.includes("apiKey"),
		) as [string, Any];
		spec.repositories.OldKeys = {
			...repository,
			deletion: "soft",
			actions: ["restore", "exists"],
		};
		expect(name).toBeDefined();
		spec.useCases.Back = { generic: "restore", repository: "OldKeys" };
		expect(
			validateSpec(spec).some(
				({ path, message }) =>
					path[1] === "Back" && message.includes("never works again"),
			),
		).toBe(true);
	});

	test("SEC-95: a relation to a member names the repository of one team", () => {
		const over = (relation: string) => {
			const spec = structuredClone(site) as Any;
			spec.entities.Task = {
				fields: { workspaceId: "string", about: "Member" },
			};
			spec.repositories.Members.actions.push("findById");
			spec.repositories.OneTeam = {
				entity: "Member",
				actions: ["findById"],
				scope: { key: "teamId", context: "workspaceId" },
			};
			spec.repositories.Tasks = {
				entity: "Task",
				actions: ["create"],
				relations: [relation],
				scope: { key: "workspaceId", context: "workspaceId" },
			};
			spec.useCases.MakeTask = { generic: "create", repository: "Tasks" };
			return validateSpec(spec).map(({ message }) => message);
		};
		expect(over("OneTeam")).toEqual([]);
		expect(over("Members").join()).toContain("gives the rows of every team");
	});

	test("a scope that no role has is warned of, with the nearest (#643)", () => {
		const spec = served((c) => {
			const [key] = Object.entries<Any>(c.useCases).find(
				([, { generic }]) => generic === "apiKeyCreate",
			) as [string, Any];
			c.useCases[key].options.scopes = ["entries:raed"];
			c.useCases[key].access = inTeam(["crew:mange", "platform"]);
		});
		const found = specWarnings(spec, {}, { stages }).filter(
			({ code }) => code === "team_scope_without_role",
		);
		expect(found.map(({ path }) => path.slice(2).join("."))).toEqual([
			"access.scopes.0",
			"access.scopes.1",
			"options.scopes.0",
		]);
		expect(found[0]?.message).toContain('Did you mean "crew:manage"?');
		expect(found[1]?.message).not.toContain("Did you mean");
		expect(found[2]?.message).toContain('Did you mean "entries:read"?');
	});

	test("a sink that gives no member their scopes is warned of (#643)", () => {
		const asking = (change: (auth: Any) => void) =>
			served((c) => {
				const [key] = Object.entries<Any>(c.useCases).find(
					([, { generic }]) => generic === "apiKeyCreate",
				) as [string, Any];
				c.useCases[key].access = inTeam(["crew:manage"]);
				change(c.outputs.Api.pipe[0].options.auth);
			});
		const code = "team_roles_not_read@outputs.Api.pipe.0.options.auth";
		expect(warned(asking(() => {}))).not.toContain(code);
		expect(warned(asking((auth) => delete auth.team))).toContain(code);
		expect(
			warned(
				asking((auth) => {
					delete auth.team;
					auth.jwt.tenants = "teams";
				}),
			),
		).not.toContain(code);
	});

	test("a header may name the team where the use case reads the member (#643)", () => {
		const spec = invited((c) => {
			c.outputs = {
				Api: {
					commands: ["Crews"],
					pipe: [
						{
							sink: "hono",
							options: {
								auth: structuredClone(auth),
								context: { headers: { workspaceId: "x-workspace" } },
							},
						},
					],
				},
			};
		});
		// `delete` over the invitations of the team checks nobody by itself.
		expect(
			warned(spec).filter((item) => item.startsWith("tenant_from_header")),
		).toEqual(["tenant_from_header@commands.Crews.useCases.revoke"]);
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

describe("invitations", () => {
	const crewAt = "teams.Crew";
	const options = "invalid_generic_option@useCases";
	test("the fixture is valid and fits the schema (#643)", () => {
		expect(codes(invited())).toEqual([]);
		expect(Value.Check(specSchema, invited())).toBe(true);
	});

	const table: [string, (copy: Any) => void, string | string[]][] = [
		[
			"no invitations",
			(c) => {
				delete c.teams.Crew.invitations;
				delete c.teams.Crew.verified;
			},
			["Invite", "SendInvite", "Mine", "Join"].map(
				(name) => `${options}.${name}.options.team`,
			),
		],
		[
			"invitations without the plugin",
			(c) => delete c.entities.Invitation.plugins,
			[
				"unknown_scope_key@repositories.TeamInvitations.scope.key",
				`invalid_team@${crewAt}.invitations`,
			],
		],
		[
			"invitations with a scope",
			(c) =>
				(c.repositories.Invitations.scope = {
					key: "teamId",
					context: "workspaceId",
				}),
			`invalid_team@${crewAt}.invitations`,
		],
		[
			"invitations that are not versioned",
			(c) => delete c.entities.Invitation.versioned,
			`invalid_team@${crewAt}.invitations`,
		],
		[
			"a proven email that an answer shows",
			(c) => delete c.entities.Person.sensitive,
			`invalid_team@${crewAt}.verified`,
		],
		[
			"a list with no proven email",
			(c) => delete c.teams.Crew.verified,
			`${options}.Mine.options.team`,
		],
		[
			"accounts that share an email",
			(c) => delete c.entities.Person.unique,
			[`${options}.Mine.options.team`, `${options}.Join.options.team`],
		],
		[
			"a life past 30 days",
			(c) => (c.useCases.Invite.options.expiresIn = 3_000_000),
			`${options}.Invite.options.expiresIn`,
		],
		[
			"a job that sends nothing",
			(c) => (c.useCases.Invite.options.job = "nope"),
			`${options}.Invite.options.job`,
		],
		[
			"a page over http",
			(c) => (c.useCases.SendInvite.options.url = "http://app.example/join"),
			`${options}.SendInvite.options.url`,
		],
		[
			"a service that is not there",
			(c) => (c.useCases.SendInvite.options.mail = "post"),
			`${options}.SendInvite.options.mail`,
		],
		[
			"a key of the team that is sensitive",
			(c) => (c.entities.Workspace.sensitive = ["title"]),
			`${options}.Mine.options.show`,
		],
		[
			"a key the team lacks",
			(c) => (c.useCases.Mine.options.show = ["titel"]),
			`${options}.Mine.options.show`,
		],
		[
			"a sensitive key of a plugin of the team",
			(c) => {
				c.entities.Workspace.plugins = ["authenticatable"];
				c.useCases.Mine.options.show = ["title", "password"];
			},
			`${options}.Mine.options.show`,
		],
		[
			"two teams over one entity of invitations, by another repository",
			(c) => {
				c.entities.Guest = { ...c.entities.Member };
				c.repositories.Guests = { ...c.repositories.Members, entity: "Guest" };
				c.repositories.Letters = { ...c.repositories.Invitations };
				c.teams.Visitors = {
					...c.teams.Crew,
					members: "Guests",
					invitations: "Letters",
				};
				delete c.teams.Visitors.keys;
			},
			"invalid_team@teams.Visitors.invitations",
		],
		[
			"the job of another team",
			(c) => {
				c.entities.Guest = { ...c.entities.Member };
				c.entities.Letter = { ...c.entities.Invitation };
				c.repositories.Guests = { ...c.repositories.Members, entity: "Guest" };
				c.repositories.Letters = {
					...c.repositories.Invitations,
					entity: "Letter",
				};
				c.teams.Visitors = {
					...c.teams.Crew,
					members: "Guests",
					invitations: "Letters",
				};
				delete c.teams.Visitors.keys;
				c.useCases.SendInvite.options.team = "Visitors";
			},
			`${options}.Invite.options.job`,
		],
		[
			"a link that a get accepts",
			(c) => (c.useCases.Join.route = { method: "get", path: "/join" }),
			`${options}.Join.options`,
		],
		[
			"a scope in a team one is not in",
			(c) =>
				(c.useCases.Join.access = {
					...access,
					scopes: ["entries:read"],
					tenant: { context: "workspaceId" },
				}),
			"invalid_access@useCases.Join.access.tenant",
		],
		[
			"an invitation made by its input",
			(c) => (c.useCases.Revoke.generic = "create"),
			[
				"generic_requires_action@useCases.Revoke.repository",
				`${options}.Revoke.options`,
			],
		],
		[
			"one revoked in any team",
			(c) => (c.useCases.Revoke.repository = "Invitations"),
			`${options}.Revoke.options`,
		],
		[
			"a proven email the caller gives",
			(c) => (c.useCases.SignUp = { generic: "create", repository: "People" }),
			`${options}.SignUp.options.omit`,
		],
	];
	for (const [name, change, expected] of table) {
		test(`refuses ${name} (#643)`, () => {
			const found = codes(invited(change));
			expect([...found].sort()).toEqual([expected].flat().sort());
		});
	}

	test("a team that extends another cannot take its invitations (#643)", () => {
		const base = invited();
		const own = {
			version: 1,
			name: "own",
			output: { dir: "src/own" },
			extends: ["./base.json"],
			entities: { Guest: { ...base.entities.Member } },
			repositories: {
				Guests: { ...base.repositories.Members, entity: "Guest" },
			},
			teams: { Visitors: { ...base.teams.Crew, members: "Guests" } },
		};
		const found = validateSpec(own, {
			"./base.json": { spec: base, extends: {} },
		} as Any);
		expect(found.map(({ path }) => path.join("."))).toContain(
			"teams.Visitors.invitations",
		);
	});

	test("an invitation with no limits is warned of (#643)", () => {
		const warned = (spec: Any) => specWarnings(spec).map(({ code }) => code);
		expect(warned(invited())).toEqual([]);
		expect(warned(invited((c) => delete c.useCases.Invite.limits))).toEqual([
			"team_invite_without_limits",
		]);
	});

	test("the actions they need are derived (#643)", () => {
		const { spec } = deriveSpec(
			invited((c) => {
				delete c.repositories.Workspaces.actions;
				delete c.repositories.Invitations.actions;
			}),
		);
		const { Workspaces, Invitations } = (spec as Any).repositories;
		expect(Workspaces.actions).toContain("findMany");
		expect(Invitations.actions).toEqual(
			expect.arrayContaining([
				"findById",
				"findMany",
				"create",
				"update",
				"delete",
			]),
		);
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
	const whole: Spec = invited();
	const files = generate(whole);
	const dir = await makeProject(files, {
		"src/domain/mail.ts": `export const outbox: { text: string }[] = [];
export const mail = () => ({
	send: async (message: { text: string }) => {
		outbox.push(message);
	},
});
`,
	});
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

	const owner = { workspaceId: item.id, userId: bia.id };
	const { item: invitation } = await App.commands.Crews.run(
		"invite",
		{ email: "ana@example.com", role: "reader" },
		{ context: owner },
	);
	await App.deliveries.drain();
	const { outbox } = (await import(join(dir, "src/domain/mail.ts"))) as Any;
	const [, token] = outbox[0].text.match(/#token=(\S+)/);
	expect(token).toStartWith(invitation.id);
	const joined = await App.commands.Crews.run(
		"join",
		{ token },
		{ context: { userId: ana.id } },
	);
	expect(joined.item.role).toBe("reader");

	const canonical = (spec: Spec) => compactSpec(normalizeSpec(spec));
	expect(
		canonical(
			extractSpec(App, { imports: { "services.mail": "./mail.ts#mail" } }),
		),
	).toEqual(canonical(whole));
}, 180_000);

test("the members are read with their emails, and without the internal key (#643)", async () => {
	const page = await Bun.file(
		join(import.meta.dir, "../../../docs/teams.md"),
	).text();
	const [, block] = page
		.slice(page.indexOf("**The names of the members.**"))
		.split(/```(?:json afora:partial)?\n/) as [string, string];
	const shown = JSON.parse(block);
	const spec = invited((c) => {
		c.repositories.Users = { entity: "Person" };
		c.repositories.TeamMembers = {
			entity: "Member",
			scope: { key: "teamId", context: "workspaceId" },
		};
		c.views = JSON.parse(
			JSON.stringify(shown.views).replaceAll('"User"', '"Person"'),
		);
		Object.assign(c.useCases, shown.useCases);
		c.commands.Rosters = { useCases: { list: "ListPeople" } };
	});
	const dir = await makeProject(generate(spec), {
		"src/domain/mail.ts":
			"export const mail = () => ({ send: async () => undefined });\n",
	});
	projects.push(dir);
	const { App } = (await import(join(dir, "src/domain/index.ts"))) as Any;
	const { People, Members } = App.repositories;
	const ana = await People.create({ email: "ana@example.com" });
	const bia = await People.create({ email: "bia@example.com" });
	const { item } = await App.commands.Crews.run(
		"open",
		{ title: "Docs" },
		{ context: { userId: ana.id } },
	);
	await Members.create({ teamId: "other", memberId: bia.id, role: "reader" });
	const found = await App.commands.Rosters.run(
		"list",
		{},
		{ context: { workspaceId: item.id } },
	);
	expect(JSON.parse(JSON.stringify(found))).toEqual({
		members: [{ memberId: ana.id, role: "boss" }],
		accounts: [{ id: ana.id, email: "ana@example.com" }],
	});
}, 60_000);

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
