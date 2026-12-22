/**
 * The `token` of the standard `login` and `refresh`: whether it issues a
 * refresh token. `refresh` always answers a new one, so without
 * `token.refresh` there is nothing to declare it with.
 */
import type { Decl, Scope } from "./scope";
import { isObject } from "./spec/field";
import type { SpecIssue } from "./spec/types";

/** Whether `options.token` says how long a refresh token lives. */
const issuesRefresh = (options: Record<string, unknown> | undefined): boolean =>
	isObject(options?.token) && isObject(options.token.refresh);

/** Tells `invalid` about a `refresh` whose token has no `refresh`. */
export function checkRefreshToken(
	options: Record<string, unknown> | undefined,
	invalid: (key: string, message: string) => void,
): void {
	if (issuesRefresh(options)) return;
	invalid(
		"token",
		'"refresh" needs "token.refresh", the life of the refresh token it answers: "token": { "secret": { "env": "JWT_SECRET" }, "refresh": { "expiresIn": 604800 } }, the same token its "login" has.',
	);
}

/** The entity of the repository a standard use case is made for. */
function entityOf(useCase: Decl, scope: Scope): Decl | undefined {
	const repository = scope.decls.get(String(useCase.spec.repository));
	return repository?.kind === "repository"
		? scope.decls.get(String(repository.spec.entity))
		: undefined;
}

/**
 * `login_without_refresh_token`: a `login` of this spec whose `token` has no
 * `refresh`, while a `refresh` of the same entity, its own or inherited,
 * exists. Such a login answers no refresh token to exchange.
 */
export function loginsWithoutRefresh(scope: Scope): SpecIssue[] {
	const generics = (name: string): Decl[] =>
		[...scope.decls.values()].filter(
			(decl) => decl.kind === "useCase" && decl.spec.generic === name,
		);
	const refreshes = generics("refresh");
	const warnings: SpecIssue[] = [];
	for (const login of generics("login")) {
		const { options } = login.spec;
		if (login.via !== undefined || !isObject(options)) continue;
		if (!isObject(options.token) || issuesRefresh(options)) continue;
		const entity = entityOf(login, scope);
		if (entity === undefined) continue;
		const refresh = refreshes.find((decl) => entityOf(decl, scope) === entity);
		if (refresh === undefined) continue;
		warnings.push({
			path: ["useCases", login.name, "options", "token"],
			code: "login_without_refresh_token",
			message: `"${login.name}" answers no refresh token, since its "token" has no "refresh", so "${refresh.name}" has nothing of it to exchange. Give both the same "token", with "refresh": { "expiresIn": 604800 } (in seconds).`,
		});
	}
	return warnings;
}
