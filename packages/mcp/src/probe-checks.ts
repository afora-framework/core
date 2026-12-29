import { type ProjectView, projectViewOfDescription } from "./project-view";
import { isObject, objects, strings } from "./receipt";
import { createIn } from "./step-kind";
import { keepsToCaller } from "./where-guarantees";

/**
 * What `afora_probe` asks of a running application, from what the
 * application says of itself (`App.describe()`): each operation is called
 * with a value its input takes, then in the ways its declaration refuses.
 * It checks what is declared, so an owner nobody declared is not missed here.
 */

type Json = Record<string, unknown>;

/** What a check is about. */
type ProbeKind =
	/** A caller with no valid token, without the scopes or the second factor, is refused. */
	| "access"
	/** What belongs to a caller is not read nor changed by another. */
	| "owner"
	/** A key that is not declared, a missing one and a body that is no JSON are refused. */
	| "input"
	/** A unique key is taken once. */
	| "conflict"
	/** No response shows a sensitive value. */
	| "masked"
	/** An error is a problem+json, and never a 5xx. */
	| "errors"
	/** A limit holds for calls made at once as for calls made one by one. */
	| "limit";

interface ProbeFinding {
	readonly check: ProbeKind;
	readonly operation: string;
	readonly expected: string;
	readonly got: string;
}

export interface ProbeReport {
	readonly failed: readonly ProbeFinding[];
	/** How many checks ran, by kind. */
	readonly ran: Readonly<Partial<Record<ProbeKind, number>>>;
	/** What was not checked, and why. */
	readonly skipped: readonly string[];
}

export interface ProbeTarget {
	/** `App.describe()`. */
	readonly description: unknown;
	/** The handler of each HTTP output. */
	readonly handlers: Readonly<
		Record<string, (request: Request) => Response | Promise<Response>>
	>;
	/** The environment the application reads its secrets from. */
	readonly env: Readonly<Record<string, string | undefined>>;
}

interface Operation {
	readonly id: string;
	readonly output: string;
	readonly method: string;
	readonly path: string;
	readonly useCase: Json;
	readonly input: Json;
	readonly steps: readonly Json[];
	/** `undefined` when anyone may call it. */
	readonly access: Json | undefined;
}

interface Exchange {
	readonly status: number;
	readonly type: string;
	readonly text: string;
	readonly json: unknown;
}

/** Who makes a call: the claims of its token. */
interface Caller {
	readonly subject: string;
	readonly tenant: string;
}

/** Raised for what cannot be probed; its message goes to `skipped`. */
class Unprobed extends Error {}

const BASE = "http://probe.invalid";
const MASK = "********";
const HASH = /\$argon2(id|i|d)\$|\$2[abxy]\$\d\d\$|\$scrypt\$/;
const READS = new Set(["GET", "HEAD", "DELETE"]);
/** What the limit of a parent is set to, and how many calls are made for it. */
const LIMIT = 2;
const RUSH = 4;

const encode = (value: string | Uint8Array) =>
	Buffer.from(value).toString("base64url");

/** An HS256 token of `claims`. */
async function signed(claims: Json, secret: string): Promise<string> {
	const now = Math.floor(Date.now() / 1000);
	const head = encode(JSON.stringify({ alg: "HS256", typ: "JWT" }));
	const body = encode(JSON.stringify({ iat: now, exp: now + 900, ...claims }));
	const key = await crypto.subtle.importKey(
		"raw",
		new TextEncoder().encode(secret),
		{ name: "HMAC", hash: "SHA-256" },
		false,
		["sign"],
	);
	const signature = await crypto.subtle.sign(
		"HMAC",
		key,
		new TextEncoder().encode(`${head}.${body}`),
	);
	return `${head}.${body}.${encode(new Uint8Array(signature))}`;
}

/** A UUID v7 no application made. */
function freshId(): string {
	const hex = Date.now().toString(16).padStart(12, "0");
	const tail = crypto.randomUUID().slice(15);
	return `${hex.slice(0, 8)}-${hex.slice(8)}-7${tail}`;
}

/** Every string in `value`. */
function textsIn(value: unknown): string[] {
	if (typeof value === "string") return [value];
	if (typeof value !== "object" || value === null) return [];
	return Object.values(value).flatMap(textsIn);
}

/** The steps of a use case, those another holds included. */
function stepsIn(value: unknown): Json[] {
	if (Array.isArray(value)) return value.flatMap(stepsIn);
	if (!isObject(value)) return [];
	return [value, ...Object.values(value).flatMap(stepsIn)];
}

/** A value `schema` takes, another for each `n` where it can be; `undefined` when none is found. */
export function sampleOf(schema: Json, n: number): unknown {
	if (schema.const !== undefined) return schema.const;
	if (Array.isArray(schema.enum)) return schema.enum[0];
	if (Array.isArray(schema.anyOf)) {
		return isObject(schema.anyOf[0]) ? sampleOf(schema.anyOf[0], n) : undefined;
	}
	const number = (key: string, fallback: number) =>
		typeof schema[key] === "number" ? schema[key] : fallback;
	switch (schema.type) {
		case "integer":
		case "number":
			return Math.min(
				Math.max(LIMIT, number("minimum", LIMIT)),
				number("maximum", Number.MAX_SAFE_INTEGER),
			);
		case "boolean":
			return true;
		case "string": {
			const formats: Record<string, string> = {
				email: `probe-${n}@example.com`,
				"date-time": new Date(Date.UTC(2030, 0, 1, 0, 0, n)).toISOString(),
				date: "2030-01-01",
				uri: `https://example.com/${n}`,
				uuid: freshId(),
			};
			const pattern =
				typeof schema.pattern === "string"
					? new RegExp(schema.pattern, "u")
					: /(?:)/;
			return [
				...(typeof schema.format === "string" ? [formats[schema.format]] : []),
				`probe-${n}`,
				`Pr0be!pass-${n}`,
				freshId(),
				`https://example.com/${n}`,
				`+55119${String(80_000_000 + n)}`,
				`P${n}`,
				String(n),
				schema.default,
			].find(
				(text) =>
					typeof text === "string" &&
					pattern.test(text) &&
					text.length >= number("minLength", 0) &&
					text.length <= number("maxLength", Number.POSITIVE_INFINITY),
			);
		}
		default:
			return schema.default;
	}
}

const show = ({ status, text }: Exchange): string =>
	`${status} ${text.slice(0, 200)}`;
const accepted = ({ status }: Exchange) => status >= 200 && status < 300;
const isProblem = ({ status, type, json }: Exchange): boolean =>
	type.includes("application/problem+json") &&
	isObject(json) &&
	json.status === status &&
	typeof json.title === "string";

/** Runs every check on `target`. */
export async function probe(target: ProbeTarget): Promise<ProbeReport> {
	return new Probe(target).run();
}

class Probe {
	readonly #app: Json;
	readonly #view: ProjectView;
	readonly #operations: Operation[];
	readonly #failed = new Map<string, ProbeFinding>();
	readonly #ran: Partial<Record<ProbeKind, number>> = {};
	readonly #skipped = new Set<string>();
	/** The sensitive values sent, and the keys an entity or a record masks. */
	readonly #secrets = new Set<string>();
	readonly #masked: ReadonlySet<string>;
	#count = 0;

	constructor(private readonly target: ProbeTarget) {
		this.#app = isObject(target.description) ? target.description : {};
		this.#view = projectViewOfDescription(target.description);
		this.#operations = this.#view.outputs.flatMap(({ name, routes }) =>
			target.handlers[name] === undefined
				? []
				: routes.flatMap((route) => {
						const useCase = this.#declared("useCases", route.useCase);
						if (!isObject(useCase.input)) return [];
						const { implementation, access } = useCase;
						return [
							{
								id: route.operation,
								output: name,
								method: route.method.toUpperCase(),
								path: route.path,
								useCase,
								input: useCase.input,
								steps: stepsIn(
									isObject(implementation) ? implementation.steps : [],
								),
								access:
									isObject(access) && access.public !== true
										? access
										: undefined,
							},
						];
					}),
		);
		this.#masked = new Set(
			(["entities", "records"] as const).flatMap((collection) =>
				objects(this.#app[collection]).flatMap(([, declared]) => [
					...this.#keysWith(declared, "sensitive"),
				]),
			),
		);
	}

	/** The keys of an entity or a record with the flag: listed, by their property or by a plugin. */
	#keysWith(declared: Json, flag: "unique" | "sensitive"): Set<string> {
		const { options, plugins, fields } = declared;
		return new Set([
			...strings(isObject(options) ? options[flag] : undefined),
			...(Array.isArray(plugins) ? plugins : []).flatMap((plugin) =>
				isObject(plugin) ? strings(plugin[flag]) : [],
			),
			...objects(fields)
				.filter(([, field]) => this.#propertyOf(field)[flag] === true)
				.map(([key]) => key),
		]);
	}

	async run(): Promise<ProbeReport> {
		if (this.#operations.length === 0) {
			this.#skipped.add("No output of the spec serves operations over HTTP.");
		}
		for (const operation of this.#operations) {
			try {
				await this.#probe(operation);
			} catch (error) {
				if (!(error instanceof Unprobed)) throw error;
				this.#skipped.add(`${operation.id}: ${error.message}`);
			}
		}
		return {
			failed: [...this.#failed.values()],
			ran: this.#ran,
			skipped: [...this.#skipped],
		};
	}

	async #probe(operation: Operation): Promise<void> {
		const caller = await this.#caller();
		const input = await this.#inputOf(operation, caller);
		await this.#access(operation, caller, input);
		const first = await this.#call(operation, input, caller);
		if (first.status === 401 && operation.access) {
			throw new Unprobed("its output takes no token the probe can make.");
		}
		if (first.status >= 500) {
			// Told by #call; what follows would only repeat it.
			await this.#limit(operation, caller);
			return;
		}
		if (!accepted(first)) {
			throw new Unprobed(
				`a call with the values made for it was refused (${show(first)}).`,
			);
		}
		await this.#secret(operation, caller);
		await this.#input(operation, caller);
		await this.#unknown(operation, caller);
		await this.#owner(operation, caller);
		await this.#conflict(operation, caller);
		await this.#limit(operation, caller);
	}

	// ------------------------------------------------------------ the checks

	async #access(operation: Operation, caller: Caller, input: Json) {
		if (!operation.access) return;
		const forged = await signed(
			{ sub: caller.subject },
			"a secret this application does not have",
		);
		for (const [what, token] of [
			["no token", null],
			["a malformed token", "not-a-token"],
			["a token signed with another secret", forged],
		] as const) {
			const answer = await this.#call(operation, input, caller, { token });
			this.#check(
				"access",
				operation,
				answer.status === 401 && isProblem(answer),
				`401 with ${what}`,
				answer,
			);
		}
		for (const [without, needed, what] of [
			["scopes", strings(operation.access.scopes).length > 0, "its scopes"],
			[
				"secondFactor",
				operation.access.secondFactor === true,
				"a second factor",
			],
		] as const) {
			if (!needed) continue;
			const token = await this.#token(operation, caller, without);
			if (token === undefined) return;
			const answer = await this.#call(operation, input, caller, { token });
			this.#check(
				"access",
				operation,
				answer.status === 403 && isProblem(answer),
				`403 for a caller without ${what}`,
				answer,
			);
		}
	}

	/** Another secret than the one signed up with. */
	async #secret(operation: Operation, caller: Caller) {
		const secret = this.#signUpOf(operation)?.secret;
		if (secret === undefined) return;
		const input = await this.#inputOf(operation, caller);
		input[secret] = `another-${input[secret]}`;
		const answer = await this.#call(operation, input, caller);
		this.#check(
			"access",
			operation,
			answer.status >= 400 && answer.status < 500 && isProblem(answer),
			`a 4xx for another "${secret}"`,
			answer,
		);
	}

	async #input(operation: Operation, caller: Caller) {
		if (READS.has(operation.method)) return;
		const refuses = (answer: Exchange, expected: string) =>
			this.#check(
				"input",
				operation,
				answer.status >= 400 && answer.status < 500 && isProblem(answer),
				expected,
				answer,
			);
		const extra = await this.#inputOf(operation, caller);
		refuses(
			await this.#call(operation, { ...extra, probeUndeclared: 1 }, caller),
			"a 4xx for a key that is not declared",
		);
		refuses(
			await this.#call(operation, extra, caller, { raw: "{not json" }),
			"a 4xx for a body that is not JSON",
		);
		const required = objects(operation.input).find(
			([key, field]) =>
				field.optional !== true && !operation.path.includes(`{${key}}`),
		)?.[0];
		if (required !== undefined) {
			const { [required]: _, ...rest } = await this.#inputOf(operation, caller);
			refuses(
				await this.#call(operation, rest, caller),
				`a 4xx without "${required}"`,
			);
		}
	}

	/** An id nothing has: refused, not a 5xx. */
	async #unknown(operation: Operation, caller: Caller) {
		for (const [key, entity] of this.#references(operation)) {
			// The step may look for it to say it is absent, or only filter by it.
			const loads = operation.steps.some(
				({ find, args }) =>
					typeof find === "string" &&
					find.endsWith(".findById") &&
					textsIn(args).includes(`$input.${key}`),
			);
			const input = {
				...(await this.#inputOf(operation, caller)),
				[key]: freshId(),
			};
			const answer = await this.#call(operation, input, caller);
			if (loads) {
				this.#check(
					"errors",
					operation,
					answer.status >= 400 && answer.status < 500,
					`a 4xx for a "${key}" that no ${entity} has`,
					answer,
				);
			}
		}
	}

	async #owner(operation: Operation, caller: Caller) {
		const { access } = operation;
		if (!access) return;
		const ownerInput = isObject(access.owner) ? access.owner.input : undefined;
		const reads = this.#subjectKeys(operation);
		/** The steps that hold a row to the caller: a filter, or a comparison. */
		const holds = operation.steps.some((step) => {
			const isCaller = (value: unknown) =>
				textsIn(value).some((text) => reads.has(text));
			if (typeof step.ensure === "string") {
				return isCaller([step.value, step.other]);
			}
			if (typeof step.find === "string") {
				// Loading the caller itself says nothing of the row.
				return (
					strings(step.args).length === 0 && keepsToCaller(step.args, isCaller)
				);
			}
			return (
				[step.patch, step.patchMany, step.incrementMany, step.deleteMany].some(
					(kind) => typeof kind === "string",
				) && keepsToCaller({ where: step.where }, isCaller)
			);
		});
		if (!holds && ownerInput === undefined) return;
		for (const [key, entity] of this.#references(operation)) {
			if (ownerInput !== undefined && ownerInput !== key) continue;
			const other = await this.#caller();
			const input = await this.#inputOf(operation, caller);
			const before = await this.#read(entity, input[key], caller);
			const answer = await this.#call(operation, input, other);
			this.#check(
				"owner",
				operation,
				(answer.status === 403 || answer.status === 404) && isProblem(answer),
				`403 or 404 for the ${entity} of another caller`,
				answer,
			);
			const after = await this.#read(entity, input[key], caller);
			if (before && after) {
				this.#check(
					"owner",
					operation,
					after.text === before.text,
					`the ${entity} as it was after another caller tried`,
					after,
				);
			}
		}
	}

	async #conflict(operation: Operation, caller: Caller) {
		const entity = this.#makes(operation);
		if (entity === undefined) return;
		const unique = this.#keysWith(this.#declared("entities", entity), "unique");
		for (const key of Object.keys(operation.input)) {
			if (!unique.has(key)) continue;
			const taken = await this.#inputOf(operation, caller);
			if (!accepted(await this.#call(operation, taken, caller))) continue;
			const again = await this.#inputOf(operation, caller);
			const answer = await this.#call(
				operation,
				{ ...again, [key]: taken[key] },
				caller,
			);
			this.#check(
				"conflict",
				operation,
				isProblem(answer) &&
					(answer.status === 409 || this.#mapped(operation, answer)),
				`409 for a "${key}" that is taken`,
				answer,
			);
		}
	}

	/** A number of a parent that a step compares: as many calls pass at once as one by one. */
	async #limit(operation: Operation, caller: Caller) {
		if (this.#makes(operation) === undefined) return;
		const compares = operation.steps.some(
			({ ensure }) => typeof ensure === "string" && ensure !== "exists",
		);
		if (!compares) return;
		for (const [key, entity] of this.#references(operation)) {
			const maker = this.#maker(entity);
			const loaded = operation.steps.find(
				({ find, args }) =>
					typeof find === "string" && textsIn(args).includes(`$input.${key}`),
			)?.as;
			if (!maker || typeof loaded !== "string") continue;
			const used = new Set(textsIn(operation.steps));
			const limits = Object.keys(maker.input).filter(
				(name) =>
					used.has(`$${loaded}.${name}`) &&
					["integer", "number"].includes(
						String(this.#schemaOf(maker.input[name]).type),
					),
			);
			for (const limit of limits) {
				const parent = async () =>
					this.#idOf(await this.#make(maker, caller, { [limit]: LIMIT }));
				const send = async (id: unknown) =>
					this.#call(
						operation,
						{ ...(await this.#inputOf(operation, caller, [key])), [key]: id },
						caller,
					);
				const alone = await parent();
				const one: Exchange[] = [];
				for (let call = 0; call < RUSH; call++) one.push(await send(alone));
				const passed = one.filter(accepted).length;
				if (passed === RUSH) {
					this.#skipped.add(
						`${operation.id}: "${limit}" of ${entity} refused none of ${RUSH} calls, so it is not probed as a limit.`,
					);
					continue;
				}
				const shared = await parent();
				const rush = await Promise.all(
					Array.from({ length: RUSH }, () => send(shared)),
				);
				const late = await send(shared);
				const statuses = (calls: Exchange[]) =>
					calls.map(({ status }) => status).join(", ");
				this.#check(
					"limit",
					operation,
					passed === LIMIT &&
						rush.filter(accepted).length === LIMIT &&
						!accepted(late),
					`${LIMIT} of ${RUSH} calls accepted with "${limit}": ${LIMIT}, one by one and at once`,
					`one by one ${statuses(one)}; at once ${statuses(rush)}; then ${late.status}`,
				);
			}
		}
	}

	#check(
		check: ProbeKind,
		{ id }: Pick<Operation, "id">,
		ok: boolean,
		expected: string,
		got: Exchange | string,
	): void {
		this.#ran[check] = (this.#ran[check] ?? 0) + 1;
		if (ok) return;
		const key = `${check} ${id} ${expected}`;
		if (this.#failed.has(key)) return;
		this.#failed.set(key, {
			check,
			operation: id,
			expected,
			got: typeof got === "string" ? got : show(got),
		});
	}

	// ------------------------------------------------------------- the calls

	async #call(
		operation: Operation,
		input: Json,
		caller: Caller,
		{ token, raw }: { token?: string | null; raw?: string } = {},
	): Promise<Exchange> {
		const rest = new Map(Object.entries(input));
		const path = operation.path.replace(/\{(\w+)\}/g, (_, key: string) => {
			const value = rest.get(key);
			rest.delete(key);
			return encodeURIComponent(String(value));
		});
		const url = new URL(path, BASE);
		const headers: Record<string, string> = {};
		const init: RequestInit = { method: operation.method, headers };
		if (READS.has(operation.method)) {
			for (const [key, value] of rest) url.searchParams.set(key, String(value));
		} else {
			headers["content-type"] = "application/json";
			init.body = raw ?? JSON.stringify(Object.fromEntries(rest));
		}
		const bearer =
			token === undefined ? await this.#token(operation, caller) : token;
		if (bearer) headers.authorization = `Bearer ${bearer}`;
		const answer = await this.#send(operation, new Request(url.href, init));
		this.#check("errors", operation, answer.status < 500, "no 5xx", answer);
		if (answer.status >= 400 && answer.status < 500) {
			this.#check(
				"errors",
				operation,
				isProblem(answer),
				"an error as application/problem+json",
				answer,
			);
		}
		const leak = this.#leakOf(answer);
		this.#check(
			"masked",
			operation,
			leak === undefined,
			"no sensitive value in a response",
			// What leaked is named, never repeated.
			leak ?? "",
		);
		return answer;
	}

	async #send({ output }: Operation, request: Request): Promise<Exchange> {
		try {
			const response = await this.target.handlers[output]?.(request);
			if (!response) throw new Error("no answer");
			const text = await response.text();
			let json: unknown;
			try {
				json = JSON.parse(text);
			} catch {}
			return {
				status: response.status,
				type: response.headers.get("content-type") ?? "",
				text,
				json,
			};
		} catch (error) {
			// What a server answers for a handler that throws.
			const text = `threw ${error instanceof Error ? error.name : "a value"}`;
			return { status: 500, type: "", text, json: undefined };
		}
	}

	#leakOf({ text, json }: Exchange): string | undefined {
		if (HASH.test(text)) return "a password hash";
		for (const secret of this.#secrets) {
			if (text.includes(secret)) return "a sensitive value that was sent";
		}
		const visit = (value: unknown): string | undefined => {
			if (typeof value !== "object" || value === null) return undefined;
			for (const [key, held] of Object.entries(value)) {
				if (typeof held === "string" && this.#masked.has(key)) {
					if (held !== MASK) return `"${key}", not masked`;
				}
				const inner = visit(held);
				if (inner !== undefined) return inner;
			}
			return undefined;
		};
		return visit(json);
	}

	/** Whether the output gives the exception of `answer` its status on purpose. */
	#mapped({ output }: Operation, { json, status }: Exchange): boolean {
		const { statuses } = this.#declared("outputs", output);
		return (
			isObject(statuses) &&
			isObject(json) &&
			statuses[String(json.title)] === status
		);
	}

	// ----------------------------------------------------------- the callers

	/** A new caller: the entity its subject is, when the application makes one. */
	async #caller(): Promise<Caller> {
		const anyone = { subject: freshId(), tenant: this.#tenant };
		const entity = this.#operations
			.flatMap((operation) => {
				const subjects = this.#subjectKeys(operation);
				return operation.steps.flatMap(({ find, args }) =>
					typeof find === "string" &&
					find.endsWith(".findById") &&
					textsIn(args).some((text) => subjects.has(text))
						? [this.#entityOf(operation, find.split(".")[0] ?? "")]
						: [],
				);
			})
			.find((name) => name !== undefined);
		const maker = entity === undefined ? undefined : this.#maker(entity);
		if (!maker || maker.access) return anyone;
		const made = await this.#make(maker, anyone);
		return { ...anyone, subject: String(this.#idOf(made)) };
	}

	readonly #tenant = freshId();

	/** `$context.<key>` for each key of the context that holds the subject. */
	#subjectKeys({ access }: Operation): ReadonlySet<string> {
		const context = isObject(access?.context) ? access.context : {};
		return new Set(
			Object.entries(context)
				.filter(([, claim]) => claim === "subject")
				.map(([key]) => `$context.${key}`),
		);
	}

	/** A token of `caller` for the output of `operation`, with all it asks for but `without`; none when it is open, or its secret is not known. */
	async #token(
		{ output, access }: Operation,
		{ subject, tenant }: Caller,
		without?: "scopes" | "secondFactor",
	): Promise<string | undefined> {
		if (!access) return undefined;
		const { pipe } = this.#declared("outputs", output);
		const jwt = (Array.isArray(pipe) ? pipe : [])
			.map((stage) => (isObject(stage?.options) ? stage.options.auth : {}))
			.map((auth) => (isObject(auth) ? auth.jwt : undefined))
			.find(isObject);
		const secret = isObject(jwt?.secret)
			? this.target.env[String(jwt.secret.env)]
			: undefined;
		if (!jwt || secret === undefined) return undefined;
		const context = isObject(access.context) ? access.context : {};
		const claims = Object.values(context).filter(
			(claim): claim is string =>
				typeof claim === "string" && claim !== "subject",
		);
		const scopes = strings(access.scopes);
		return signed(
			{
				...Object.fromEntries(claims.map((claim) => [claim, tenant])),
				...(without === "scopes" ? {} : { scopes, scope: scopes.join(" ") }),
				// The claim `jwt.sign` writes for a subject with `secondFactor`.
				...(access.secondFactor === true && without !== "secondFactor"
					? { afora_sf: true }
					: {}),
				sub: subject,
				...(typeof jwt.issuer === "string" ? { iss: jwt.issuer } : {}),
				...(typeof jwt.audience === "string" ? { aud: jwt.audience } : {}),
			},
			secret,
		);
	}

	// ------------------------------------------------------------ the values

	#declared(collection: string, name: unknown): Json {
		const held = this.#app[collection];
		const value =
			isObject(held) && Object.hasOwn(held, String(name))
				? held[String(name)]
				: undefined;
		return isObject(value) ? value : {};
	}

	/** The entity of the repository a dependency of the use case is. */
	#entityOf({ useCase }: Operation, dependency: string): string | undefined {
		const { dependencies } = useCase;
		const held = isObject(dependencies) ? dependencies[dependency] : undefined;
		if (!isObject(held) || held.kind !== "repository") return undefined;
		const { entity } = this.#declared("repositories", held.ref);
		const name = isObject(entity) ? entity.ref : entity;
		return typeof name === "string" ? name : undefined;
	}

	/** The entity an operation creates. */
	#makes(operation: Operation): string | undefined {
		for (const step of operation.steps) {
			const create = createIn(step);
			if (create !== undefined) return this.#entityOf(operation, create);
		}
		return undefined;
	}

	#maker(entity: string): Operation | undefined {
		return this.#operations.find(
			(operation) => this.#makes(operation) === entity,
		);
	}

	/** The keys of the input that hold the id of an entity, and which. */
	#references(operation: Operation): [key: string, entity: string][] {
		return Object.keys(operation.input).flatMap((key) => {
			const text = `$input.${key}`;
			for (const { find, args } of operation.steps) {
				if (typeof find !== "string" || !Array.isArray(args)) continue;
				const entity = this.#entityOf(operation, find.split(".")[0] ?? "");
				const [first] = args;
				const byId =
					(find.endsWith(".findById") && first === text) ||
					(isObject(first) && isObject(first.where) && first.where.id === text);
				if (byId && entity) return [[key, entity] as [string, string]];
			}
			const named = objects(this.#app.entities).find(
				([name]) => `${name[0]?.toLowerCase()}${name.slice(1)}Id` === key,
			);
			return named ? [[key, named[0]] as [string, string]] : [];
		});
	}

	/** The operation that signs up who `operation`, a login, takes the secret of: it says which key is one. */
	#signUpOf(
		operation: Operation,
	): { maker: Operation; secret: string } | undefined {
		if (this.#makes(operation) !== undefined) return undefined;
		for (const maker of this.#operations) {
			if (this.#makes(maker) === undefined) continue;
			const secret = Object.keys(operation.input).find(
				(key) => this.#propertyOf(maker.input[key]).sensitive === true,
			);
			if (secret !== undefined) return { maker, secret };
		}
		return undefined;
	}

	/** An input the operation takes, new each time; the ids in it are of what `caller` made. */
	async #inputOf(
		operation: Operation,
		caller: Caller,
		without: readonly string[] = [],
		depth = 0,
	): Promise<Json> {
		const references = new Map(this.#references(operation));
		const input: Json = {};
		const { access } = operation;
		const own = isObject(access?.owner) ? access.owner.input : undefined;
		const signUp = this.#signUpOf(operation);
		const known: Json = signUp
			? await this.#inputOf(signUp.maker, caller, [], depth + 1)
			: {};
		if (signUp) await this.#make(signUp.maker, caller, known);
		// A change with nothing to change says little: one optional key goes in.
		let changes = operation.method === "PATCH" || operation.method === "PUT";
		for (const [key, field] of objects(operation.input)) {
			if (without.includes(key)) continue;
			const reference = references.get(key);
			if (field.optional === true) {
				if (!changes || reference !== undefined) continue;
				changes = false;
			}
			if (key === own) input[key] = caller.subject;
			else if (Object.hasOwn(known, key)) input[key] = known[key];
			else if (reference !== undefined) {
				const maker = this.#maker(reference);
				if (!maker || depth > 4) {
					throw new Unprobed(
						`it takes the id of a ${reference}, which no operation creates.`,
					);
				}
				input[key] = this.#idOf(await this.#make(maker, caller, {}, depth + 1));
			} else input[key] = this.#sample(field, key);
		}
		return input;
	}

	async #make(
		maker: Operation,
		caller: Caller,
		over: Json = {},
		depth = 0,
	): Promise<Exchange> {
		const input = await this.#inputOf(maker, caller, [], depth);
		const answer = await this.#call(maker, { ...input, ...over }, caller);
		if (!accepted(answer)) {
			throw new Unprobed(
				`it needs ${maker.id}, which answered ${show(answer)}.`,
			);
		}
		return answer;
	}

	/** The id of what an operation answers: its own, or that of the first object it holds. */
	#idOf({ json }: Exchange): unknown {
		if (!isObject(json)) throw new Unprobed("what it needs was given no id.");
		for (const value of [json, ...Object.values(json)]) {
			if (isObject(value) && value.id !== undefined) return value.id;
		}
		throw new Unprobed("what it needs was given no id.");
	}

	/** What the operation that reads an entity by its id gives its owner, when there is one. */
	async #read(
		entity: string,
		id: unknown,
		caller: Caller,
	): Promise<Exchange | undefined> {
		const reader = this.#operations.find((operation) => {
			const { generic } = operation.useCase;
			return (
				isObject(generic) &&
				generic.name === "get" &&
				this.#references(operation)[0]?.[1] === entity &&
				Object.keys(operation.input).length === 1
			);
		});
		const key = reader && Object.keys(reader.input)[0];
		if (!reader || key === undefined) return undefined;
		const answer = await this.#call(reader, { [key]: id }, caller);
		return accepted(answer) ? answer : undefined;
	}

	/** The property of a field: its own, or the declared one it names. */
	#propertyOf(field: unknown): Json {
		if (!isObject(field)) return {};
		return typeof field.ref === "string"
			? this.#declared("properties", field.ref)
			: field;
	}

	#schemaOf(field: unknown): Json {
		const { schema } = this.#propertyOf(field);
		return isObject(schema) ? schema : {};
	}

	#sample(field: Json, key: string): unknown {
		if (field.kind === "list") return [];
		if (field.kind !== "property") {
			const { fields } =
				typeof field.ref === "string"
					? { ...this.#declared("blueprints", field.ref), ...field }
					: field;
			if (!isObject(fields)) {
				throw new Unprobed(`no value can be made for "${key}".`);
			}
			return Object.fromEntries(
				objects(fields)
					.filter(([, inner]) => inner.optional !== true)
					.map(([name, inner]) => [name, this.#sample(inner, name)]),
			);
		}
		const value = sampleOf(this.#schemaOf(field), ++this.#count);
		if (value === undefined) {
			throw new Unprobed(`no value can be made for "${key}".`);
		}
		if (
			this.#propertyOf(field).sensitive === true &&
			typeof value === "string"
		) {
			this.#secrets.add(value);
		}
		return value;
	}
}
