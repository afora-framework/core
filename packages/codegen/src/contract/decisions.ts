import type { Entity, Model, Operation, Reference } from "./model";
import { quoted } from "./read";
import type { ContractError, ContractQuestion } from "./types";
import {
	isPersonalName,
	isSecretName,
	leastOf,
	mentions,
	saysHolds,
	saysLimit,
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
		const answer = this.answers.get(id)?.trim().toLowerCase();
		const chosen = answer ? LETTERS.indexOf(answer) : -1;
		const valid =
			answer?.length === 1 && chosen >= 0 && chosen < options.length;
		this.questions.push({
			id,
			ask,
			options: Object.fromEntries(
				options.map((option, index) => [LETTERS[index], option]),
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

	finish(): void {
		for (const change of this.later) change();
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
	return own.slice(0, 5);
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
function ruleTokenWord(decision: Decision, questions: Questions): void {
	const { route, label } = decision.operation;
	if (route.token.kind !== "other") return;
	const chosen = questions.ask(
		`${label} asks for ${quoted(route.token.word)}. Who is it?`,
		["any caller with a valid token", OTHER],
	);
	if (chosen === 1) decision.left = "who may call it is yours to write";
}

/**
 * Rule: a route with a token on one entity asks who may read it, or change
 * it: the caller who created it, through what it belongs to, or any. `owner`
 * in the contract decides it when there is one way to be the owner. Asked
 * once for all that read an entity and once for all that change it.
 */
function ruleAuthority(
	decisions: readonly Decision[],
	model: Model,
	questions: Questions,
): void {
	const reads = (decision: Decision) =>
		/^(get|list)$/.test(decision.operation.kind);
	for (const entity of model.entities.values()) {
		for (const read of [true, false]) {
			const about = decisions.filter(
				(decision) =>
					decision.operation.entity === entity &&
					/^(get|list|update|delete|action)$/.test(decision.operation.kind) &&
					reads(decision) === read &&
					!isPublic(decision.operation) &&
					decision.operation.route.token.kind !== "scopes",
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
				} else if (
					operation.route.token.kind === "owner" &&
					sources.length === 1
				) {
					decision.authority = sources[0] as Source;
					questions.assume(
						`${operation.label}: ${(sources[0] as Source).label}.`,
					);
				} else asked.push(decision);
			}
			if (asked.length === 0) continue;
			const onlyOwner = asked.every(
				({ operation }) => operation.route.token.kind === "owner",
			);
			const options = [
				...sources.map(({ label }) => label),
				...(onlyOwner ? [] : ["any caller with a valid token"]),
				OTHER,
			];
			const routes = asked.map(({ operation }) => operation.label).join(", ");
			const chosen = questions.ask(
				`Who may ${read ? "read" : "change"} ${/^([AEIO]|U(?!s|ni))/.test(entity.name) ? "an" : "a"} ${entity.name} (${routes})?`,
				options,
			);
			for (const decision of asked) {
				if (chosen === options.length - 1) {
					decision.left = "who may call it is yours to write";
				} else decision.authority = sources[chosen] ?? "any";
			}
		}
	}
}

/** Rule: a `create` with a token that names something of an owner asks whose it may be. */
function ruleNamed(
	decision: Decision,
	model: Model,
	questions: Questions,
): void {
	const { operation, named } = decision;
	const { entity, route, label } = operation;
	if (operation.kind !== "create" || !entity || isPublic(operation)) return;
	for (const reference of entity.references.values()) {
		const { entity: target, field } = reference;
		const sources =
			target === undefined
				? sourcesOf(entity, model).filter(({ claim }) => claim === field)
				: sourcesOf(target, model);
		if (sources.length === 0) continue;
		if (route.token.kind === "owner" && sources.length === 1) {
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
			"any caller with a valid token",
			OTHER,
		];
		const chosen = questions.ask(
			`Who may call ${label} for a given ${what}?`,
			options,
		);
		if (chosen === options.length - 1) {
			decision.left = "who may call it is yours to write";
		} else named.set(field, sources[chosen] ?? "any");
	}
}

/** Rule: a change with no token, beside routes that have one, is asked: it may have been left out. */
function rulePublicChange(
	decision: Decision,
	model: Model,
	questions: Questions,
): void {
	const { operation } = decision;
	if (
		!isPublic(operation) ||
		!/^(update|delete|action)$/.test(operation.kind) ||
		model.operations.every(isPublic)
	) {
		return;
	}
	const chosen = questions.ask(
		`${operation.label} asks for no token. May anyone call it?`,
		["yes, anyone", "no: I send the contract again, with its token"],
	);
	if (chosen === 1) questions.resend.push(`the token of ${operation.label}`);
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

/** Rule: a key that holds a secret by its name is asked, and is masked in every answer when it is one. */
function ruleSecret(entity: Entity, questions: Questions): void {
	for (const name of entity.fields.keys()) {
		if (!isSecretName(name)) continue;
		const chosen = questions.ask(
			`Is ${entity.name}.${name} a secret, masked in every answer?`,
			["yes", "no, callers read it"],
		);
		if (chosen === 0) entity.sensitive.add(name);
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
		[`only those whose ${state.field} is ${state.value}`, "all of them"],
	);
	return chosen === 0 ? { state } : {};
}

/**
 * Rule: a 409 or 422 that says a limit is reached is a count against it, in
 * the transaction of the call. One whole number on what the route names is
 * the limit; none or several, or a number in the text, is asked.
 */
function ruleLimit(
	decision: Decision,
	error: ContractError,
	model: Model,
	questions: Questions,
): void {
	const { operation } = decision;
	const entity = operation.entity as Entity;
	const { label, route } = operation;
	if (
		route.body?.fields.some(
			({ name }) => leastOf(name) !== undefined && wholeNumber(entity, name),
		)
	) {
		decision.left = `its ${error.status} compares an amount the caller sends, which steps do not add up: write it in code`;
		return;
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
	const certain =
		number !== undefined
			? undefined
			: known.length === 1
				? known[0]
				: said.length === 1 && said[0]?.known
					? said[0]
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
	if (only && said.length === 1 && references.length === 0 && statusOfUnique) {
		unique(only.name);
		return;
	}
	const of = (reference: Reference): string =>
		reference.entity?.name ?? reference.field;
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
	const { route, label, verb = "" } = operation;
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
	const refusal = route.errors.find(
		({ status }) => status === 409 || status === 422,
	);
	const initial = String(state.value ?? state.states[0]);
	let from: string | undefined;
	if (refusal) {
		const others = state.states.filter((name) => name !== state.to);
		if (others.length === 1) from = others[0];
		else {
			const options = [`only when it is ${initial}`, OTHER];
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

/** Whether an entity refers to something that belongs to someone. */
const namesOwned = (entity: Entity, model: Model): boolean =>
	[...entity.references.values()].some(
		({ entity: target }) => target && sourcesOf(target, model).length > 0,
	);

/** Rule: every error the contract lists is given by a rule, by afora itself, or asked. */
function ruleErrors(
	decision: Decision,
	model: Model,
	questions: Questions,
): void {
	const { operation } = decision;
	const { route, kind, entity } = operation;
	if (!entity || kind === "other") return;
	for (const error of route.errors) {
		const { status, text } = error;
		if (status === 400 || status >= 500 || decision.left?.includes("code"))
			continue;
		if (status === 401 && (kind === "login" || !isPublic(operation))) continue;
		if (status === 403 && !isPublic(operation)) {
			if (kind !== "create" || namesOwned(entity, model)) {
				decision.forbidden = true;
				continue;
			}
		}
		if (
			status === 404 &&
			(/^(get|update|delete|action)$/.test(kind) ||
				operation.parents.length > 0 ||
				entity.references.size > 0)
		) {
			continue;
		}
		if (kind === "action" && (status === 409 || status === 422)) continue;
		if (status === 409 || status === 422) {
			if (kind === "register") {
				const other = [...entity.fields.keys()].filter((name) =>
					mentions(text, name),
				);
				if (status === 409 && other.length === 0) continue;
				if (status === 409 && other.length === 1) {
					entity.unique.add(other[0] as string);
					questions.assume(
						`${entity.name}.${other[0]} is unique across every ${entity.name}: 409.`,
					);
					continue;
				}
			}
			if (kind === "create") {
				if (saysLimit(text)) {
					ruleLimit(decision, error, model, questions);
					continue;
				}
				if (saysTaken(text) || (status === 409 && text === "")) {
					ruleTaken(decision, error, model, questions);
					continue;
				}
			}
			if (kind === "update" && status === 409) {
				const said = (route.body?.fields ?? []).filter(({ name }) =>
					mentions(text, name),
				);
				const name = said[0]?.name;
				if (name !== undefined && said.length === 1) {
					const type = entity.fields.get(name)?.type;
					if (
						entity.unique.has(name) ||
						(type && "base" in type && type.base === "slug")
					) {
						continue;
					}
					// The same key refused when one is created: decided there.
					if (
						model.operations.some(
							(other) =>
								other.kind === "create" &&
								other.entity === entity &&
								other.route.errors.some((refused) =>
									mentions(refused.text, name),
								),
						)
					) {
						continue;
					}
					if (entity.references.size === 0) {
						entity.unique.add(name);
						questions.assume(
							`${entity.name}.${name} is unique across every ${entity.name}: 409.`,
						);
						continue;
					}
				}
			}
			if (kind === "delete" && status === 409 && saysHolds(text)) {
				if (childrenOf(entity, model).length > 0) continue;
			}
		}
		unhandled(decision, error, questions);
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
	const { entity, route, label } = operation;
	if (operation.kind !== "delete" || !entity) return;
	const children = childrenOf(entity, model);
	if (children.length === 0) return;
	const names = children.map((child) => child.entity.repository).join(" and ");
	if (route.errors.some(({ status }) => status === 409)) {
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

/** Runs the rules on `model`, with what was answered so far. */
export function decide(
	model: Model,
	answers: ReadonlyMap<string, string>,
	isolates: boolean,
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
		}),
	);
	const unsure = unsureTypes(model);
	ruleNoToken(model, questions);
	for (const decision of decisions) ruleTokenWord(decision, questions);
	ruleAuthority(decisions, model, questions);
	for (const decision of decisions) {
		ruleNamed(decision, model, questions);
		rulePublicChange(decision, model, questions);
		rulePersonal(decision, questions);
		ruleErrors(decision, model, questions);
		ruleAction(decision, questions);
		ruleChildren(decision, model, questions, cascades);
	}
	for (const entity of model.entities.values()) ruleSecret(entity, questions);
	ruleIsolation(decisions, questions, isolates);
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

/** Rule: a check before a write holds under concurrency only where the provider runs transactions one at a time. */
function ruleIsolation(
	decisions: readonly Decision[],
	questions: Questions,
	isolates: boolean,
): void {
	if (isolates) return;
	const checked = decisions.filter(({ operation }) =>
		operation.route.errors.some(
			({ status, text }) =>
				(operation.kind === "action" && (status === 409 || status === 422)) ||
				(operation.kind === "create" &&
					(saysLimit(text) ||
						((operation.entity?.references.size ?? 0) > 0 &&
							(status === 409 || saysTaken(text))))),
		),
	);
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
