import type { JsonValue } from "../../json";

/**
 * Who is calling: what an authenticator made of the credentials of a request.
 * `subject` identifies the caller (a user id), `scopes` is what it may do
 * everywhere and `tenants` what it may do in each tenant.
 */
export interface Principal {
	readonly subject: string;
	readonly scopes: readonly string[];
	/**
	 * The scopes held in each tenant, by the value the repositories of that
	 * tenant are scoped by: `{ "<project id>": ["entries:write"] }`. Read by
	 * an `access` with `tenant`.
	 */
	readonly tenants?: Readonly<Record<string, readonly string[]>>;
	/**
	 * Whether the caller proved to have the email of their account, read by an
	 * `access` with `verified`. Only `true` counts. `auth.verified` of an HTTP
	 * sink reads it from the store; an authenticator written by hand says it.
	 * Experimental.
	 */
	readonly emailVerified?: boolean;
	/**
	 * Whether the caller signed in with a second factor, read by an `access`
	 * with `secondFactor`. Only `true` counts. A token of `jwtOf` says it; an
	 * authenticator written by hand says it itself. Experimental.
	 */
	readonly secondFactor?: boolean;
	/** Anything else the credentials say (a tenant, a role). */
	readonly claims?: Readonly<Record<string, JsonValue>>;
}

/** A value of the principal: its subject, its scopes or one of its claims. */
type PrincipalValue = "subject" | "scopes" | `claims.${string}`;

/**
 * Who may call a use case, as data: declared with the `access` setting of
 * `useCaseOf` or with `@Access`, and enforced by every output before the use
 * case runs. `{ public: true }` lets anyone in. Any other declaration needs
 * an authenticated caller (`{}` asks for nothing more), and may add:
 *
 * - `scopes`: the caller has all of them;
 * - `owner`: the input key `input` equals the subject of the caller, or its
 *   claim `claim`;
 * - `context`: keys of the context of the call filled from the caller, over
 *   whatever the request sent;
 * - `tenant`: the `scopes` may be held in the tenant the context key
 *   `tenant.context` names in the call, or everywhere. A call that names no
 *   tenant is refused. Needs `scopes`;
 * - `verified`: the caller proved to have the email of their account, else a
 *   403 `EmailNotVerified`. Experimental.
 * - `secondFactor`: the caller signed in with a second factor, else a 403
 *   `SecondFactorRequired`. An API key has none. Experimental.
 */
export type AccessDeclaration =
	| {
			readonly public: true;
			/** As `flag` of the other form. @experimental */
			readonly flag?: string;
	  }
	| {
			readonly public?: false;
			/**
			 * A boolean flag of the application that must be on for the caller: off
			 * is a 403, a provider of flags that fails a 503. It adds to the rest.
			 *
			 * @experimental
			 */
			readonly flag?: string;
			readonly scopes?: readonly string[];
			readonly owner?: { readonly input: string; readonly claim?: string };
			readonly context?: { readonly [contextKey: string]: PrincipalValue };
			readonly tenant?: { readonly context: string };
			readonly verified?: true;
			readonly secondFactor?: true;
	  };
