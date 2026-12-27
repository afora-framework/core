import { apiKeyOriginOf } from "../auth/api-key";
import {
	inspectRepository,
	repositoryDeclarationOf,
} from "../repository/state";
import { tenantPrefixesOf, tenantScopesOf } from "../team/limits";
import {
	accountIdOf,
	findMember,
	type StoredMember,
	teamIdOf,
} from "../team/member";
import { scopesOfRole, teamOfMembers } from "../team/registry";
import { isPublicAccess } from "../use-case/access";
import type { TenantScopesReader } from "../use-case/scope";
import type { Principal } from "../use-case/types/access.interface";
import { namedRepository } from "./api-key-auth";
import { InvalidOutputStage } from "./exceptions";
import type {
	CompileRoutesSettings,
	HttpOptions,
} from "./types/http.interface";
import type {
	OperationDescriptor,
	StageContext,
} from "./types/output.interface";

type Obj = Readonly<Record<string, unknown>>;

/** Why `auth.team`, among the options `auth` of `where`, is not valid, if so. */
export function teamOptionIssue(auth: Obj, where: string): string | undefined {
	const { team, jwt } = auth as { readonly team?: Obj; readonly jwt?: Obj };
	if (
		typeof team !== "object" ||
		team === null ||
		Object.keys(team).join() !== "repository" ||
		typeof team.repository !== "string" ||
		team.repository.trim() === ""
	) {
		return `Expected ${where}.team to be { repository }: the name of the repository given as members to a teamOf.`;
	}
	return jwt?.tenants === undefined
		? undefined
		: `${where}.team reads the scopes of the caller in a tenant from the store, and ${where}.jwt.tenants from the token: give one of them.`;
}

/**
 * What `auth.team` does for the callers of a sink: `undefined` without it.
 * Throws `InvalidOutputStage` for a repository that is not the members of a
 * team, and for an operation whose tenant is not the team.
 */
export function teamAuthOf(
	operations: readonly OperationDescriptor[],
	options: HttpOptions,
	context: StageContext,
	settings: CompileRoutesSettings,
	authenticates: boolean,
):
	| {
			/** `principal` with no scope in any tenant, unless it is a key, whose own say where it counts. */
			readonly strip: (principal: Principal) => Principal;
			readonly read: TenantScopesReader;
	  }
	| undefined {
	const name = options.auth?.team?.repository;
	if (name === undefined) return undefined;
	const invalid = (reason: string) =>
		new InvalidOutputStage({
			source: settings.source,
			details: { reason: `${settings.source}.auth.team${reason}.` },
		});
	if (!authenticates) {
		throw invalid(
			" says what a caller may do, and nothing says who calls: add auth.jwt, or an authenticator in the hooks of the sink",
		);
	}
	const repository = namedRepository(name, context, settings);
	const info = inspectRepository(repository);
	const team = info && teamOfMembers(info.entity);
	const at = `.repository "${name}"`;
	if (info === undefined) {
		throw invalid(
			`${at} names no repository: register it under that name in the application that serves the output, or give it in the repositories of the hooks of the sink`,
		);
	}
	if (team === undefined) {
		throw invalid(
			`${at} is of no team: declare one with teamOf, and give it as members`,
		);
	}
	if (info.scope !== undefined || !info.actions.includes("findMany")) {
		throw invalid(
			`${at} must have findMany and no scope, since it is read to know whether the caller is in the tenant: name the one given as members to teamOf`,
		);
	}
	for (const { id, access } of operations) {
		if (access === undefined || isPublicAccess(access)) continue;
		const tenant = access.tenant?.context;
		if (tenant !== undefined && tenant !== team.context) {
			throw invalid(
				` reads who is in "${team.context}", and the access of ${id} asks for the scopes in "${tenant}"`,
			);
		}
	}
	const members = repository as {
		findMany(query: object): Promise<readonly StoredMember[]>;
	};
	const declared = repositoryDeclarationOf(team.teams);
	const teams = [settings.repositories, context.repositories]
		.flatMap((among) => Object.values(among ?? {}))
		.find((given) => repositoryDeclarationOf(given) === declared) as
		| {
				findById(
					id: string | number,
				): Promise<{ readonly isDeleted: boolean } | undefined>;
		  }
		| undefined;
	if (teams === undefined) {
		throw invalid(
			` also reads the team of the call, and its repository is not among those it is given: register the "teams" of the team "${team.name}" in the application that serves the output, or give it in the repositories of the hooks of the sink`,
		);
	}
	const prefixes = tenantPrefixesOf(team);
	// What only the row of the team gives counts from nowhere else.
	const own = (scopes: readonly string[]): readonly string[] =>
		prefixes.length === 0
			? scopes
			: scopes.filter(
					(scope) => !prefixes.some((prefix) => scope.startsWith(prefix)),
				);
	return {
		strip: (principal) =>
			apiKeyOriginOf(principal) === undefined
				? { ...principal, scopes: own(principal.scopes), tenants: {} }
				: principal,
		read: async (principal, tenant) => {
			if (apiKeyOriginOf(principal) !== undefined) {
				if (prefixes.length === 0) return principal;
				// A key keeps its own scopes, and has those of its team as it is now.
				const name = String(tenant);
				const kept = principal.tenants;
				const held = kept && Object.hasOwn(kept, name) ? kept[name] : undefined;
				const id = teamIdOf(team, tenant, settings.source);
				const found =
					held === undefined || id === undefined
						? undefined
						: await teams.findById(id);
				return {
					...principal,
					scopes: own(principal.scopes),
					tenants:
						held === undefined || found === undefined || found.isDeleted
							? {}
							: { [name]: [...own(held), ...tenantScopesOf(team, found)] },
				};
			}
			const account = accountIdOf(team, principal.subject, settings.source);
			const teamId = teamIdOf(team, tenant, settings.source);
			// Together, so that the second read adds no wait: a team that was
			// deleted, whose members may still be there, gives nobody a scope.
			const [member, held] =
				account === undefined || teamId === undefined
					? []
					: await Promise.all([
							findMember(members, teamId, account),
							teams.findById(teamId),
						]);
			const alive = held !== undefined && !held.isDeleted;
			return {
				...principal,
				tenants:
					member && alive
						? Object.fromEntries([
								[
									String(tenant),
									[
										...scopesOfRole(team, member.role),
										...tenantScopesOf(team, held),
									],
								],
							])
						: {},
			};
		},
	};
}
