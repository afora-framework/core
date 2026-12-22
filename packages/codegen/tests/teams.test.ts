import { afterAll, describe, expect, test } from "bun:test";
import { join } from "node:path";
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

const edit = (change: (copy: Any) => void): Any => {
	const copy = structuredClone(site);
	change(copy);
	return copy;
};
const codes = (spec: unknown, extended = {}) =>
	validateSpec(spec, extended).map((i) => `${i.code}@${i.path.join(".")}`);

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
			`invalid_team@${team}.members`,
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
	const files = generate(site);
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
	await leave();
	expect(await Members.count()).toBe(1);

	const canonical = (spec: Spec) => compactSpec(normalizeSpec(spec));
	expect(canonical(extractSpec(App))).toEqual(canonical(site));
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
