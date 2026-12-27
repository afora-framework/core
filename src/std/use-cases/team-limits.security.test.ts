import { expect, test } from "bun:test";
import { apiKeysOf, limitsTeam, teamOf } from "../../experimental";
import {
	blueprintOf,
	commandOf,
	entityOf,
	inMemoryProvider,
	outputOf,
	recordOf,
	recordPluginOf,
	repositoryOf,
	StdUseCases,
} from "../../index";

// A prefix of its own: which scopes a team keeps for its row is known in the whole process.
class TierRecord extends recordOf(
	blueprintOf((ctx) => ({ tiers: ctx.list.string })),
) {}
const Tiered = limitsTeam(recordPluginOf("tiered", TierRecord), {
	scopes: {
		prefix: "tier:",
		of: ({ tiers }) => [...tiers].map((name) => `tier:${name}`),
	},
});

class Workspace extends entityOf(
	blueprintOf(() => ({})),
	{ name: "Workspace", plugins: [Tiered] },
) {}
class Person extends entityOf(
	blueprintOf((ctx) => ({ email: ctx.email })),
	{ name: "Person", unique: ["email"] },
) {}
class Member extends entityOf(
	blueprintOf(() => ({})),
	{ name: "Member", versioned: true, plugins: (ctx) => [ctx.teamMember] },
) {}
class Key extends entityOf(
	blueprintOf((ctx) => ({ workspaceId: ctx.string })),
	{ name: "Key", versioned: true, plugins: (ctx) => [ctx.apiKey] },
) {}

test("a scope that only the row of a team gives is never one of an API key (SEC-127)", async () => {
	const provider = inMemoryProvider();
	const Keys = repositoryOf({
		entity: Key,
		actions: ["findById", "create"],
		scope: { key: "workspaceId", context: "workspaceId" },
		provider,
	});
	const AllKeys = repositoryOf({
		entity: Key,
		actions: ["findById"],
		provider,
	});
	const commandWith = (name: string, ...scopes: string[]) =>
		commandOf({
			name,
			useCases: {
				make: StdUseCases.context.apiKeyCreate(Keys, {
					scopes: ["posts:read", ...scopes],
					access: {
						scopes: ["keys:manage"],
						tenant: { context: "workspaceId" },
					},
				}),
			},
		});
	const [operation] = outputOf({
		name: "Api",
		commands: [commandWith("Before", "tier:export")],
	}).operations;
	const make = (scopes: readonly string[]) =>
		operation?.invoke(
			{ scopes },
			{
				context: { workspaceId: "w1" },
				principal: {
					subject: "ana",
					scopes: [],
					tenants: { w1: ["keys:manage", "tier:export", "posts:read"] },
				},
			},
		) as Promise<{ readonly key: string }>;
	const scopesOf = async (key: string) =>
		(
			await apiKeysOf({
				repository: AllKeys,
				tenant: "workspaceId",
			}).verify(key)
		).tenants?.w1;

	// No team keeps the scope yet.
	const { key } = await make(["tier:export", "posts:read"]);
	expect(await scopesOf(key)).toEqual(["tier:export", "posts:read"]);

	teamOf({
		name: "Tiers",
		teams: repositoryOf({
			entity: Workspace,
			actions: ["findById", "create", "update"],
		}),
		members: repositoryOf({
			entity: Member,
			actions: ["findMany", "count", "create", "update", "delete"],
		}),
		accounts: repositoryOf({ entity: Person, actions: ["findById"] }),
		context: "workspaceId",
		roles: { boss: ["keys:manage", "crew:manage"] },
		owner: "boss",
		manage: "crew:manage",
	});

	// One stored before keeps the others.
	expect(await scopesOf(key)).toEqual(["posts:read"]);
	await expect(make(["tier:export"])).rejects.toMatchObject({
		name: "Forbidden",
		details: { reason: "scope", scopes: ["tier:export"] },
	});
	expect(await scopesOf((await make(["posts:read"])).key)).toEqual([
		"posts:read",
	]);
	expect(() => commandWith("After", "tier:reports")).toThrow(
		"only the row of a team gives",
	);
});
