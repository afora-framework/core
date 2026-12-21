import type { Account } from "./account";
import type { Entity, EntityField, Model, Operation, Reference } from "./model";
import { quoted } from "./read";
import type {
	ContractError,
	ContractField,
	ContractQuestion,
	HttpContract,
} from "./types";
import {
	isPersonalName,
	isSecretName,
	leastOf,
	mentions,
	onlyAbout,
	rulesIn,
	saysLimit,
	saysOwner,
	saysTaken,
	stateOf,
} from "./words";

/**
 * The rules, one function each: what a route says for certain is decided and
 * told in an assumption; what it does not say is a question. A question that
 * decides a guarantee has no default. Every question is asked from the
 * contract alone, never from an answer, so the ids stay the same.
 */

/** Who an entity belongs to: the steps from it to the key that holds the caller. */
export interface Source {
	/** The references to follow first: a ticket is its event's organizer's. */
	readonly through: readonly Reference[];
	/** The key compared with the caller, on the last of them. */
	readonly key: string;
	/** The claim of the token that holds it, when it is not the subject. */
	readonly claim?: string;
	readonly label: string;
}

/** What an operation checks of the caller: nothing but the token, or who something belongs to. */
export type Authority = "any" | Source;

/** A check of `create`: at most `limit` rows with the same `where`, or none. */
export interface Guard {
	readonly where: readonly string[];
	/** Only the rows still in this state count. */
	readonly state?: { readonly field: string; readonly value: string };
	/** A field of a referenced entity, or a number; absent for "there is none yet". */
	readonly limit?:
		| number
		| { readonly reference: Reference; readonly field: string };
	readonly status: number;
}

/** What was decided of one operation. */
export interface Decision {
	readonly operation: Operation;
	public: boolean;
	scopes: readonly string[];
	authority: Authority;
	/** Of `create`: what is checked of each thing it names. */
	readonly named: Map<string, Authority>;
	/** Whether a refusal of the owner check is a 403, told apart from a 404. */
	forbidden: boolean;
	readonly guards: Guard[];
	/** Of an action: the state it sets and the states it leaves. */
	move?: {
		readonly field: string;
		readonly to: string;
		readonly from?: string;
		readonly status?: number;
	};
	/** Why it is not compiled. */
	left?: string;
	/** The 403 or 404 of the contract that says whose something is. */
	readonly refusals: ContractError[];
	/** Whether a question or an assumption said who may call it. */
	ownerTold: boolean;
	/** Of an action: the refusal that is its state check. */
	refusal?: ContractError;
	/** Of a delete: whether its 409 is what is under it. */
	holds: boolean;
	/** Whether it checks before it writes, which only an isolating provider holds. */
	checks: boolean;
}

export interface Decisions {
	readonly decisions: readonly Decision[];
	readonly questions: readonly ContractQuestion[];
	readonly assumptions: readonly string[];
	/** The ids of the questions with no default and no answer. */
	readonly unanswered: readonly string[];
	/** The answers that name no question, or no option of it. */
	readonly unknown: readonly string[];
	/** What the contract has to say before it can be compiled, from an answer. */
	readonly resend: readonly string[];
	/** The parents whose delete takes what is under them, by entity. */
	readonly cascades: ReadonlySet<Entity>;
}

const LETTERS = "abcdefgh";
const OTHER = "neither: leave the route out, I write it";

/** Asks, and keeps what was answered. */
class Questions {
	readonly questions: ContractQuestion[] = [];
	readonly assumptions: string[] = [];
	readonly unanswered: string[] = [];
	readonly unknown: string[] = [];
	readonly resend: string[] = [];
	/** What an answer changes of the model, done once every question is asked: none depends on an answer. */
	private readonly later: (() => void)[] = [];

	constructor(private readonly answers: ReadonlyMap<string, string>) {}

	/** The index of the option chosen: the first while there is no answer. */
	ask(ask: string, options: readonly string[], defaultOption?: number): number {
		const id = `q${this.questions.length + 1}`;
		// Two options are never the same text.
		const texts = options.map((option, index) =>
			options.indexOf(option) === index ? option : `${option} (${index + 1})`,
		);
		const answer = this.answers.get(id)?.trim().toLowerCase();
		const chosen = answer ? LETTERS.indexOf(answer) : -1;
		const valid =
			answer?.length === 1 && chosen >= 0 && chosen < options.length;
		this.questions.push({
			id,
			ask,
			options: Object.fromEntries(
				texts.map((option, index) => [LETTERS[index], option]),
			),
			...(defaultOption === undefined
				? {}
				: { default: LETTERS[defaultOption] as string }),
		});
		if (valid) return chosen;
		if (answer !== undefined) this.unknown.push(id);
		if (defaultOption === undefined) this.unanswered.push(id);
		return defaultOption ?? 0;
	}

	assume(text: string): void {
		if (!this.assumptions.includes(text)) this.assumptions.push(text);
	}

	afterwards(change: () => void): void {
		this.later.push(change);
	}

	/** Done after every `afterwards`: what reads what they changed. */
	last(change: () => void): void {
		this.final.push(change);
	}

	private readonly final: (() => void)[] = [];

	finish(): void {
		for (const change of this.later) change();
		for (const change of this.final) change();
		const ids = new Set(this.questions.map(({ id }) => id));
		for (const id of this.answers.keys()) {
			if (!ids.has(id)) this.unknown.push(id);
		}
	}
}

// ------------------------------------------------------------- who may call

/** Whoever an entity can belong to: itself, its owner, or that of what it refers to. */
function sourcesOf(entity: Entity, model: Model, depth = 0): readonly Source[] {
	if (depth > 2) return [];
	const who = model.account?.name ?? "caller";
	const own: Source[] = [];
	if (entity.account) {
		own.push({
			through: [],
			key: "id",
			label: `only the ${entity.name} itself`,
		});
	}
	if (entity.owner) {
		const { field, given } = entity.owner;
		own.push({
			through: [],
			key: field,
			label: given
				? `only the ${who} its ${field} names`
				: `only the ${who} who created it`,
		});
	}
	for (const reference of entity.references.values()) {
		const { entity: target, field } = reference;
		if (field === entity.owner?.field || target === entity) continue;
		if (target === undefined) {
			// Only a token made elsewhere can hold the claim.
			if (!model.account) {
				own.push({
					through: [],
					key: field,
					claim: field,
					label: `only callers whose token has that ${field} as a claim`,
				});
			}
			continue;
		}
		for (const source of sourcesOf(target, model, depth + 1)) {
			own.push({
				...source,
				through: [reference, ...source.through],
				label:
					source.through.length > 0
						? source.label.replace(/ of its .*$/, (of) => `${of}`)
						: `only the ${source.key === "id" ? `${target.name} it names` : `${who} of its ${target.name}`}`,
			});
		}
	}
	// Two ways to be the owner never read the same.
	const labels = own.map(({ label }) => label);
	return own.slice(0, 5).map((source) =>
		labels.indexOf(source.label) === labels.lastIndexOf(source.label)
			? source
			: {
					...source,
					label: `${source.label} (by ${[...source.through.map(({ field }) => field), source.key].join(".")})`,
				},
	);
}

const isPublic = ({ route }: Operation): boolean => route.token.kind === "none";

/** Rule: a contract where no route has a token may have left the column out. */
function ruleNoToken(model: Model, questions: Questions): void {
	const { operations } = model;
	const signing = /^(register|login)$/;
	if (
		operations.every(({ kind }) => signing.test(kind)) ||
		!operations.every(isPublic)
	) {
		return;
	}
	const chosen = questions.ask(
		"No route of the contract asks for a token. May anyone call every one of them?",
		[
			"yes, all are public",
			"no: I send the contract again, with a token on those that need one",
		],
	);
	if (chosen === 1) questions.resend.push("the token of each route");
}

/** Rule: a word in the token column that is not one of HTTP is asked. */
function ruleTokenWord(
	decision: Decision,
	questions: Questions,
	account: Account,
): void {
	const { route, label } = decision.operation;
	if (route.token.kind !== "other") return;
	account.tell(route.token);
	// A mark that may say "none" as well as "yes" offers both.
	const either = /^(x|any|\?+|optional|maybe|-?\*)$/i.test(route.token.word);
	const chosen = questions.ask(
		`${label} asks for ${quoted(route.token.word)}. Who is it?`,
		[
			"any caller with a valid token",
			OTHER,
			...(either ? ["no token: I send the contract again with none"] : []),
		],
	);
	if (chosen === 1) decision.left = "who may call it is yours to write";
	if (chosen === 2) questions.resend.push(`the token of ${label}`);
}

/** The refusals of an operation that say whose something is, quoted. */
const refusalsOf = (decisions: readonly Decision[]): string => {
	const said = decisions.flatMap(({ refusals }) =>
		refusals.map(
			({ status, text }) => `${status}${text ? ` ${quoted(text)}` : ""}`,
		),
	);
	return said.length === 0
		? ""
		: ` The contract answers ${[...new Set(said)].join(", ")}.`;
};

/**
 * Rule: a route with a token on one entity asks who may read it, or change
 * it: the caller who created it, through what it belongs to, or any. `owner`
 * in the contract decides it when there is one way to be the owner, and is
 * asked apart, with no "any caller", when there are several. Asked once for
 * all that read an entity and once for all that change it.
 */
function ruleAuthority(
	decisions: readonly Decision[],
	model: Model,
	questions: Questions,
	account: Account,
): void {
	const reads = (decision: Decision) =>
		/^(get|list)$/.test(decision.operation.kind);
	for (const decision of decisions) {
		const { operation } = decision;
		if (
			operation.route.token.kind === "owner" &&
			!/^(get|list|update|delete|action|create)$/.test(operation.kind)
		) {
			account.tell(operation.route.token);
			decision.left = "the contract says “owner”, and no rule says who owns it";
		}
	}
	for (const entity of model.entities.values()) {
		for (const read of [true, false]) {
			const about = decisions.filter(
				(decision) =>
					decision.operation.entity === entity &&
					/^(get|list|update|delete|action)$/.test(decision.operation.kind) &&
					reads(decision) === read &&
					!isPublic(decision.operation) &&
					decision.operation.route.token.kind !== "scopes" &&
					decision.left === undefined,
			);
			const asked: Decision[] = [];
			const sources = sourcesOf(entity, model);
			const own = sources.find(({ through }) => through.length === 0);
			for (const decision of about) {
				const { operation } = decision;
				if (operation.self) {
					// `/me` is the caller; `/me/books`, what is theirs.
					if (entity.account) decision.authority = "any";
					else if (own) decision.authority = own;
					else
						decision.left = `nothing in the contract says which ${entity.name} is the caller's`;
					decision.ownerTold = true;
					account.tell(operation.route.token);
				} else if (operation.route.token.kind === "owner") {
					account.tell(operation.route.token);
					if (sources.length === 1) {
						decision.authority = sources[0] as Source;
						decision.ownerTold = true;
						questions.assume(
							`${operation.label}: ${(sources[0] as Source).label}.`,
						);
					} else if (sources.length === 0) {
						decision.left = `the contract says “owner”, and nothing in it says who owns a ${entity.name}`;
					} else asked.push(decision);
				} else asked.push(decision);
			}
			const owners = asked.filter(
				({ operation }) => operation.route.token.kind === "owner",
			);
			const others = asked.filter((decision) => !owners.includes(decision));
			for (const group of [owners, others]) {
				if (group.length === 0) continue;
				const onlyOwner = group === owners;
				const options = [
					...sources.map(({ label }) => label),
					...(onlyOwner ? [] : ["any caller with a valid token"]),
					OTHER,
				];
				const routes = group.map(({ operation }) => operation.label).join(", ");
				const chosen = questions.ask(
					`Who may ${read ? "read" : "change"} ${/^([AEIO]|U(?!s|ni))/.test(entity.name) ? "an" : "a"} ${entity.name} (${routes})?${onlyOwner ? " The contract says “owner”." : ""}${refusalsOf(group)}`,
					options,
				);
				for (const decision of group) {
					decision.ownerTold = true;
					if (chosen === options.length - 1) {
						decision.left = "who may call it is yours to write";
					} else decision.authority = sources[chosen] ?? "any";
				}
			}
		}
	}
}

/** Rule: a `create` with a token that names something of an owner asks whose it may be. */
function ruleNamed(
	decision: Decision,
	model: Model,
	questions: Questions,
	account: Account,
): void {
	const { operation, named } = decision;
	const { entity, route, label } = operation;
	if (operation.kind !== "create" || !entity || isPublic(operation)) return;
	const owner = route.token.kind === "owner";
	if (owner) account.tell(route.token);
	let asked = false;
	for (const reference of entity.references.values()) {
		const { entity: target, field } = reference;
		const sources =
			target === undefined
				? sourcesOf(entity, model).filter(({ claim }) => claim === field)
				: sourcesOf(target, model);
		if (sources.length === 0) continue;
		asked = true;
		decision.ownerTold = true;
		if (owner && sources.length === 1) {
			named.set(field, sources[0] as Source);
			questions.assume(
				`${label}: the ${target?.name ?? field} it names must be the caller's.`,
			);
			continue;
		}
		const what = target?.name ?? field;
		const options = [
			...sources.map(({ label: only, claim }) =>
				claim
					? only
					: `${only.replace("who created it", `who created that ${what}`)}`,
			),
			...(owner ? [] : ["any caller with a valid token"]),
			OTHER,
		];
		const chosen = questions.ask(
			`Who may call ${label} for a given ${what}?${owner ? " The contract says “owner”." : ""}${refusalsOf([decision])}`,
			options,
		);
		if (chosen === options.length - 1) {
			decision.left = "who may call it is yours to write";
		} else named.set(field, sources[chosen] ?? "any");
	}
	if (owner && !asked) {
		decision.ownerTold = true;
		questions.assume(
			`${label}: the caller owns the ${entity.name} it creates, as the contract says “owner”.`,
		);
	}
}

/**
 * Rule: routes whose token is left blank, beside routes that have one, are
 * asked about: a blank may be a token left out. One that says "none" is not.
 */
function ruleUnmarked(model: Model, questions: Questions): void {
	const { operations } = model;
	if (operations.every(isPublic)) return;
	const blank = operations.filter(
		(operation) =>
			operation.route.token.kind === "none" &&
			!operation.route.token.said &&
			!/^(register|login|other)$/.test(operation.kind),
	);
	if (blank.length === 0) return;
	const labels = blank.map(({ label }) => label);
	const one = labels.length === 1;
	const chosen = questions.ask(
		one
			? `${labels[0]} asks for no token. May anyone call it?`
			: `${labels.slice(0, -1).join(", ")} and ${labels.at(-1)} ask for no token, beside routes that do. May anyone call them?`,
		[
			`yes, anyone`,
			`no: I send the contract again, with ${one ? "its token" : "their tokens"}`,
		],
	);
	if (chosen === 1) questions.resend.push(`the token of ${labels.join(", ")}`);
}

/** Rule: what is the caller's needs a token to know who the caller is. */
function ruleSelf(decision: Decision): void {
	if (decision.operation.self && isPublic(decision.operation)) {
		decision.left = "it is the caller's, and asks for no token";
	}
}

/** Rule: what reaches a person, in an answer anyone can read, is asked. */
function rulePersonal(decision: Decision, questions: Questions): void {
	const { operation } = decision;
	const { entity } = operation;
	if (!isPublic(operation) || !entity || !/^(get|list)$/.test(operation.kind)) {
		return;
	}
	const shown = [
		...(entity.account ? ["email"] : []),
		...[...entity.fields.keys()].filter(isPersonalName),
	];
	if (shown.length === 0) return;
	const chosen = questions.ask(
		`${operation.label} asks for no token and shows ${shown.join(" and ")} of ${entity.name}. May anyone read it?`,
		["yes, anyone", OTHER],
	);
	if (chosen === 1) decision.left = "what it may show is yours to write";
}

/** The keys of an object field, by their path, all the way down. */
const pathsOf = (
	fields: readonly ContractField[],
	at: string,
): { path: string; field: ContractField }[] =>
	fields.flatMap((field) => [
		{ path: `${at}.${field.name}`, field },
		...(field.type && "fields" in field.type
			? pathsOf(field.type.fields, `${at}.${field.name}`)
			: []),
	]);

/** Rule: a key that holds a secret by its name is asked, and is masked in every answer when it is one. */
function ruleSecret(entity: Entity, questions: Questions): void {
	for (const field of entity.fields.values()) {
		const inner =
			field.type && "fields" in field.type
				? pathsOf(field.type.fields, `${entity.name}.${field.name}`)
				: [];
		const secret = [
			...(isSecretName(field.name) ? [`${entity.name}.${field.name}`] : []),
			...inner
				.filter(({ field: one }) => isSecretName(one.name))
				.map(({ path }) => path),
		];
		if (secret.length === 0) continue;
		// A secret inside an object masks the whole of it.
		const chosen = questions.ask(
			inner.length === 0
				? `Is ${secret[0]} a secret, masked in every answer?`
				: `Is ${secret.join(", ")} a secret? Then ${entity.name}.${field.name} is masked whole in every answer.`,
			["yes", "no, callers read it"],
		);
		if (chosen === 0) entity.sensitive.add(field.name);
	}
}

// ------------------------------------------------------------- the errors

const unhandled = (
	decision: Decision,
	error: ContractError,
	questions: Questions,
): void => {
	const chosen = questions.ask(
		`${decision.operation.label} answers ${error.status}${error.text ? ` ${quoted(error.text)}` : ""}, and no rule of the compiler gives it. What then?`,
		["leave the route out, I write it", "serve it without that rule"],
	);
	if (chosen === 0) decision.left = `its ${error.status} is a rule to write`;
	else {
		questions.assume(
			`${decision.operation.label} is served without the rule of its ${error.status}, as answered.`,
		);
	}
};

const wholeNumber = (entity: Entity, name: string): boolean => {
	const type = entity.fields.get(name)?.type;
	return type !== undefined && "base" in type && type.base === "integer";
};

/** The state a new entity is in, when an action changes it: what may not count any more. */
function stateFieldOf(
	entity: Entity,
	model: Model,
): { field: string; value: string } | undefined {
	if (
		!model.operations.some(
			(operation) => operation.entity === entity && operation.kind === "action",
		)
	) {
		return undefined;
	}
	for (const { name, type, value } of entity.fields.values()) {
		if (type && "enum" in type) {
			return { field: name, value: String(value ?? type.enum[0]) };
		}
	}
	return undefined;
}

/** Asks whether what an action already closed still counts. */
function countedState(
	entity: Entity,
	model: Model,
	questions: Questions,
	what: string,
): Pick<Guard, "state"> {
	const state = stateFieldOf(entity, model);
	if (!state) return {};
	const chosen = questions.ask(
		`Which ${entity.repository} count for "${what}"?`,
		[
			`only those whose ${state.field} is ${quoted(state.value)}`,
			"all of them",
		],
	);
	return chosen === 0 ? { state } : {};
}

/**
 * Rule: a 409 or 422 that says a limit is reached is a count against it, in
 * the transaction of the call. A count on what the route names is the limit
 * when it is one by its name, or when the text names it and says nothing
 * else; any other is asked. A number the body sends may be what each one
 * counts for: that is asked too, as steps do not add amounts up.
 */
function ruleLimit(
	decision: Decision,
	error: ContractError,
	model: Model,
	questions: Questions,
	exact: boolean,
): void {
	const { operation } = decision;
	const entity = operation.entity as Entity;
	const { label, route } = operation;
	decision.checks = true;
	const body = (route.body?.fields ?? []).filter(
		({ name, list }) => !list && !entity.references.has(name),
	);
	if (
		body.some(
			({ name }) => leastOf(name) !== undefined && wholeNumber(entity, name),
		)
	) {
		decision.left = `its ${error.status} compares an amount the caller sends, which steps do not add up: write it in code`;
		return;
	}
	const amounts = body.filter(({ name }) => {
		const type = entity.fields.get(name)?.type;
		return (
			type === undefined ||
			("base" in type && /^(integer|number)$/.test(type.base))
		);
	});
	if (amounts.length > 0) {
		const chosen = questions.ask(
			`${label} answers ${error.status} ${quoted(error.text)}, and takes ${amounts.map(({ name }) => name).join(", ")}. What does each ${entity.name} count for?`,
			[
				"one",
				...amounts.map(
					({ name }) =>
						`its ${name}: leave the route out, I write it, as steps do not add amounts up`,
				),
			],
		);
		if (chosen > 0) {
			decision.left = `its ${error.status} counts ${amounts[chosen - 1]?.name}, which steps do not add up: write it in code`;
		}
	}
	const references = [...entity.references.values()];
	const limits = references.flatMap((reference) =>
		[...(reference.entity?.fields.values() ?? [])]
			.filter(
				({ name, type, list }) =>
					!list &&
					!/Id$|_id$/.test(name) &&
					(type === undefined || wholeNumber(reference.entity as Entity, name)),
			)
			.map(({ name, type }) => ({ reference, field: name, known: !!type })),
	);
	const known = limits.filter((limit) => limit.known);
	const said = limits.filter(({ field }) => mentions(error.text, field));
	const number = /\b(\d{1,6})\b/.exec(error.text)?.[1];
	const many = entity.repository;
	const counts = known.filter(({ field }) => leastOf(field) !== undefined);
	const certain =
		number !== undefined || !exact
			? undefined
			: said.length === 1 && said[0]?.known
				? said[0]
				: said.length === 0 && counts.length === 1
					? counts[0]
					: undefined;
	const guardOf = (
		where: readonly string[],
		limit: Guard["limit"],
		what: string,
	): void => {
		decision.guards.push({
			where,
			...(limit === undefined ? {} : { limit }),
			status: error.status,
			...countedState(entity, model, questions, what),
		});
	};
	if (certain) {
		const { reference, field } = certain;
		const target = (reference.entity as Entity).name;
		guardOf([reference.field], certain, `at most ${field} per ${target}`);
		questions.assume(
			`${label}: at most ${target}.${field} ${many} per ${target}, counted in the transaction that adds one, else ${error.status}. Lowering ${field} under the count is not refused.`,
		);
		return;
	}
	const candidates = [
		...(number === undefined
			? (known.length > 0 ? known : limits).slice(0, 4).map((limit) => ({
					text: `at most ${limit.reference.entity?.name}.${limit.field} ${many} per ${limit.reference.entity?.name}`,
					where: [limit.reference.field],
					limit: limit as Guard["limit"],
				}))
			: [
					...references.map((reference) => ({
						text: `at most ${number} ${many} per ${reference.entity?.name ?? reference.field}`,
						where: [reference.field],
						limit: Number(number) as Guard["limit"],
					})),
					...(entity.owner && !entity.owner.given
						? [
								{
									text: `at most ${number} ${many} per caller`,
									where: [entity.owner.field],
									limit: Number(number) as Guard["limit"],
								},
							]
						: []),
				]),
	].slice(0, 5);
	if (candidates.length === 0) {
		unhandled(decision, error, questions);
		return;
	}
	const options = [...candidates.map(({ text }) => text), OTHER];
	const chosen = questions.ask(
		`${label} answers ${error.status} ${quoted(error.text)}. What is the limit?`,
		options,
	);
	const candidate = candidates[chosen];
	if (candidate === undefined) {
		countedState(entity, model, questions, "the limit");
		decision.left = `its ${error.status} is a rule to write`;
		return;
	}
	if (typeof candidate.limit === "object") {
		const held = candidate.limit.reference.entity?.fields.get(
			candidate.limit.field,
		);
		questions.afterwards(() => {
			if (held && !held.type) held.type = { base: "integer", min: 1 };
		});
	}
	guardOf(candidate.where, candidate.limit, "the limit");
}

/**
 * Rule: a 409 that names a key of the body makes it unique. What says there is
 * one already, and names no key, is asked: one for each of what?
 */
function ruleTaken(
	decision: Decision,
	error: ContractError,
	model: Model,
	questions: Questions,
	exact: boolean,
): void {
	const { operation } = decision;
	const entity = operation.entity as Entity;
	const { label, route } = operation;
	const scalar = (route.body?.fields ?? []).filter(({ name }) => {
		const type = entity.fields.get(name)?.type;
		return (
			!entity.references.has(name) &&
			!entity.fields.get(name)?.list &&
			(type === undefined ||
				("base" in type &&
					/^(text|email|slug|phone|url|integer|date|dateTime)$/.test(
						type.base,
					)))
		);
	});
	const said = scalar.filter(({ name }) => mentions(error.text, name));
	const references = [...entity.references.values()];
	const unique = (name: string): void => {
		entity.unique.add(name);
		questions.assume(
			`${entity.name}.${name} is unique across every ${entity.name}: ${error.status}.`,
		);
	};
	const statusOfUnique = error.status === 409;
	const [only] = said;
	if (references.length > 0) decision.checks = true;
	if (
		exact &&
		only &&
		said.length === 1 &&
		references.length === 0 &&
		statusOfUnique
	) {
		unique(only.name);
		return;
	}
	const of = (reference: Reference): string => {
		const name = reference.entity?.name ?? reference.field;
		return references.filter((other) => other.entity?.name === name).length > 1
			? `${name} (${reference.field})`
			: name;
	};
	const keys = said.length > 0 ? said : references.length > 0 ? scalar : [];
	const choices: {
		readonly text: string;
		readonly where?: readonly string[];
		readonly key?: string;
	}[] = [
		...(statusOfUnique
			? said.length > 0
				? said
				: references.length > 0
					? []
					: scalar
			: []
		)
			.slice(0, 3)
			.map(({ name }) => ({
				text: `one ${entity.name} per ${name}, across all`,
				key: name,
			})),
		...(said.length > 0
			? []
			: references.map((reference) => ({
					text: `one ${entity.name} per ${of(reference)}`,
					where: [reference.field],
				}))),
		...references.flatMap((reference, index) => [
			...(entity.owner && !entity.owner.given && said.length === 0
				? [
						{
							text: `one ${entity.name} per ${of(reference)} and caller`,
							where: [reference.field, entity.owner.field],
						},
					]
				: []),
			...references.slice(index + 1).map((other) => ({
				text: `one ${entity.name} per ${of(reference)} and ${of(other)}`,
				where: [reference.field, other.field],
			})),
			...keys.slice(0, 2).map(({ name }) => ({
				text: `one ${entity.name} per ${of(reference)} and ${name}`,
				where: [reference.field, name],
			})),
		]),
	].slice(0, 7);
	if (choices.length === 0) {
		unhandled(decision, error, questions);
		return;
	}
	const chosen = questions.ask(
		`${label} answers ${error.status}${error.text ? ` ${quoted(error.text)}` : ""}. One for each of what?`,
		[...choices.map(({ text }) => text), OTHER],
	);
	const counted = references.length
		? countedState(entity, model, questions, "already")
		: {};
	const choice = choices[chosen];
	if (choice === undefined) {
		decision.left = `its ${error.status} is a rule to write`;
	} else if (choice.key !== undefined) {
		const { key } = choice;
		questions.afterwards(() => unique(key));
	} else {
		// A slug is unique across all: one per parent is a text of the same form.
		questions.afterwards(() => {
			for (const name of choice.where ?? []) {
				const field = entity.fields.get(name);
				if (field?.type && "base" in field.type && field.type.base === "slug") {
					field.type = { base: "slugText" };
				}
			}
		});
		decision.guards.push({
			where: choice.where ?? [],
			status: error.status,
			...counted,
		});
	}
}

/** Rule: an action sets the one state its last word leads to; a 409 or 422 keeps it from running twice. */
function ruleAction(decision: Decision, questions: Questions): void {
	const { operation } = decision;
	if (operation.kind !== "action") return;
	const { label, verb = "" } = operation;
	const entity = operation.entity as Entity;
	const states = [...entity.fields.values()].flatMap(
		({ name, type, value }) => {
			const to = type && "enum" in type ? stateOf(verb, type.enum) : undefined;
			return to && type && "enum" in type
				? [{ field: name, to, states: type.enum, value }]
				: [];
		},
	);
	const [state] = states;
	if (!state || states.length > 1) {
		decision.left = `the contract does not say what it changes: declare the states, as in "${entity.name} { status: open|closed = open }", one named after the last word of the path`;
		return;
	}
	const { refusal } = decision;
	const initial = String(state.value ?? state.states[0]);
	let from: string | undefined;
	if (refusal) {
		const others = state.states.filter((name) => name !== state.to);
		if (others.length === 1) from = others[0];
		else {
			const options = [`only when it is ${quoted(initial)}`, OTHER];
			const chosen = questions.ask(
				`${label} answers ${refusal.status}${refusal.text ? ` ${quoted(refusal.text)}` : ""}. From which ${state.field} may it run?`,
				options,
			);
			if (chosen === 1)
				decision.left = `its ${refusal.status} is a rule to write`;
			from = initial;
		}
	}
	decision.move = {
		field: state.field,
		to: state.to,
		...(from === undefined ? {} : { from, status: refusal?.status }),
	};
	questions.assume(
		`${label} sets ${entity.name}.${state.field} to ${state.to}${from === undefined ? ", whatever it was" : `, and answers ${refusal?.status} unless it is ${from}`}.`,
	);
}

/** The names a text of an error may use: of the entity, of what it refers to, of the path and of the one who signs in. */
function namesOf(operation: Operation, model: Model): string[] {
	const { entity, route } = operation;
	const near = [
		...(entity ? [entity] : []),
		...[...(entity?.references.values() ?? [])].flatMap(({ entity: one }) =>
			one ? [one] : [],
		),
		...operation.parents.flatMap(({ entity: one }) => (one ? [one] : [])),
		...(model.account ? [model.account] : []),
	];
	return [
		...near.flatMap((one) => [
			one.name,
			one.key,
			one.repository,
			...one.fields.keys(),
			...one.references.keys(),
		]),
		...route.path.filter(({ param }) => !param).map(({ text }) => text),
		...(route.body?.fields ?? []).map(({ name }) => name),
	];
}

/** What a rule does with an error, and whether the text says nothing besides. */
interface Reading {
	readonly exact: boolean;
	run(error: ContractError): void;
}

/** The 403 or 404 of the contract that says whose something is: the question of who may call it quotes it. */
function ownerRefusals(operation: Operation, model: Model): ContractError[] {
	if (isPublic(operation)) return [];
	const names = namesOf(operation, model);
	return operation.route.errors.filter(
		({ status, text }) =>
			(status === 403 || status === 404) &&
			(status === 403 ? text === "" || saysOwner(text) : saysOwner(text)) &&
			onlyAbout(text, "owner", names),
	);
}

/** How a rule reads an error of `decision`; `undefined` when none does. */
function readingOf(
	decision: Decision,
	error: ContractError,
	model: Model,
	questions: Questions,
): Reading | undefined {
	const { operation } = decision;
	const { route, kind, entity } = operation;
	const { status, text } = error;
	const names = namesOf(operation, model);
	const told = (assumption?: string): Reading => ({
		exact: true,
		run: () => {
			if (assumption) questions.assume(assumption);
		},
	});
	if (!entity) return undefined;
	if (status === 400) {
		return onlyAbout(text, "invalid", names) ? told() : undefined;
	}
	if (status >= 500) {
		return onlyAbout(text, "server")
			? told("An error no rule expects answers 500, with no detail.")
			: undefined;
	}
	if (status === 401) {
		return (kind === "login" || !isPublic(operation)) &&
			onlyAbout(text, "signedOut", names)
			? told()
			: undefined;
	}
	if (decision.refusals.includes(error)) {
		return {
			exact: true,
			run: () => {
				if (!decision.ownerTold) {
					unhandled(decision, error, questions);
					return;
				}
				if (status === 403) decision.forbidden = true;
				questions.last(() => {
					const any =
						decision.authority === "any" &&
						[...decision.named.values()].every((who) => who === "any");
					if (any && !decision.left) {
						questions.assume(
							`${operation.label} never answers its ${status} ${quoted(text)}: any caller with a token may, as answered.`,
						);
					}
				});
			},
		};
	}
	if (
		status === 404 &&
		(/^(get|update|delete|action)$/.test(kind) ||
			operation.parents.length > 0 ||
			entity.references.size > 0)
	) {
		return onlyAbout(text, "missing", names)
			? told("An id that names nothing answers 404.")
			: undefined;
	}
	if (status !== 409 && status !== 422) return undefined;
	if (kind === "action") {
		const states = [...entity.fields.values()].flatMap(({ type, name }) =>
			type && "enum" in type ? [name, ...type.enum] : [],
		);
		const verb = operation.verb ?? "";
		const about = onlyAbout(text, "state", [
			...names,
			...states,
			verb,
			`${verb.replace(/e$/, "")}ed`,
		]);
		if (!about || decision.refusal) return undefined;
		return {
			exact: true,
			run: (refusal) => {
				decision.refusal = refusal;
				decision.checks = true;
			},
		};
	}
	if (kind === "register") {
		const other = [...entity.fields.keys()].filter((name) =>
			mentions(text, name),
		);
		if (status !== 409 || !onlyAbout(text, "taken", names)) return undefined;
		if (other.length === 0) return told();
		if (other.length > 1) return undefined;
		const [key] = other as [string];
		return {
			exact: true,
			run: () => {
				entity.unique.add(key);
				questions.assume(
					`${entity.name}.${key} is unique across every ${entity.name}: 409.`,
				);
			},
		};
	}
	if (kind === "create") {
		const limit = saysLimit(text);
		const taken = saysTaken(text) || (status === 409 && text === "");
		const exactLimit = limit && onlyAbout(text, "limit", names);
		const exactTaken = taken && onlyAbout(text, "taken", names);
		if (exactLimit || (limit && !taken)) {
			return {
				exact: exactLimit,
				run: (one) => ruleLimit(decision, one, model, questions, exactLimit),
			};
		}
		if (exactTaken || (taken && !limit)) {
			return {
				exact: exactTaken,
				run: (one) => ruleTaken(decision, one, model, questions, exactTaken),
			};
		}
		return undefined;
	}
	if (kind === "update" && status === 409 && onlyAbout(text, "taken", names)) {
		const said = (route.body?.fields ?? []).filter(({ name }) =>
			mentions(text, name),
		);
		const name = said[0]?.name;
		if (name === undefined || said.length !== 1) return undefined;
		const holds = () => {
			const type = entity.fields.get(name)?.type;
			return (
				entity.unique.has(name) ||
				(type !== undefined && "base" in type && type.base === "slug")
			);
		};
		return {
			exact: true,
			run: () => {
				if (entity.references.size === 0 && !holds()) {
					entity.unique.add(name);
					questions.assume(
						`${entity.name}.${name} is unique across every ${entity.name}: 409.`,
					);
					return;
				}
				// Unique across all, as a create decided, else a check to write.
				questions.last(() => {
					if (holds()) {
						questions.assume(
							`${operation.label}: ${entity.name}.${name} is unique across every ${entity.name}: 409.`,
						);
					} else {
						decision.left ??= `its 409 compares ${name} under what it belongs to, which an update does not check: write it in code`;
					}
				});
			},
		};
	}
	if (kind === "delete" && status === 409) {
		const children = childrenOf(entity, model);
		const under = children.flatMap(({ entity: child }) => [
			child.name,
			child.repository,
		]);
		if (children.length > 0 && onlyAbout(text, "holds", [...names, ...under])) {
			return { exact: true, run: () => (decision.holds = true) };
		}
	}
	return undefined;
}

/**
 * Rule: every error the contract lists is given by a rule, by afora itself,
 * or asked. A text with two rules in one is read as two; a text with more
 * than a rule says is asked, quoted.
 */
function ruleErrors(
	decision: Decision,
	model: Model,
	questions: Questions,
	account: Account,
): void {
	const { operation } = decision;
	const { route, kind, entity } = operation;
	if (!entity || kind === "other") return;
	for (const error of route.errors) {
		account.tell(error);
		const reading = readingOf(decision, error, model, questions);
		if (reading?.exact) {
			reading.run(error);
			continue;
		}
		const parts = rulesIn(error.text).map((text) => ({ ...error, text }));
		const read =
			kind === "action" || parts.length < 2
				? []
				: parts.map((part) => ({
						part,
						reading: readingOf(decision, part, model, questions),
					}));
		if (read.some(({ reading: one }) => one?.exact)) {
			for (const { part, reading: one } of read) {
				if (one?.exact) one.run(part);
				else unhandled(decision, part, questions);
			}
			continue;
		}
		if (reading) reading.run(error);
		else unhandled(decision, error, questions);
	}
	const either = route.errors.filter(({ or }) => or !== undefined);
	if (either.length > 0) {
		questions.assume(
			`${operation.label} answers ${either.map(({ status, or }) => `${status} and not ${or}`).join(", ")}, of the two the contract allows.`,
		);
	}
}

// --------------------------------------------------------- what a delete takes

/** The entities that refer to `entity`, with the field that does. */
export function childrenOf(
	entity: Entity,
	model: Model,
): readonly { readonly entity: Entity; readonly field: string }[] {
	return [...model.entities.values()]
		.filter((child) => child !== entity)
		.flatMap((child) => [
			...[...child.references.values()]
				.filter((reference) => reference.entity === entity)
				.map(({ field }) => ({ entity: child, field })),
			...(entity === model.account &&
			child.owner &&
			!child.references.has(child.owner.field)
				? [{ entity: child, field: child.owner.field }]
				: []),
		]);
}

/** Rule: a delete of what others refer to is refused while one does, or takes them with it. */
function ruleChildren(
	decision: Decision,
	model: Model,
	questions: Questions,
	cascades: Set<Entity>,
): void {
	const { operation } = decision;
	const { entity, label } = operation;
	if (operation.kind !== "delete" || !entity) return;
	const children = childrenOf(entity, model);
	if (children.length === 0) return;
	const names = children.map((child) => child.entity.repository).join(" and ");
	if (decision.holds) {
		questions.assume(`${label}: refused with 409 while it has ${names}.`);
		return;
	}
	const chosen = questions.ask(
		`What does ${label} do to the ${names} of the ${entity.name}?`,
		["it is refused with 409 while there is one", "it deletes them too"],
		0,
	);
	if (chosen === 1) cascades.add(entity);
}

// ------------------------------------------------------------------ in order

/** Runs the rules on `model`, with what was answered so far; marks in `account` what they told. */
export function decide(
	model: Model,
	contract: HttpContract,
	answers: ReadonlyMap<string, string>,
	isolates: boolean,
	account: Account,
): Decisions {
	const questions = new Questions(answers);
	const cascades = new Set<Entity>();
	const decisions = model.operations.map(
		(operation): Decision => ({
			operation,
			public: isPublic(operation),
			scopes:
				operation.route.token.kind === "scopes"
					? operation.route.token.scopes
					: [],
			authority: "any",
			named: new Map(),
			forbidden: false,
			guards: [],
			refusals: ownerRefusals(operation, model),
			ownerTold: false,
			holds: false,
			checks: false,
		}),
	);
	const unsure = unsureTypes(model);
	ruleNoToken(model, questions);
	ruleUnmarked(model, questions);
	ruleLogins(decisions, questions);
	for (const decision of decisions) {
		ruleSelf(decision);
		ruleTokenWord(decision, questions, account);
	}
	ruleAuthority(decisions, model, questions, account);
	for (const decision of decisions) {
		ruleNamed(decision, model, questions, account);
		rulePersonal(decision, questions);
		ruleErrors(decision, model, questions, account);
		ruleAction(decision, questions);
		ruleChildren(decision, model, questions, cascades);
		ruleNotes(decision, questions, account);
	}
	ruleColumns(contract, decisions, questions, account);
	for (const entity of model.entities.values()) ruleSecret(entity, questions);
	ruleIsolation(decisions, questions, isolates);
	ruleFieldNotes(model, contract, questions, account);
	ruleDefaults(model, contract, questions);
	ruleTypes(unsure, questions);
	questions.finish();
	return {
		decisions,
		cascades,
		questions: questions.questions,
		assumptions: questions.assumptions,
		unanswered: questions.unanswered,
		unknown: questions.unknown,
		resend: questions.resend,
	};
}

/** Rule: two entities that sign in share a token whose subject is an id: which one it is, is asked. */
function ruleLogins(
	decisions: readonly Decision[],
	questions: Questions,
): void {
	const logins = decisions.filter(
		({ operation }) => operation.kind === "login",
	);
	const [first] = logins;
	const others = logins.filter(
		({ operation }) => operation.entity !== first?.operation.entity,
	);
	if (!first || others.length === 0) return;
	const names = [
		...new Set(logins.map(({ operation }) => operation.entity?.name)),
	];
	const chosen = questions.ask(
		`${names.join(" and ")} both sign in, and a token says only an id. Which one signs in here?`,
		[
			`only ${first.operation.entity?.name}: leave out ${others.map(({ operation }) => operation.label).join(", ")}, I write it`,
			"I send the contract again with one log-in",
		],
	);
	for (const decision of others) {
		decision.left = "a second entity that signs in needs a token of its own";
	}
	if (chosen === 1) questions.resend.push("one log-in");
}

/** Rule: what a route says that no rule reads is asked, quoted: leave the route out, or serve it without. */
function ruleNotes(
	decision: Decision,
	questions: Questions,
	account: Account,
): void {
	const { operation } = decision;
	const { notes } = operation.route;
	if (notes.length === 0 || operation.kind === "other") return;
	account.tell(...notes);
	const chosen = questions.ask(
		`${operation.label} also says ${notes.map(({ text }) => quoted(text)).join(", ")}, which no rule reads. What then?`,
		["leave the route out, I write it", "serve it without it"],
	);
	if (chosen === 0) decision.left ??= "what it also says is yours to write";
	else {
		questions.assume(
			`${operation.label} is served without what it also says, as answered.`,
		);
	}
}

/** Rule: a column the reader does not know is asked about, with what it says of each route. */
function ruleColumns(
	contract: HttpContract,
	decisions: readonly Decision[],
	questions: Questions,
	account: Account,
): void {
	for (const column of contract.columns) {
		if (column.cells.length === 0) continue;
		account.tell(column);
		const about = column.cells.flatMap(({ route, text }) => {
			const decision = decisions.find(
				({ operation }) => operation.route === route,
			);
			return decision ? [{ decision, text }] : [];
		});
		const chosen = questions.ask(
			`The column ${quoted(column.name)} is not read. It says: ${about.map(({ decision, text }) => `${decision.operation.label} ${quoted(text)}`).join("; ")}. What then?`,
			[
				"leave out the routes where it says something, I write them",
				"serve them without it",
			],
		);
		for (const { decision } of about) {
			if (chosen === 0) {
				decision.left ??= `what its ${quoted(column.name)} says is yours to write`;
			}
		}
		if (chosen === 1) {
			questions.assume(
				`The routes are served without what the column ${quoted(column.name)} says, as answered.`,
			);
		}
	}
}

/**
 * Rule: a key whose type says more than is read (`string (max 40)`, `money`),
 * a value in a body, where no default goes, or a key with two types is asked
 * about, all in one question.
 */
function ruleFieldNotes(
	model: Model,
	contract: HttpContract,
	questions: Questions,
	account: Account,
): void {
	const said: { where: string; text: string; field?: ContractField }[] = [];
	const visit = (fields: readonly ContractField[], at: string): void => {
		for (const { path, field } of pathsOf(fields, at)) {
			if (field.note !== undefined) {
				said.push({ where: path, text: field.note, field });
			}
		}
	};
	for (const [name, fields] of contract.entities) visit(fields, name);
	for (const { route, label, kind } of model.operations) {
		const fields = route.body?.fields ?? [];
		visit(fields, label);
		if (/^(create|register|update|action)$/.test(kind)) {
			for (const field of fields) {
				if (field.value !== undefined) {
					said.push({
						where: `${label} ${field.name}`,
						text: `= ${field.value}`,
						field,
					});
				}
			}
		}
		for (const answer of route.answer?.fields ?? []) {
			visit([answer], label);
		}
	}
	for (const name of model.conflicts) {
		said.push({ where: name, text: "has two types" });
	}
	if (said.length === 0) return;
	for (const { field } of said) account.tell(field);
	const chosen = questions.ask(
		`These keys say more than what is read: ${said.map(({ where, text }) => `${where} ${quoted(text)}`).join("; ")}. What then?`,
		[
			"declare them as read, without it: what else they say is mine to add",
			"I send the contract again with each written as it is read, as in “{ title: string, copies: integer >= 1 }”",
		],
	);
	if (chosen === 1) {
		questions.resend.push(
			`the keys ${said.map(({ where }) => where).join(", ")}`,
		);
	} else {
		questions.assume(
			`Declared as read, without what else they say: ${said.map(({ where }) => where).join(", ")}.`,
		);
	}
}

/** Rule: a check before a write holds under concurrency only where the provider runs transactions one at a time. */
function ruleIsolation(
	decisions: readonly Decision[],
	questions: Questions,
	isolates: boolean,
): void {
	if (isolates) return;
	const checked = decisions.filter(({ checks }) => checks);
	if (checked.length === 0) return;
	const chosen = questions.ask(
		`The provider of this project is not known to run transactions one at a time, so two calls at once can both pass the check of ${checked.map(({ operation }) => operation.label).join(", ")}. What then?`,
		[
			"leave them out: I write them, with a unique key or in code",
			"serve them, knowing it",
		],
	);
	if (chosen === 1) return;
	for (const decision of checked) {
		decision.left ??=
			"its check does not hold under concurrency on this provider";
	}
}

/** Whether a value can be one of a key of this type: a value of the enum, a number, a text of its form. */
function fits(
	type: EntityField["type"],
	value: string | number | boolean,
): boolean {
	if (type === undefined) return typeof value === "string";
	if ("enum" in type) return type.enum.includes(String(value));
	if (!("base" in type)) return false;
	const text = typeof value === "string" ? value : undefined;
	const FORMS: Readonly<Record<string, RegExp>> = {
		text: /^/,
		slugText: /^[a-z0-9]+(?:-[a-z0-9]+)*$/,
		slug: /^[a-z0-9]+(?:-[a-z0-9]+)*$/,
		email: /^[^@\s]+@[^@\s]+$/,
		url: /^https?:\/\/\S+$/,
		date: /^\d{4}-\d{2}-\d{2}$/,
		dateTime: /^\d{4}-\d{2}-\d{2}T\S+$/,
	};
	if (type.base === "integer") return Number.isInteger(value);
	if (type.base === "number") return typeof value === "number";
	if (type.base === "boolean") return typeof value === "boolean";
	const form = FORMS[type.base];
	return text !== undefined && (form?.test(text) ?? false);
}

/**
 * Rule: a default of the line of an entity is written, and told; one that
 * does not fit the type of its key, as the name gives it, is asked, and never
 * written as it is.
 */
function ruleDefaults(
	model: Model,
	contract: HttpContract,
	questions: Questions,
): void {
	for (const [name, written] of contract.entities) {
		const entity = model.entities.get(name);
		if (!entity) continue;
		for (const { name: key, value } of written) {
			const field = entity.fields.get(key);
			if (value === undefined || !field) continue;
			const said = quoted(String(value));
			if (fits(field.type, value)) {
				questions.assume(
					`${entity.name}.${key} is ${said} when a create does not give it.`,
				);
				continue;
			}
			const chosen = questions.ask(
				`${entity.name}.${key} has the default ${said}, which its type does not take. What then?`,
				[
					"no default: a create gives it",
					"I send the contract again with one that fits",
				],
			);
			questions.afterwards(() => {
				delete field.value;
			});
			if (chosen === 1)
				questions.resend.push(`the default of ${entity.name}.${key}`);
		}
	}
}

/** The keys whose type nothing says, before any rule gives them one. */
const unsureTypes = (model: Model): readonly string[] =>
	[...model.entities.values()].flatMap((entity) =>
		[...entity.fields.values()]
			.filter(({ type }) => type === undefined)
			.map(({ name }) => `${entity.name}.${name}`),
	);

/** Rule: a key whose type nothing says is a text, unless the contract is sent again with it. */
function ruleTypes(unsure: readonly string[], questions: Questions): void {
	if (unsure.length === 0) return;
	const chosen = questions.ask(
		`The contract gives no type for ${unsure.join(", ")}. Is each a text?`,
		[
			"yes",
			`no: I send the contract again with the types, as in "{ ${unsure[0]?.split(".")[1]}: integer }"`,
		],
		0,
	);
	if (chosen === 1) questions.resend.push(`the type of ${unsure.join(", ")}`);
}
