import { catalog } from "../catalog";
import { Account, guardsOf } from "./account";
import {
	type CompiledField,
	fieldSpec,
	type Json,
	operationSpec,
} from "./build";
import { childrenOf, decide } from "./decisions";
import { type Entity, modelOf, type Operation, resourceKey } from "./model";
import { quoted, readContract } from "./read";
import {
	type ContractQuestion,
	type ContractShape,
	type HttpContract,
	InvalidContract,
} from "./types";
import { camel, pascal, singular } from "./words";

/** What the compiler needs besides the contract. */
export interface CompileContractOptions {
	/** The answers to the questions: the letter of an option, by id. */
	readonly answers?: Readonly<Record<string, string>>;
	/** The HTTP sink of the output, e.g. `"hono"`; without one, the output is an OpenAPI document. */
	readonly sink?: string;
	/** Whether the provider is known to run transactions one at a time; `true` by default, as `inMemory` does. */
	readonly isolates?: boolean;
}

/** What a contract compiles to. */
export interface CompiledContract {
	/**
	 * The declarations, by collection, as they go in an afora.json: what a
	 * spec derives is left out. Absent while a question with no default has no
	 * answer, and while an answer asks for the contract again.
	 */
	readonly spec?: Readonly<Record<string, Readonly<Record<string, unknown>>>>;
	/** The entities, one line each. */
	readonly entities: readonly string[];
	/** What was inferred, and every guarantee added, one line each. */
	readonly assumptions: readonly string[];
	readonly questions: readonly ContractQuestion[];
	/** The questions with no default that have no answer. */
	readonly unanswered: readonly string[];
	/** The answers that name no question, or no option of one. */
	readonly unknown: readonly string[];
	/** What the contract has to be sent again with, as an answer said. */
	readonly resend: readonly string[];
	/** The routes that are not in `spec`, each with why. */
	readonly left: readonly string[];
	/** The number of routes read; with none, the text has no contract. */
	readonly routes: number;
}

/** What a brief with no routes is asked: nothing is guessed from prose. */
const PROSE_QUESTIONS: readonly ContractQuestion[] = [
	{
		id: "q1",
		ask: "The text has no route table. Which routes does the API have?",
		options: {
			a: "I send them, one line each: POST /books token { title, copies: integer } -> 201 { book } | 409 the title is taken",
			b: "there is no HTTP API: I write the spec with afora_spec_write",
		},
	},
	{
		id: "q2",
		ask: "Which routes need a token?",
		options: {
			a: "all but sign-up and log-in",
			b: "those that change something",
			c: "none",
		},
	},
	{
		id: "q3",
		ask: "Who may read and change what a caller created?",
		options: {
			a: "only that caller",
			b: "any caller with a token",
			c: "anyone",
		},
	},
];

/** The most questions one contract asks: past it, nobody answers them well. */
const MAX_QUESTIONS = 60;

const line = ({ name, fields, account }: Entity): string => {
	const written = [...fields.values()].map((field) => {
		const { type } = field;
		const kind =
			type === undefined
				? "text"
				: "base" in type
					? `${type.base === "slugText" ? "text" : type.base}${type.min === undefined ? "" : ` >= ${type.min}`}${type.max === undefined ? "" : ` <= ${type.max}`}`
					: "enum" in type
						? type.enum.join("|")
						: "{...}";
		return `${field.name}${field.optional ? "?" : ""}: ${kind}${field.list ? "[]" : ""}`;
	});
	return `${name} { ${[...(account ? ["email unique", "password"] : []), ...written].join(", ")} }`;
};

/** The spec of an entity and of its repository. */
function declarationsOf(
	entity: Entity,
	parents: Readonly<Record<string, Json>>,
): { readonly entity: Json; readonly repository: Json } {
	const fields = Object.fromEntries(
		[...entity.fields.values()].map((field) => [
			field.name,
			fieldSpec(field as CompiledField),
		]),
	);
	const list = (names: ReadonlySet<string>, key: string): Json =>
		names.size === 0 ? {} : { [key]: [...names] };
	return {
		entity: {
			fields,
			...(entity.account ? { plugins: ["authenticatable"] } : {}),
			...list(entity.unique, "unique"),
			...list(entity.sensitive, "sensitive"),
			...list(entity.change, "change"),
		},
		repository: {
			entity: entity.name,
			...(Object.keys(parents).length === 0 ? {} : { parents }),
		},
	};
}

/**
 * Compiles the HTTP contract of a brief into declarations of an afora.json:
 * a Markdown table of routes as it is, or a line per route. It is
 * deterministic and reads nothing else. What the contract does not say is in
 * `questions`, and what was inferred in `assumptions`. Throws
 * `InvalidContract` for a contract past the limits.
 */
export function compileContract(
	contract: string,
	options: CompileContractOptions = {},
): CompiledContract {
	const read = readContract(contract);
	const answers = new Map(Object.entries(options.answers ?? {}));
	if (read.routes.length === 0) {
		return {
			entities: [],
			assumptions: [],
			questions: PROSE_QUESTIONS,
			unanswered: PROSE_QUESTIONS.map(({ id }) => id),
			unknown: [],
			resend: [],
			left: read.unread.map(
				({ why, text }) => `${why}${text ? `: ${quoted(text)}` : ""}`,
			),
			routes: 0,
		};
	}
	const compiled = compileRead(read, answers, options);
	const { questions, unanswered } = compiled;
	if (questions.length > MAX_QUESTIONS) {
		throw new InvalidContract(
			`The contract leaves ${questions.length} questions open, and at most ${MAX_QUESTIONS} are asked at a time: send a part of its routes, then the rest.`,
		);
	}
	if (unanswered.length === 0) return compiled;
	// What an open question decides is not told as decided: only the lines
	// that hold whatever the answers are.
	const open = questions.filter(({ id }) => unanswered.includes(id));
	const most = Math.max(
		...open.map((question) => Object.keys(question.options).length),
	);
	const variants = [
		...open.flatMap(({ id, options: letters }) =>
			Object.keys(letters).map((letter) => [[id, letter] as const]),
		),
		...Array.from({ length: most }, (_, index) =>
			open.map(({ id, options: letters }) => {
				const keys = Object.keys(letters);
				return [id, keys[Math.min(index, keys.length - 1)] as string] as const;
			}),
		),
	].map((given) => compileRead(read, new Map([...answers, ...given]), options));
	const always = (key: "assumptions" | "left") =>
		compiled[key].filter((text) =>
			variants.every((variant) => variant[key].includes(text)),
		);
	return {
		...compiled,
		assumptions: always("assumptions"),
		left: always("left"),
	};
}

/** Compiles what was read, with what was answered; an open question takes its first option. */
function compileRead(
	read: HttpContract,
	answers: ReadonlyMap<string, string>,
	options: CompileContractOptions,
): CompiledContract {
	const model = modelOf(read, new Set(catalog().reservedDeclarationNames));
	const account = new Account();
	const decided = decide(
		model,
		read,
		answers,
		options.isolates ?? true,
		account,
	);
	const { decisions, cascades } = decided;
	const scoped: string[] = [];
	// Who may call and when it refuses: a route is never served with one of them untold.
	for (const decision of decisions) {
		const { token } = decision.operation.route;
		if (token.kind === "none" || token.kind === "caller") account.tell(token);
		if (token.kind === "scopes" && !decision.left) {
			account.tell(token);
			scoped.push(
				`${decision.operation.label}: any caller whose token has the scope ${token.scopes.join(" and ")}.`,
			);
		}
		if (decision.left || decision.operation.kind === "other") continue;
		const untold = guardsOf(decision.operation.route).find(
			({ piece }) => !account.has(piece),
		);
		if (untold) decision.left = `no rule reads ${quoted(untold.text)}`;
	}

	const useCases: Record<string, unknown> = {};
	const exceptions: Record<string, unknown> = {};
	const served = new Set<Entity>();
	const left: string[] = read.unread.map(
		({ why, text }) => `${why}${text ? `: ${quoted(text)}` : ""}`,
	);
	for (const column of read.columns) {
		if (column.cells.length === 0) {
			left.push(`the column ${quoted(column.name)} says nothing of any route`);
		}
	}
	const assumptions = [...decided.assumptions, ...scoped];
	const publics: string[] = [];
	for (const decision of decisions) {
		const built = operationSpec(decision, model, decisions, {
			exceptions,
			taken: new Set(Object.keys(useCases)),
		});
		if ("left" in built) {
			left.push(`${decision.operation.label}: ${built.left}`);
			continue;
		}
		useCases[built.name] = built.useCase;
		const { entity, route, label } = decision.operation;
		const under = resourceKey(route.answer)?.name;
		if (
			entity &&
			under !== undefined &&
			under !== "items" &&
			camel(singular(under)) !== entity.key
		) {
			assumptions.push(
				`${label} answers the ${entity.name} under ${quoted(under)}.`,
			);
		}
		left.push(
			...untoldKeys(decision.operation, built.useCase).map(
				(text) => `${decision.operation.label}: ${text}`,
			),
		);
		for (const entity of built.uses) served.add(entity);
		assumptions.push(...built.assumptions);
		if (decision.public) publics.push(decision.operation.label);
	}

	assumptions.unshift(...guaranteesOf([...served], model.account, decisions));
	const closed = decisions.some((decision) => !decision.public);
	if (publics.length > 0) {
		assumptions.push(
			`Public, as they ask for no token: ${publics.join(", ")}.${closed ? " Every other answers 401 without a valid one." : ""}`,
		);
	} else if (closed) {
		assumptions.push("Every route answers 401 without a valid token.");
	}
	assumptions.push(
		"A body with a missing, malformed or undeclared key is a 400; a route with no access is refused when the application loads.",
	);
	if (
		decisions.some(
			({ authority, named, forbidden, left: why }) =>
				!why &&
				!forbidden &&
				[authority, ...named.values()].some((who) => who !== "any"),
		)
	) {
		assumptions.push(
			"What belongs to someone else answers 404, as if it did not exist.",
		);
	}
	if (read.hosts.length > 0) {
		assumptions.push(
			`Only the paths are served: ${read.hosts.map(quoted).join(", ")} is where it is deployed.`,
		);
	}
	for (const name of read.entities.keys()) {
		if (!model.entities.has(name)) {
			left.push(`${name} is declared, and no route names it`);
		}
	}
	if (read.prose) {
		assumptions.push(
			"Only the routes were read: a rule the rest of the text states is not here unless a line above says it.",
		);
	}

	// What an entity refers to is declared with it.
	const declared = [...served];
	for (const entity of declared) {
		for (const { entity: target } of entity.references.values()) {
			if (target && !declared.includes(target)) declared.push(target);
		}
	}
	const deleted = new Map<Entity, "cascade" | "restrict">();
	const mark = (entity: Entity, cascade: boolean): void => {
		if (deleted.has(entity)) return;
		deleted.set(entity, cascade ? "cascade" : "restrict");
		if (!cascade) return;
		for (const child of childrenOf(entity, model)) mark(child.entity, true);
	};
	for (const { operation } of decisions) {
		if (operation.kind === "delete" && operation.entity) {
			mark(operation.entity, cascades.has(operation.entity));
		}
	}
	const entities: Record<string, unknown> = {};
	const repositories: Record<string, unknown> = {};
	for (const entity of declared) {
		const parents: Record<string, Json> = {};
		for (const [parent, onDelete] of deleted) {
			if (!declared.includes(parent)) continue;
			for (const child of childrenOf(parent, model)) {
				if (child.entity !== entity) continue;
				parents[child.field] = { repository: parent.repository, onDelete };
			}
		}
		const made = declarationsOf(entity, parents);
		entities[entity.name] = made.entity;
		repositories[entity.repository] = made.repository;
	}

	const ready =
		decided.unanswered.length === 0 &&
		decided.unknown.length === 0 &&
		decided.resend.length === 0 &&
		Object.keys(useCases).length > 0;
	const auth = closed
		? { auth: { jwt: { secret: { env: "JWT_SECRET" } } } }
		: {};
	const http = {
		...(model.basePath === "" ? {} : { basePath: model.basePath }),
		...auth,
	};
	return {
		...(ready
			? {
					spec: {
						entities,
						repositories,
						...(Object.keys(exceptions).length > 0 ? { exceptions } : {}),
						useCases,
						outputs: {
							Api: {
								access: { required: true },
								pipe: [
									options.sink === undefined
										? { sink: "openapi" }
										: {
												sink: options.sink,
												...(Object.keys(http).length > 0
													? { options: http }
													: {}),
											},
								],
							},
						},
					},
				}
			: {}),
		entities: declared.map(line),
		assumptions: [...new Set(assumptions)],
		questions: decided.questions,
		unanswered: decided.unanswered,
		unknown: decided.unknown,
		resend: decided.resend,
		left,
		routes: read.routes.length,
	};
}

/** The keys a use case takes and answers, all the way down. */
function keysOf(useCase: Json): Set<string> {
	const keys = new Set<string>();
	const visit = (value: unknown): void => {
		if (Array.isArray(value)) value.forEach(visit);
		else if (value && typeof value === "object") {
			for (const [key, inner] of Object.entries(value)) {
				keys.add(key);
				visit(inner);
			}
		}
	};
	visit(useCase.response);
	visit(useCase.input);
	const options = (useCase.options ?? {}) as Json;
	if (typeof options.as === "string") keys.add(options.as);
	if (useCase.generic === "login") keys.add("token");
	if (useCase.generic === "list" || useCase.generic === "search") {
		for (const key of ["items", "total", "limit", "offset", "excerpts"])
			keys.add(key);
	}
	return keys;
}

/** The keys of the body and of the answer of a route that its use case neither takes nor gives. */
function untoldKeys(operation: Operation, useCase: Json): string[] {
	const { route, entity } = operation;
	if (!entity) return [];
	const keys = keysOf(useCase);
	const generic = typeof useCase.generic === "string";
	/** The keys of a shape, each with the key it is under at the top. */
	const named = (
		shape?: ContractShape,
		top?: string,
	): { name: string; top: string }[] =>
		(shape?.fields ?? []).flatMap(({ name, type }) => [
			{ name, top: top ?? name },
			...(type && "fields" in type
				? named({ fields: type.fields, list: false }, top ?? name)
				: []),
		]);
	// A standard use case takes what the entity declares, an object with all its keys.
	const declared = (name: string): boolean =>
		generic && (entity.fields.has(name) || /^(email|password)$/.test(name));
	const taken = ({ name, top }: { name: string; top: string }): boolean =>
		keys.has(name) || declared(top);
	const body = named(route.body)
		.filter((key) => !taken(key) && key.name !== "id")
		.map(({ name }) => name);
	// A password is masked: never given in an answer.
	const answer = named(route.answer)
		.filter(
			({ name, top }) =>
				!keys.has(name) && !(generic && entity.fields.has(top)),
		)
		.map(({ name }) => name);
	const shape = route.answer?.name;
	return [
		...(body.length > 0 ? [`${body.join(", ")} of its body is not taken`] : []),
		...(answer.length > 0
			? [`${answer.join(", ")} of its answer is not given`]
			: []),
		...(shape !== undefined &&
		shape !== "token" &&
		pascal(singular(shape)) !== entity.name
			? [`it answers ${quoted(shape)}, and gives a ${entity.name}`]
			: []),
	];
}

/** The guarantees that come with what is declared, whatever the route. */
function guaranteesOf(
	entities: readonly Entity[],
	account: Entity | undefined,
	decisions: ReturnType<typeof decide>["decisions"],
): string[] {
	const lines: string[] = [];
	for (const entity of entities) {
		if (entity.account) {
			lines.push(
				`${entity.name} signs in: its email is unique (409), its password (7 to 128 characters, with a lower and an upper case letter, a digit and a symbol) is stored hashed and masked in every answer.`,
			);
		}
		if (entity.owner && !entity.owner.given) {
			lines.push(
				`${entity.name}.${entity.owner.field} is who created it: from the token, never from the body.`,
			);
		}
		for (const { name, type } of entity.fields.values()) {
			if (
				type &&
				"base" in type &&
				type.base === "slug" &&
				!entity.unique.has(name)
			) {
				lines.push(
					`${entity.name}.${name} is a slug, unique across every ${entity.name}: 409.`,
				);
			}
			if (
				type &&
				"base" in type &&
				type.base === "integer" &&
				type.min !== undefined
			) {
				lines.push(
					`${entity.name}.${name} is a whole number, at least ${type.min}.`,
				);
			}
			if (entity.sensitive.has(name)) {
				lines.push(`${entity.name}.${name} is masked in every answer.`);
			}
		}
	}
	const signsIn = decisions.some(
		({ operation, left }) => operation.kind === "login" && !left,
	);
	if (signsIn || decisions.some((decision) => !decision.public)) {
		lines.push(
			account && signsIn
				? `The token is a JWT (HS256, the secret in JWT_SECRET) whose subject is the id of the ${account.name}.`
				: "The token is a JWT made elsewhere (HS256, the secret in JWT_SECRET); its subject is the caller.",
		);
	}
	return lines;
}
