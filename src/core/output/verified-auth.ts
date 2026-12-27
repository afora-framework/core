import { apiKeyOriginOf } from "../auth/api-key";
import { hasPlugin } from "../record/plugin";
import { inspectRepository } from "../repository/state";
import type { AnyRepository } from "../repository/types/repository.interface";
import { keptIdIn } from "../team/member";
import { isPublicAccess } from "../use-case/access";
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

/** Whether `operation` is only for a caller whose email is proven. */
export const asksVerifiedEmail = ({ access }: OperationDescriptor): boolean =>
	access !== undefined && !isPublicAccess(access) && access.verified === true;

/** Why `auth.verified`, of the options `auth` of `where`, is not valid, if so. */
export function verifiedOptionIssue(
	verified: unknown,
	where: string,
): string | undefined {
	return typeof verified === "object" &&
		verified !== null &&
		Object.keys(verified).join() === "repository" &&
		typeof (verified as { repository?: unknown }).repository === "string" &&
		(verified as { repository: string }).repository.trim() !== ""
		? undefined
		: `Expected ${where}.verified to be { repository }: the name of the repository of the entity the tokens are for, which has the verifiable plugin.`;
}

/**
 * What `auth.verified` does for the callers of a sink: says in
 * `emailVerified` whether the account of the caller has a proven email, as it
 * is stored now, whatever the credentials say. `undefined` without it. Throws
 * `InvalidOutputStage` for a repository that cannot say it, and when nothing
 * does for an operation that asks.
 */
export function verifiedAuthOf(
	operations: readonly OperationDescriptor[],
	options: HttpOptions,
	context: StageContext,
	settings: CompileRoutesSettings,
): ((principal: Principal) => Promise<Principal>) | undefined {
	const { source } = settings;
	const invalid = (reason: string) =>
		new InvalidOutputStage({ source, details: { reason } });
	const name = options.auth?.verified?.repository;
	if (name === undefined) {
		const asks = operations.find(asksVerifiedEmail);
		if (asks === undefined || settings.authenticator) return undefined;
		throw invalid(
			`The access of ${asks.id} is for a caller whose email is verified, and nothing in ${source} says who is: name the repository of the accounts in ${source}.auth.verified, or give an authenticator that says emailVerified in the hooks of the sink.`,
		);
	}
	const at = `${source}.auth.verified.repository "${name}"`;
	const repository = namedRepository(name, context, settings);
	const info = inspectRepository(repository);
	if (info === undefined) {
		throw invalid(
			`${at} names no repository: register it under that name in the application that serves the output, or give it in the repositories of the hooks of the sink.`,
		);
	}
	if (!hasPlugin(info.entity, "verifiable")) {
		throw invalid(
			`${at} is of an entity with no emailVerifiedAt: add the verifiable plugin (plugins: (ctx) => [ctx.authenticatable, ctx.verifiable]).`,
		);
	}
	if (info.scope !== undefined || !info.actions.includes("findById")) {
		throw invalid(
			`${at} must have findById and no scope: it is read before the call has a tenant.`,
		);
	}
	const accounts = repository as {
		findById(id: string | number): Promise<
			| {
					readonly emailVerifiedAt?: unknown;
					readonly deletedAt?: unknown;
			  }
			| undefined
		>;
	};
	return async (principal) => {
		// A key says which application calls, and no person has its email.
		if (apiKeyOriginOf(principal) !== undefined) return principal;
		const id = keptIdIn(
			repository as unknown as AnyRepository,
			principal.subject,
			source,
		);
		const account = id === undefined ? undefined : await accounts.findById(id);
		return {
			...principal,
			emailVerified:
				(account?.emailVerifiedAt ?? undefined) !== undefined &&
				(account?.deletedAt ?? undefined) === undefined,
		};
	};
}
