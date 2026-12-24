import { apiKeysIssue, apiKeysOf } from "../auth/api-key";
import { HEADER_NAME } from "../use-case/route";
import { InvalidOutputStage } from "./exceptions";
import type { OpenAPIDocument, OpenAPISecurityScheme } from "./openapi-sink";
import type {
	Authenticator,
	CompileRoutesSettings,
	HttpOptions,
} from "./types/http.interface";
import type { StageContext } from "./types/output.interface";

type Obj = Readonly<Record<string, unknown>>;
type Auth = NonNullable<HttpOptions["auth"]>;

const AUTHORIZATION = "authorization";

const isObject = (value: unknown): value is Obj =>
	typeof value === "object" && value !== null && !Array.isArray(value);

/** Why `auth.apiKey` of the options `where` is not valid, if so. */
export function apiKeyOptionIssue(
	given: unknown,
	where: string,
): string | undefined {
	const named = (value: unknown) =>
		typeof value === "string" && value.trim() !== "";
	if (
		!isObject(given) ||
		Object.keys(given).some(
			(key) => !["repository", "header", "tenant"].includes(key),
		) ||
		!named(given.repository) ||
		(given.tenant !== undefined && !named(given.tenant))
	) {
		return `Expected ${where} to be { repository, header?, tenant? }: the name of the repository of the keys, the header that brings one, and the key of the entity that holds its tenant.`;
	}
	const { header } = given;
	if (
		header !== undefined &&
		(typeof header !== "string" || !HEADER_NAME.test(header))
	) {
		return `Expected ${where}.header to be the name of a header.`;
	}
	return undefined;
}

/** The repository `name`, of the hooks of the sink or of the application that serves the output. */
export function namedRepository(
	name: string,
	context: StageContext,
	settings: CompileRoutesSettings,
): unknown {
	for (const among of [settings.repositories, context.repositories]) {
		if (among && Object.hasOwn(among, name) && among[name] !== undefined) {
			return among[name];
		}
	}
	return undefined;
}

/**
 * The authenticator of `auth.apiKey`: a credential with the form of an API
 * key is read as one, and any other goes to `tokens`, that of `auth.jwt`.
 */
export function apiKeyAuthenticatorOf(
	{ repository: name, header, tenant }: NonNullable<Auth["apiKey"]>,
	tokens: Authenticator | undefined,
	context: StageContext,
	settings: CompileRoutesSettings,
): Authenticator {
	const where = `${settings.source}.auth.apiKey.repository "${name}"`;
	const invalid = (reason: string) =>
		new InvalidOutputStage({
			source: settings.source,
			details: { reason: `${where} ${reason}.` },
		});
	const repository = namedRepository(name, context, settings);
	if (repository === undefined) {
		throw invalid(
			"names no repository: register it under that name in the application that serves the output, or give it in the repositories of the hooks of the sink",
		);
	}
	const options = {
		repository: repository as object,
		...(tenant === undefined ? {} : { tenant }),
	};
	const issue = apiKeysIssue(options, [
		...Object.values(settings.repositories ?? {}),
		...Object.values(context.repositories ?? {}),
	]);
	if (issue !== undefined) throw invalid(issue);
	return apiKeysOf(options).authenticator({
		...(header === undefined ? {} : { header }),
		...(tokens === undefined ? {} : { otherwise: tokens }),
	});
}

/** The security schemes of the document that `auth` gives: any one of them is enough. */
export function schemesOfAuth({
	jwt,
	apiKey,
}: Auth): Readonly<Record<string, OpenAPISecurityScheme>> {
	const schemes: Record<string, OpenAPISecurityScheme> = {};
	const headerOf = (given: { readonly header?: string }) =>
		(given.header ?? AUTHORIZATION).toLowerCase();
	if (jwt) {
		const { header, cookie } = jwt;
		if (cookie !== undefined && header === undefined) {
			schemes.session = { type: "apiKey", in: "cookie", name: cookie };
		} else if (header !== undefined && headerOf(jwt) !== AUTHORIZATION) {
			schemes.token = { type: "apiKey", in: "header", name: header };
		} else {
			schemes.bearer = {
				type: "http",
				scheme: "bearer",
				bearerFormat: "JWT",
			};
		}
	}
	if (!apiKey) return schemes;
	const { header } = apiKey;
	if (header !== undefined && headerOf(apiKey) !== AUTHORIZATION) {
		if (!schemes.token || headerOf(jwt ?? {}) !== headerOf(apiKey)) {
			schemes.apiKey = { type: "apiKey", in: "header", name: header };
		}
	} else {
		// One header brings both: one scheme, with no format of its own.
		schemes.bearer = {
			type: "http",
			scheme: "bearer",
			description: jwt
				? "An access token (a JSON Web Token) or an API key."
				: "An API key.",
		};
	}
	return schemes;
}

/**
 * `document`, built with the scheme `first`, where each operation that asks
 * for it takes any other of `schemes` in its place.
 */
export function withAlternatives(
	document: OpenAPIDocument,
	first: string,
	schemes: Readonly<Record<string, OpenAPISecurityScheme>>,
): OpenAPIDocument {
	const others = Object.keys(schemes).filter((name) => name !== first);
	if (others.length === 0) return document;
	const operationWith = (operation: unknown): unknown => {
		const security = isObject(operation) ? operation.security : undefined;
		const asked = Array.isArray(security)
			? (security[0] as Obj | undefined)?.[first]
			: undefined;
		return asked === undefined
			? operation
			: {
					...(operation as Obj),
					security: [
						...(security as readonly unknown[]),
						...others.map((name) => ({ [name]: asked })),
					],
				};
	};
	const mapped = (
		value: unknown,
		change: (entry: unknown) => unknown,
	): unknown =>
		isObject(value)
			? Object.fromEntries(
					Object.entries(value).map(([key, entry]) => [key, change(entry)]),
				)
			: value;
	return {
		...document,
		paths: mapped(document.paths, (path) => mapped(path, operationWith)),
		components: { ...document.components, securitySchemes: schemes },
	} as OpenAPIDocument;
}
