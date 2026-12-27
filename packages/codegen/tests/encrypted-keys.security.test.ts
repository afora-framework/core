import { describe, expect, test } from "bun:test";
import { validateSpec } from "../src";

// biome-ignore lint/suspicious/noExplicitAny: specs are edited into invalid ones
type Any = any;

const token = {
	secret: { env: "SESSION_SECRET" },
	versionFrom: "tokenVersion",
	refresh: { expiresIn: 3600 },
};
const owner = { key: "id", context: "userId" };

const base = {
	version: 1,
	name: "accounts",
	output: { dir: "src/domain" },
	provider: "inMemory",
	entities: {
		User: {
			fields: { tokenVersion: "integer" },
			versioned: true,
			plugins: ["authenticatable"],
			change: ["tokenVersion"],
			sensitive: ["tokenVersion"],
		},
		Session: { fields: {}, plugins: ["session"] },
		Identity: { fields: {}, plugins: ["identity"] },
		Workspace: { fields: { title: "string" } },
		Member: { fields: {}, versioned: true, plugins: ["teamMember"] },
		Credential: {
			fields: { workspaceId: "string" },
			versioned: true,
			plugins: ["apiKey"],
		},
	},
	repositories: {
		Users: {
			entity: "User",
			actions: ["findById", "findByEmail", "create", "update", "increment"],
		},
		Sessions: {
			entity: "Session",
			actions: [
				"findById",
				"findMany",
				"findPage",
				"create",
				"increment",
				"delete",
			],
		},
		Identities: {
			entity: "Identity",
			actions: ["findByIdentity", "findMany", "create", "delete"],
		},
		Workspaces: { entity: "Workspace", actions: ["findById"] },
		Members: {
			entity: "Member",
			actions: ["findMany", "count", "create", "update", "delete"],
		},
		Keys: {
			entity: "Credential",
			actions: ["findMany", "update"],
			scope: { key: "workspaceId", context: "workspaceId" },
		},
	},
};

const issuesOf = (edit: (spec: Any) => void) => {
	const spec = structuredClone(base) as Any;
	edit(spec);
	return validateSpec(spec).map(
		({ code, path }) => `${code}@${path.join(".")}`,
	);
};

describe("SEC-126: a spec is refused where the core refuses the declaration", () => {
	const using =
		(
			encrypted: Record<string, string>,
			generic: string,
			options: object,
			repository = "Users",
		) =>
		(spec: Any) => {
			for (const [entity, key] of Object.entries(encrypted)) {
				spec.entities[entity].encrypted = [key];
			}
			spec.useCases = { Use: { generic, repository, options } };
		};

	for (const [what, given, at] of [
		[
			"the subject of the sessions of changePassword",
			[
				{ Session: "subject" },
				"changePassword",
				{ owner, sessions: "Sessions" },
			],
			"options.sessions",
		],
		[
			"the account of the identities of changePassword",
			[
				{ Identity: "userId" },
				"changePassword",
				{ owner, identities: "Identities" },
			],
			"options.identities",
		],
		[
			"the token version of refresh",
			[{ User: "tokenVersion" }, "refresh", { token }],
			"options.token",
		],
		[
			"the generation of the sessions of refresh",
			[
				{ Session: "generation" },
				"refresh",
				{ token: { ...token, versionFrom: undefined }, sessions: "Sessions" },
			],
			"options.sessions",
		],
		[
			"the subject of sessionRevokeAll",
			[
				{ Session: "subject" },
				"sessionRevokeAll",
				{ owner: { key: "subject", context: "userId" } },
				"Sessions",
			],
			"repository",
		],
	] as const) {
		test(`${what} (SEC-126)`, () => {
			const [encrypted, ...rest] = given as unknown as [
				Record<string, string>,
				string,
				object,
				string?,
			];
			expect(issuesOf(using({}, ...rest))).toEqual([]);
			expect(issuesOf(using(encrypted, ...rest))).toContain(
				`invalid_generic_option@useCases.Use.${at}`,
			);
		});
	}

	test("the keys a team matches (SEC-126)", () => {
		const team = (entity?: string, key?: string) => (spec: Any) => {
			if (entity !== undefined) spec.entities[entity].encrypted = [key];
			spec.teams = {
				Crew: {
					teams: "Workspaces",
					members: "Members",
					accounts: "Users",
					context: "workspaceId",
					roles: { boss: ["crew:manage"] },
					owner: "boss",
					manage: "crew:manage",
					keys: "Keys",
				},
			};
		};
		expect(issuesOf(team())).toEqual([]);
		expect(issuesOf(team("Member", "role"))).toEqual([
			"invalid_team@teams.Crew.members",
		]);
		expect(issuesOf(team("Credential", "createdBy"))).toEqual([
			"invalid_team@teams.Crew.keys",
		]);
	});
});

describe("SEC-128: a key that a derived one copies is not encrypted", () => {
	test("in a spec, as the core refuses it (SEC-128)", () => {
		for (const [plugin, key, refused] of [
			["identity", "issuer", true],
			["identity", "subject", true],
			["accountLink", "subject", true],
			["accountLink", "email", false],
			["teamMember", "memberId", true],
			["teamInvitation", "email", true],
			["teamInvitation", "role", false],
		] as const) {
			expect(
				issuesOf((spec) => {
					spec.entities.Row = {
						fields: {},
						versioned: true,
						plugins: [plugin],
						encrypted: [key],
					};
				}),
			).toEqual(refused ? ["invalid_encrypted@entities.Row.encrypted.0"] : []);
		}
	});
});
