import { InvalidRepositoryDeclaration } from "../repository/exceptions";
import { findState } from "../repository/state";
import type { AnyRepository } from "../repository/types/repository.interface";
import { type ExecutionScope, ScopeKey } from "../use-case/scope";

const MAX_NAME = 200;

/**
 * `repository`, one with `audit: true` that an application bound
 * (`app.repositories.<key>`), for a script or a console: the entries of what
 * is written through it say `name`, beside the actor `system`. A use case
 * tells who called it, and needs none.
 *
 * @experimental
 */
export function auditedAs<Repository extends AnyRepository>(
	repository: Repository,
	name: string,
): Repository {
	const state = findState(repository);
	const invalid = (reason: string): never => {
		throw new InvalidRepositoryDeclaration({
			source: state?.name ?? "auditedAs",
			details: { reason },
		});
	};
	if (state?.audit !== "writes") {
		invalid(
			"auditedAs takes a repository with audit: true, as app.repositories gives it.",
		);
	}
	if (
		typeof name !== "string" ||
		name.trim() === "" ||
		name.length > MAX_NAME
	) {
		invalid(
			`auditedAs takes the name the entries say, a text of 1 to ${MAX_NAME} characters.`,
		);
	}
	const scope: ExecutionScope = {
		providers: new Map(),
		audit: { name },
	};
	return Object.create(repository, { [ScopeKey]: { value: scope } });
}
