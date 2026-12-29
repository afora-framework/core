import {
	type ChangedKey,
	changedBy,
	changedKeysOf,
	ensuredErrorOf,
	keptFromCaller,
	outcomeOfTry,
	type ResolvedSpec,
	type Spec,
} from "@afora/codegen";
import { lockLines } from "./held-rows";
import { type Reach, reachBeyond, reachesOf, shown } from "./reach";
import { isObject, keysWith, objects, strings, withInherited } from "./receipt";
import { createIn } from "./step-kind";
import { holdingCaller, keysOfCondition, leavesOf } from "./where-guarantees";

/**
 * What a spec holds that a change can take away without making it invalid:
 * who may call an operation, whose rows it reaches, its transaction, its 409s
 * and what a response masks. Each is a line, the same for the same guarantee,
 * so that two specs are compared line by line.
 */

type Json = Record<string, unknown>;

/** A complete spec and what it extends. */
export interface CheckedGuarantees {
	readonly spec: Spec;
	readonly extended: Readonly<Record<string, ResolvedSpec>>;
}

export interface Guarantees {
	readonly lost: readonly string[];
	readonly added: readonly string[];
}

/** The exceptions of the core that answer a 409 on their own. */
const CORE_CONFLICTS = [
	"RepositoryUniqueViolation",
	"RepositoryConcurrencyConflict",
	"UseCaseEntityConflict",
	"RepositoryDeleteRestricted",
	"RepositoryLimitExceeded",
	"IdempotencyKeyInUse",
];

/** A value of a step as a line shows it: a reference as it is, the rest as JSON. */
const text = (value: unknown): string =>
	typeof value === "string" && value.startsWith("$")
		? value
		: JSON.stringify(value);

/** The names `value` refers to: `event` for `"$event.organizerId"`. */
function namesIn(value: unknown): string[] {
	if (typeof value === "string") {
		return [...value.matchAll(/\$([A-Za-z_]\w*)/g)].map(
			([, name = ""]) => name,
		);
	}
	return typeof value === "object" && value !== null
		? Object.values(value).flatMap(namesIn)
		: [];
}

/** The keys of a name `value` refers to: `$event.organizerId`. */
const pathsIn = (value: unknown): string[] =>
	typeof value === "string"
		? (value.match(/\$[A-Za-z_]\w*(?:\.\w+)+/g) ?? [])
		: typeof value === "object" && value !== null
			? Object.values(value).flatMap(pathsIn)
			: [];

/** The kinds of step that write every row their `where` matches (#664). */
const MANY: readonly string[] = ["patchMany", "incrementMany", "deleteMany"];

/** What a use case does with the kind `verb` of a step: `finds`, `patches`. */
const plural = (verb: string): string =>
	MANY.includes(verb)
		? `runs ${verb} on`
		: verb.endsWith("ch")
			? `${verb}es`
			: `${verb}s`;

/** The keys of a step that hold values, not steps. */
const VALUES: ReadonlySet<string> = new Set([
	"args",
	"by",
	"cases",
	"catch",
	"collect",
	"create",
	"details",
	"each",
	"ensure",
	"from",
	"id",
	"input",
	"keys",
	"other",
	"params",
	"retry",
	"return",
	"returns",
	"set",
	"value",
	"values",
	"when",
	"where",
]);

/** A line of a step, and the conditions it runs under, the outer ones first. */
interface Line {
	readonly line: string;
	readonly under: readonly string[];
	/** The exceptions the step throws when it does not hold, when they are known. */
	readonly errors?: readonly string[] | undefined;
	/** Whether a `try` around it ends the use case when it does not hold. */
	readonly ends?: true;
}

/** How a list of a `try` is told. */
const TRIED = "in a try";

/**
 * The lines of the list of a `try`, at `depth` of `under`: one of a check
 * whose error its `catch` goes on after says so, as it no longer guards what
 * follows the `try`.
 */
const linesOfTry = (
	step: Json,
	lines: readonly Line[],
	depth: number,
): readonly Line[] =>
	lines.map((line) => {
		if (line.ends) return line;
		const outcomes = (line.errors ?? [undefined]).map((error) =>
			outcomeOfTry(step, error),
		);
		if (outcomes.every((outcome) => outcome === "returns")) {
			return { ...line, ends: true };
		}
		return !outcomes.includes("goes on")
			? line
			: {
					...line,
					under: line.under.with(depth, `${TRIED} that goes on without it`),
				};
	});

/**
 * The lists of steps a step holds, each with what says when it runs, and the
 * value of its case when it is one of `of`.
 */
function nestedIn(
	step: Json,
	told: (value: unknown) => string = text,
): [when: string, steps: readonly unknown[], value?: string][] {
	if (step.try !== undefined) {
		const handlers = Array.isArray(step.catch) ? step.catch : [];
		return [
			[TRIED, Array.isArray(step.try) ? step.try : []],
			...handlers
				.filter(isObject)
				.map((handler): [string, readonly unknown[]] => [
					[
						`after ${strings(handler.on).join(" or ") || "an error"} in a try`,
						...(handler.when === undefined
							? []
							: [`when ${told(handler.when)}`]),
					].join(" "),
					Array.isArray(handler.steps) ? handler.steps : [],
				]),
		];
	}
	const base =
		step.each !== undefined
			? `each of ${text(step.each)}`
			: step.cases !== undefined
				? `case of ${told(step.cases)}`
				: "inside a step";
	return Object.entries(step).flatMap(
		([key, held]): [string, readonly unknown[], string?][] => {
			if (VALUES.has(key)) return [];
			if (Array.isArray(held)) {
				return [[key === "steps" ? base : `${base}: ${key}`, held]];
			}
			return isObject(held)
				? Object.entries(held).flatMap(
						([name, steps]): [string, readonly unknown[], string?][] =>
							Array.isArray(steps)
								? [[`${base}: ${JSON.stringify(name)}`, steps, name]]
								: [],
					)
				: [];
		},
	);
}

/**
 * The lines of the lists of a step. With `of`, a line of `default` names the
 * cases that do not have it, since a value given its own case leaves
 * `default`; a case with the same line as `default` adds nothing to it.
 * `depth` is where `under` says which list a line is in.
 */
function linesOfCases(
	lists: readonly {
		readonly when: string;
		readonly value: string | undefined;
		readonly lines: readonly Line[];
	}[],
	depth: number,
): Line[] {
	const same = ({ line, under }: Line) =>
		JSON.stringify([line, under.filter((_, at) => at !== depth)]);
	const cases = lists.flatMap(({ value, lines }) =>
		value === undefined ? [] : [{ value, has: new Set(lines.map(same)) }],
	);
	const rest = lists.find(({ value }) => value === undefined);
	if (cases.length === 0 || rest === undefined) {
		return lists.flatMap(({ lines }) => lines);
	}
	const byDefault = new Set(rest.lines.map(same));
	return lists.flatMap(({ value, when, lines }) => {
		if (value !== undefined) {
			return lines.filter((line) => !byDefault.has(same(line)));
		}
		return lines.map((line) => {
			const without = cases
				.filter(({ has }) => !has.has(same(line)))
				.map((other) => JSON.stringify(other.value))
				.sort();
			return without.length === 0
				? line
				: {
						...line,
						under: line.under.with(
							depth,
							`${when} other than ${without.join(", ")}`,
						),
					};
		});
	});
}

/** What gives a step its name (`as`): the values it reads, and how it is told. */
function loadedBy(step: Json): { read: unknown; told: string } | undefined {
	const call = (what: string, args: unknown) => ({
		read: args,
		told: `${what}(${(Array.isArray(args) ? args : [args])
			.filter((arg) => arg !== undefined)
			.map(text)
			.join(", ")})`,
	});
	if (step.find !== undefined) return call(`${step.find}`, step.args);
	if (step.call !== undefined) return call(`${step.call}`, step.input);
	if (step.service !== undefined) return call(`${step.service}`, step.args);
	if (step.run !== undefined) {
		return call(`run ${text(step.fn ?? step.run)}`, step.args);
	}
	if (step.invoke !== undefined) {
		return call(`${step.invoke}.${step.method}`, step.args);
	}
	return step.each === undefined
		? undefined
		: {
				read: [step.each, step.collect],
				told: `each of ${text(step.each)} gives ${text(step.collect)}`,
			};
}

/** Gives a declaration of the spec, a repository or a use case, by its name. */
type Declared = Parameters<typeof changedKeysOf>[1];

/** What a use case asks of its caller, for the ones that call it. */
interface Asked {
	/** The exceptions it refuses a caller with, when they are known. */
	readonly errors: readonly string[] | undefined;
	/** The keys it compares with the caller, and the entities it finds them in. */
	readonly keys: ReadonlySet<string>;
	readonly entities: ReadonlySet<string>;
}

/** What the steps of a use case are read with. */
interface Reading {
	/** The exceptions that answer a 409. */
	readonly conflicts: ReadonlySet<string>;
	readonly declared: Declared;
	/** What the use case with the name asks of its caller; `undefined` when nothing. */
	readonly asked: (name: string) => Asked | undefined;
}

/** The keys a condition at `path` of a step is on: `ownerId` for `0.where.ownerId`, or for `findByOwnerId`. */
function conditionOf(step: Json, path: string): string[] {
	const keys = keysOfCondition(path);
	if (keys !== undefined) return keys;
	const key = /\.find(?:Many|Page|Cursor)?By([A-Z]\w*)$/.exec(
		String(step.find),
	)?.[1];
	// The row an id finds is the same whatever was written to it.
	return key === undefined || key === "Id"
		? []
		: [`${key.slice(0, 1).toLowerCase()}${key.slice(1)}`];
}

/** Whether a line says something of who calls. */
const ofCaller = (line: string): boolean => /^(owner|access): /.test(line);

/**
 * What the steps of the use case `name` check: who calls, and what is a 409
 * (`conflicts` has the exceptions that are one). A line has what is compared
 * and what it runs under, so that a check of something else, or one that is
 * skipped more often, is another line. A name loaded by the caller (`me`, of
 * `findById($context.userId)`) counts as the caller. `asked` is what it asks
 * of its caller, for a use case that calls it.
 */
function stepsRead(
	name: string,
	useCase: Json,
	{ conflicts, declared, asked }: Reading,
): { readonly lines: string[]; readonly asked: Asked } {
	const { implementation, dependencies } = useCase;
	const lines: Line[] = [];
	const keys = new Set<string>();
	const entities = new Set<string>();
	const changed = changedKeysOf(useCase, declared);
	const after = (set: readonly ChangedKey[]): string => {
		const told = set.map(({ key, value: given, under }) =>
			[`${key} = ${text(given)}`, ...under].join(" "),
		);
		return told.length === 0 ? "" : `, after ${[...new Set(told)].join(", ")}`;
	};
	/** The keys in `value` that a step before `step` set, and to what: comparing them no longer says what the row held. */
	const setBefore = (step: Json, value: unknown): string =>
		after(pathsIn(value).flatMap((path) => changed(step, path)));
	/** The same of the keys a condition of `step` picks rows by. */
	const pickedAfter = (step: Json, verb: string, path: string): string => {
		if (verb !== "find" && verb !== "patch" && !MANY.includes(verb)) return "";
		const [repository = ""] = String(step[verb]).split(".");
		const picked = conditionOf(step, path);
		for (const key of picked) keys.add(key);
		return after(changed.picked(step, repository, picked));
	};
	let callers = new Set(["context"]);
	/** What each name was loaded by, after what loaded the names it was given. */
	let loaded = new Map<string, readonly string[]>();
	/** The conditions under which an earlier step already ended the use case. */
	let ended: readonly string[] = [];
	const readsCaller = (value: unknown) =>
		namesIn(value).some((held) => callers.has(held));
	/** What loaded the names in `value`, and those they were loaded with. */
	const sourcesOf = (value: unknown): string[] => [
		...new Set(namesIn(value).flatMap((held) => loaded.get(held) ?? [])),
	];
	const load = (as: string, value: unknown, by: string) =>
		loaded.set(as, [...sourcesOf(value), `$${as} = ${by}`]);
	const visit = (steps: unknown, within: readonly string[]): void => {
		for (const step of Array.isArray(steps) ? steps : []) {
			if (!isObject(step)) continue;
			const said = (value: unknown) =>
				`${text(value)}${setBefore(step, value)}`;
			const runs =
				step.when === undefined
					? within
					: [...within, `when ${said(step.when)}`];
			const under = [...runs, ...ended];
			const ensured = ensuredErrorOf(step);
			let thrown = ensured === undefined ? undefined : [ensured];
			for (const reached of [
				step.find,
				step.patch,
				...MANY.map((kind) => step[kind]),
			]) {
				if (typeof reached !== "string") continue;
				entities.add(changed.entityOf(reached.split(".")[0] ?? ""));
			}
			/** `compared` has the values whose sources the line tells. */
			const tell = (line: string, compared?: unknown) => {
				const known = sourcesOf(compared);
				lines.push({
					line: known.length > 0 ? `${line}, with ${known.join(", ")}` : line,
					under,
					errors: thrown,
				});
			};
			const caller = (value: unknown, query = false) => {
				const leaves = leavesOf(value, "", true);
				const callers = leaves.filter(([, leaf]) => readsCaller(leaf));
				return query ? holdingCaller(callers, leaves) : callers;
			};
			if (step.ensure !== undefined) {
				const compared =
					typeof step.ensure === "string"
						? [step.value, step.other].filter((side) => side !== undefined)
						: [step.ensure];
				const check = `ensures ${[
					...(typeof step.ensure === "string" ? [step.ensure] : []),
					compared.map(text).join(", "),
				].join(" ")}${setBefore(step, compared)}`;
				const error = isObject(step.error) ? step.error.core : step.error;
				if (step.ensure === "holds") tell(`access: ${name} ${check}`);
				else if (readsCaller(compared)) {
					for (const path of pathsIn(compared)) {
						for (const key of path.split(".").slice(1)) keys.add(key);
					}
					tell(`owner: ${name} ${check}`, compared);
				}
				if (typeof error === "string" && conflicts.has(error)) {
					tell(`409: ${name} ${check}, ${error}`, compared);
				}
			}
			for (const [caught, to] of Object.entries(
				isObject(step.catch) ? step.catch : {},
			)) {
				const error = isObject(to) ? to.core : to;
				if (typeof error === "string" && conflicts.has(error)) {
					thrown = [error];
					tell(`409: ${name} catches ${caught}, ${error}`);
				}
			}
			if (step.ensure === undefined) thrown = undefined;
			if (typeof step.call === "string" && isObject(dependencies)) {
				const called = String(dependencies[step.call]);
				const asks = asked(called);
				if (asks !== undefined) {
					const caught = isObject(step.catch) ? step.catch : {};
					thrown = asks.errors?.map((error) => {
						const to = Object.hasOwn(caught, error) ? caught[error] : error;
						return String(isObject(to) ? to.core : to);
					});
					const set = changed
						.written(step)
						.filter(
							({ to, at }) =>
								asks.entities.has(to) && at.some((key) => asks.keys.has(key)),
						);
					tell(
						`owner: ${name} calls ${called}, which reads its caller${after(set)}`,
					);
					thrown = undefined;
					for (const key of asks.keys) keys.add(key);
					for (const entity of asks.entities) entities.add(entity);
				}
			}
			for (const [verb, value] of [
				["find", step.args],
				["call", step.input],
				["service", step.args],
				["invoke", step.args],
				["enqueue", step.input],
				["run", step.args],
				["build", step.values],
				["increment", { id: step.id, by: step.by, create: step.create }],
				["patch", { id: step.id, set: step.set, where: step.where }],
				["patchMany", { set: step.set, where: step.where }],
				["incrementMany", { by: step.by, where: step.where }],
				["deleteMany", { where: step.where }],
			] as const) {
				if (step[verb] === undefined) continue;
				for (const [path, leaf] of caller(
					value,
					verb === "find" || verb === "patch" || MANY.includes(verb),
				)) {
					tell(
						`owner: ${name} ${plural(verb)} ${step[verb]} with ${path === "" ? "" : `${path} = `}${text(leaf)}${pickedAfter(step, verb, path)}`,
					);
				}
			}
			for (const [path, leaf] of caller(step.include, true)) {
				tell(`owner: ${name} ${step.find} includes ${path} = ${text(leaf)}`);
			}
			for (const [key, value] of changedBy(step)) {
				if (!readsCaller(value)) continue;
				tell(
					`owner: ${name} sets ${text(step.change)}.${key} = ${text(value)}`,
				);
			}
			if (step.each !== undefined) {
				const item = typeof step.item === "string" ? step.item : "item";
				if (readsCaller(step.each)) callers.add(item);
				else callers.delete(item);
				load(item, step.each, `each of ${said(step.each)}`);
			}
			visitNested(step, runs, said);
			if (typeof step.as === "string") {
				const by = loadedBy(step);
				if (by !== undefined && readsCaller(by.read)) callers.add(step.as);
				else callers.delete(step.as);
				if (by === undefined) loaded.delete(step.as);
				else load(step.as, by.read, `${by.told}${setBefore(step, by.read)}`);
			}
			if (step.return !== undefined && runs.length > 0) {
				ended = [...ended, `unless it returned ${runs.join("; ")}`];
			}
		}
	};
	/**
	 * The lists of steps `step` holds. One of them runs, so what one names or
	 * returns says nothing of the others.
	 */
	const visitNested = (
		step: Json,
		runs: readonly string[],
		said: (value: unknown) => string,
	): void => {
		const before = { callers, loaded, ended };
		const start = lines.length;
		const returned: string[] = [];
		const lists = nestedIn(step, said).map(([when, held, value]) => {
			callers = new Set(before.callers);
			loaded = new Map(before.loaded);
			ended = before.ended;
			const from = lines.length;
			visit(held, [...runs, when]);
			returned.push(...ended.slice(before.ended.length));
			const told = lines.slice(from);
			return {
				when,
				value,
				lines:
					when === TRIED && step.try !== undefined
						? linesOfTry(step, told, runs.length)
						: told,
			};
		});
		// The `collect` of an `each` reads what its steps name.
		if (step.each === undefined) ({ callers, loaded } = before);
		ended = [...before.ended, ...returned.sort()];
		lines.splice(start, lines.length, ...linesOfCases(lists, runs.length));
	};
	visit(isObject(implementation) ? implementation.steps : [], []);
	const errors = lines.flatMap(({ line, errors, ends }) =>
		ofCaller(line) && !ends ? (errors ?? []) : [],
	);
	return {
		lines: lines.map(({ line, under }) =>
			under.length > 0 ? `${line} (${under.join("; ")})` : line,
		),
		asked: {
			errors: errors.length > 0 ? [...new Set(errors)] : undefined,
			keys,
			entities,
		},
	};
}

/** Who may call the use case `name`, as its `access` says. */
function accessLines(name: string, access: unknown): string[] {
	if (!isObject(access) || access.public === true) return [];
	return [
		`access: ${name} needs a caller`,
		...strings(access.scopes).map((scope) => `access: ${name} needs ${scope}`),
		...Object.entries(isObject(access.context) ? access.context : {}).map(
			([key, claim]) => `access: ${name} takes ${key} from ${claim}`,
		),
		...(isObject(access.owner)
			? [
					`owner: ${name} by input ${access.owner.input} = ${access.owner.claim ?? "subject"}`,
				]
			: []),
		...(isObject(access.tenant)
			? [`access: ${name} in the tenant ${access.tenant.context}`]
			: []),
		...(access.verified === true
			? [`access: ${name} needs a verified email`]
			: []),
		...(access.secondFactor === true
			? [`access: ${name} needs a second factor`]
			: []),
	];
}

/** Whose rows the standard use case `name` reaches: its option `owner`. */
function ownerLines(name: string, { options }: Json): string[] {
	const owner = isObject(options) ? options.owner : undefined;
	return isObject(owner)
		? [`owner: ${name} by ${owner.key ?? "ownerId"} = ${owner.context}`]
		: [];
}

/** What a standard use case of signing in checks: the email it proves, and the sessions it can end. */
function signInLines(name: string, { generic, options }: Json): string[] {
	if (typeof generic !== "string" || !isObject(options)) return [];
	return [
		...(generic === "login" && options.verified === true
			? [`session: ${name} needs a verified email`]
			: []),
		...(typeof options.verified === "string"
			? [`owner: ${name} needs an email proven in ${options.verified}`]
			: []),
		...(typeof options.sessions === "string"
			? [
					["changePassword", "passwordResetFinish"].includes(generic)
						? `session: ${name} ends every one in ${options.sessions}`
						: `session: ${name} keeps each in ${options.sessions}`,
				]
			: []),
		...(typeof options.factors === "string"
			? [
					["login", "emailLinkFinish", "oauthCallback"].includes(generic)
						? `session: ${name} asks for a second factor in ${options.factors}`
						: `session: ${name} takes a second factor in ${options.factors}`,
				]
			: []),
	];
}

/** What a team keeps: who owns it, what manages it, and what each other role cannot do. */
function teamLines(
	name: string,
	{ roles, owner, manage, keys, verified }: Json,
): string[] {
	const scopesOf = (role: unknown): unknown[] => {
		const scopes = isObject(roles) ? roles[String(role)] : undefined;
		return Array.isArray(scopes) ? scopes : [];
	};
	return [
		`team: ${name} always has a member with the role ${owner}`,
		`team: ${name} is managed with ${manage}`,
		...(keys === undefined
			? []
			: [`team: ${name} ends the keys of who leaves it, in ${keys}`]),
		...(verified === undefined
			? []
			: [`team: ${name} shows invitations to an email proven in ${verified}`]),
		...Object.keys(isObject(roles) ? roles : {}).flatMap((role) =>
			scopesOf(owner)
				.filter((scope) => !scopesOf(role).includes(scope))
				.map((scope) => `team: ${name} keeps ${scope} from the role ${role}`),
		),
	];
}

/** How long a token or a link lives when `expiresIn` is absent, in seconds. */
const DEFAULT_LIFE = 900;
/** The same for an invitation. */
const INVITATION_LIFE = 604_800;

/** How long what a standard use case issues lives, in seconds, by what it is. */
function livesOf(name: string, { generic, options }: Json): [string, number][] {
	const given = isObject(options) ? options : {};
	const life = (what: string, value: unknown): [string, number][] =>
		typeof value === "number"
			? [[`session: ${name} gives ${what}`, value]]
			: [];
	if (generic === "emailLinkStart") {
		return life("a link", given.expiresIn ?? DEFAULT_LIFE);
	}
	if (generic === "passwordResetStart") {
		return life(
			"a link",
			given.expiresIn === undefined ? DEFAULT_LIFE : secondsOf(given.expiresIn),
		);
	}
	const verifies: Readonly<Record<string, [unknown, number]>> = {
		emailVerifyStart: [given.expiresIn, 86_400],
		changeEmail: [given.expiresIn, 3_600],
		...(isObject(given.verify)
			? { register: [given.verify.expiresIn, 86_400] }
			: {}),
	};
	const verify = Object.hasOwn(verifies, generic as string)
		? verifies[generic as string]
		: undefined;
	if (verify !== undefined) {
		const [expiresIn, usual] = verify;
		return life(
			"a link",
			expiresIn === undefined ? usual : secondsOf(expiresIn),
		);
	}
	if (generic === "teamInvite") {
		return life("an invitation", given.expiresIn ?? INVITATION_LIFE);
	}
	if (generic === "apiKeyCreate") {
		// With no `maxLife` a key may have no end: longer than any.
		const { maxLife } = given;
		return life(
			"an API key",
			maxLife === undefined ? Number.POSITIVE_INFINITY : secondsOf(maxLife),
		);
	}
	const { token } = given;
	if (
		![
			"login",
			"refresh",
			"emailLinkFinish",
			"oauthCallback",
			"loginVerify",
		].includes(String(generic))
	) {
		return [];
	}
	if (!isObject(token)) return [];
	return [
		...life("a token", token.expiresIn ?? DEFAULT_LIFE),
		...life(
			"a refresh token",
			isObject(token.refresh) ? token.refresh.expiresIn : undefined,
		),
	];
}

/** How many calls a window of `seconds` takes. */
interface Limit {
	readonly max: number;
	readonly seconds: number;
}

const SECONDS: Readonly<Record<string, number>> = {
	days: 86_400,
	hours: 3_600,
	minutes: 60,
	seconds: 1,
};

const secondsOf = (window: unknown): number =>
	Object.entries(isObject(window) ? window : {}).reduce(
		(sum, [unit, amount]) => sum + Number(amount) * (SECONDS[unit] ?? 0),
		0,
	);

/** What the option `attempts` of a standard use case and the `limits` of any limit, by what they count. */
function limitsOf(
	name: string,
	{ generic, options, limits }: Json,
): [string, Limit][] {
	const attempts = isObject(options) ? options.attempts : undefined;
	const limitOf = ({ max, window }: Json): Limit => ({
		max: Number(max),
		seconds: secondsOf(window),
	});
	const counts = Array.isArray(limits) ? limits.filter(isObject) : [];
	const pathsOf = ({ by }: Json): unknown[] => [
		...(by === undefined ? [] : [by].flat()),
		// The wrong passwords and codes, whoever gives them.
		...([
			"changePassword",
			"changeEmail",
			"loginVerify",
			"oauthLinkStart",
		].includes(String(generic)) || String(generic).startsWith("totp")
			? ["account"]
			: []),
	];
	const perOf = ({ per }: Json) =>
		(Array.isArray(per) ? [...per].sort() : [per]).join(" and ");
	return [
		...(typeof generic === "string" && isObject(attempts)
			? pathsOf(attempts).map((path): [string, Limit] => [
					`limit: ${name} by ${path}`,
					limitOf(attempts),
				])
			: []),
		// Several of one key, as a minute and a day, are told apart by their order.
		...counts.map((limit, index): [string, Limit] => {
			const per = perOf(limit);
			const same = counts
				.slice(0, index)
				.filter((other) => perOf(other) === per).length;
			return [
				`limit: ${name} per ${per}${same === 0 ? "" : ` (${same + 1})`}`,
				limitOf(limit),
			];
		}),
	];
}

/** The kinds of step that take a `catch`. */
const CATCHING = [
	"find",
	"create",
	"update",
	"delete",
	"restore",
	"increment",
	"patch",
	"patchMany",
	"incrementMany",
	"deleteMany",
	"call",
	"service",
	"run",
] as const;

/** The steps of one kind, those over one entity when it is a repository they name, and what each `catch` of them maps. */
interface Caught {
	/** How the steps are told. */
	readonly told: string;
	readonly steps: number;
	/** How many of them throw `error` as far as the spec says. */
	readonly throwing: (error: string) => number;
	/** The 409s one of them may throw, whatever is around it. */
	readonly throws: ReadonlySet<string>;
	readonly errors: readonly {
		readonly from: string;
		readonly to: unknown;
		/** Whether a `try` takes it, and not the step, from one that throws it as the spec says. */
		readonly tried?: true;
	}[];
}

/** Gives the exceptions that answer a 409 and that a step of `kind` may throw. */
type Throws = (
	step: Json,
	kind: (typeof CATCHING)[number],
	useCase: Json,
) => readonly string[];

/** The entries of the `catch` of a `try` that may take `error`: up to the first with no `when`, the only one that does. */
function entriesFor({ catch: entries }: Json, error: string): Json[] {
	const named = (Array.isArray(entries) ? entries : [])
		.filter(isObject)
		.filter(({ on }) => !Array.isArray(on) || on.includes(error));
	const last = named.findIndex(({ when }) => when === undefined);
	return last < 0 ? named : named.slice(0, last + 1);
}

/**
 * The 409s one of which the steps of an entry always throw: they start with
 * an `ensure` that cannot hold, or with others that throw a 409 before it.
 * Any other step may throw something else first.
 */
function alwaysThrown(
	{ steps }: Json,
	conflicts: ReadonlySet<string>,
): readonly string[] | undefined {
	const thrown: string[] = [];
	for (const step of Array.isArray(steps) ? steps : []) {
		const error = isObject(step) ? ensuredErrorOf(step) : undefined;
		if (error === undefined || !conflicts.has(error)) return undefined;
		thrown.push(error);
		const never =
			(step.ensure === "true" && step.value === false) ||
			(step.ensure === "false" && step.value === true);
		if (never && step.when === undefined) return thrown;
	}
	return undefined;
}

/**
 * What becomes of a 409 `error` inside `tries`, the innermost first: whether
 * the steps after one of them may go on, or it may return, in place of the
 * 409. An entry that always throws a 409 still answers one.
 */
function outcomeIn(
	tries: readonly Json[],
	error: string,
	conflicts: ReadonlySet<string>,
): ReturnType<typeof outcomeOfTry> {
	let errors = new Set([error]);
	for (const tried of tries) {
		const next = new Set<string>();
		let returns = false;
		for (const held of errors) {
			const entries = entriesFor(tried, held);
			for (const { steps, ...entry } of entries) {
				const thrown = alwaysThrown({ steps }, conflicts);
				if (thrown === undefined) {
					// Its `when` may hold, so what its steps do counts.
					const alone = { catch: [{ steps }] };
					if (outcomeOfTry(alone, held) !== "returns") return "goes on";
					returns = true;
				}
				for (const other of thrown ?? []) next.add(other);
				// None may take it, as with every entry under a `when`.
				if (entry.when !== undefined) next.add(held);
			}
			if (entries.length === 0) next.add(held);
		}
		if (returns) return "returns";
		errors = next;
	}
	return "passes";
}

/** The steps of a use case that may catch an error, each with the `try` steps it is in, the innermost first. */
function triedStepsOf({ implementation }: Json): [Json, readonly Json[]][] {
	const all: [Json, readonly Json[]][] = [];
	const visit = (steps: readonly unknown[], tries: readonly Json[]): void => {
		for (const step of steps) {
			if (!isObject(step)) continue;
			all.push([step, tries]);
			for (const [when, held] of nestedIn(step)) {
				visit(held, when === TRIED ? [step, ...tries] : tries);
			}
		}
	};
	const steps = isObject(implementation) ? implementation.steps : [];
	visit(Array.isArray(steps) ? steps : [], []);
	return all;
}

/** Whether `step` is of `kind`, one of those that take a `catch`. */
const isKind = (step: Json, kind: (typeof CATCHING)[number]): boolean =>
	(kind === "create" ? createIn(step) : step[kind]) !== undefined;

const caughtBy = (step: Json): [from: string, to: unknown][] =>
	Object.entries(isObject(step.catch) ? step.catch : {}).map(([from, to]) => [
		from,
		isObject(to) ? to.core : to,
	]);

/** What a step of `kind` names: a repository, a use case, a service or a function. */
const namedBy = (step: Json, kind: (typeof CATCHING)[number]): string => {
	const named = shown(kind === "create" ? createIn(step) : step[kind]);
	return kind === "find" ? (named.split(".")[0] ?? "") : named;
};

/** The kinds of step that name a use case or code: another one may do the same. */
const CODE: readonly string[] = ["call", "service", "run"];

/** The steps of a use case that may catch an error, by their kind and, when they name a repository, its entity. */
function caughtIn(
	name: string,
	useCase: Json,
	{ conflicts, declared }: Omit<Reading, "asked">,
	throws: Throws,
): [string, Caught][] {
	const dependencies = isObject(useCase.dependencies)
		? useCase.dependencies
		: {};
	/** Whether a step runs code, which may throw any 409 the spec declares. */
	const isCode = (step: Json, kind: (typeof CATCHING)[number]): boolean => {
		const called =
			kind === "call"
				? declared(shown(dependencies[namedBy(step, kind)]))?.implementation
				: undefined;
		return (
			kind === "service" ||
			kind === "run" ||
			(isObject(called) && called.import !== undefined)
		);
	};
	const all = triedStepsOf(useCase);
	return CATCHING.flatMap((kind) => {
		const some = all.filter(([step]) => isKind(step, kind));
		const groups = Map.groupBy(some, ([step]) => {
			if (CODE.includes(kind)) return "";
			const named = namedBy(step, kind);
			const declaration = shown(dependencies[named] ?? named);
			return shown(declared(declaration)?.entity ?? declaration);
		});
		return [...groups].map(([over, held]): [string, Caught] => [
			JSON.stringify([name, kind, over]),
			{
				told: `${name} ${plural(kind)}`,
				steps: held.length,
				throwing: (error) =>
					held.filter(
						([step]) =>
							isCode(step, kind) ||
							throws(step, kind, useCase).includes(error) ||
							caughtBy(step).some(([from]) => from === error),
					).length,
				throws: new Set(
					held.flatMap(([step]) => [...throws(step, kind, useCase)]),
				),
				errors: held.flatMap(([step, tries]) => {
					const caught = caughtBy(step);
					const thrownHere = new Set(throws(step, kind, useCase));
					const thrown =
						tries.length === 0
							? []
							: [
									...new Set([
										...thrownHere,
										// Known only when an entry of the `try` names it.
										...(isCode(step, kind)
											? namedIn(tries).filter((error) => conflicts.has(error))
											: []),
									]),
								];
					return [
						...caught.map(([from, to]) => ({ from, to })),
						...thrown.flatMap((from) => {
							const entry = caught.find(([error]) => error === from);
							const to = entry === undefined ? from : entry[1];
							if (typeof to !== "string" || !conflicts.has(to)) return [];
							const outcome = outcomeIn(tries, to, conflicts);
							// The line of a step that catches one as a 409 says when a `try` goes on.
							return outcome === "passes" ||
								(entry !== undefined && outcome === "goes on")
								? []
								: [
										thrownHere.has(from)
											? { from, to: undefined, tried: true as const }
											: { from, to: undefined },
									];
						}),
					];
				}),
			},
		]);
	});
}

/** The exceptions the entries of `tries` name that are not of the core. */
const namedIn = (tries: readonly Json[]): string[] =>
	tries
		.flatMap(({ catch: entries }) => (Array.isArray(entries) ? entries : []))
		.flatMap((entry) => (isObject(entry) ? strings(entry.on) : []))
		.filter((error) => !CORE_CONFLICTS.includes(error));

/**
 * What tells the 409s a step may throw: a key that is unique, an entity that
 * is versioned and a parent that is kept, and those of a use case it calls.
 */
function throwsOf(
	spec: Json,
	{ conflicts, declared }: Omit<Reading, "asked">,
): Throws {
	const properties = isObject(spec.properties) ? spec.properties : {};
	const unique = new Set<unknown>();
	const versioned = new Set<unknown>();
	for (const [name, entity] of objects(spec.entities)) {
		if (keysWith(entity, "unique", properties).length > 0) unique.add(name);
		if (entity.versioned === true) versioned.add(name);
	}
	const kept = new Set(
		objects(spec.repositories).flatMap(([, { parents }]) =>
			objects(parents)
				.filter(([, { onDelete }]) => onDelete === "restrict")
				.map(([, { repository }]) => declared(shown(repository))?.entity),
		),
	);
	const byKind = (kind: string, entity: unknown): string[] =>
		[
			...(["create", "update", "restore", "increment", "patch"].includes(
				kind,
			) && unique.has(entity)
				? ["RepositoryUniqueViolation"]
				: []),
			...(["update", "delete", "restore"].includes(kind) &&
			versioned.has(entity)
				? ["RepositoryConcurrencyConflict"]
				: []),
			...(kind === "delete" && kept.has(entity)
				? ["RepositoryDeleteRestricted"]
				: []),
			...(MANY.includes(kind) ? ["RepositoryLimitExceeded"] : []),
		].filter((error) => conflicts.has(error));
	const ofUseCases = new Map<Json, readonly string[]>();
	const throwsIn = (useCase: Json): readonly string[] => {
		const known = ofUseCases.get(useCase);
		if (known !== undefined) return known;
		ofUseCases.set(useCase, []);
		const { generic, repository, options } = useCase;
		const errors = isObject(options) ? options.errors : undefined;
		const thrown =
			generic === undefined
				? triedStepsOf(useCase).flatMap(([step, tries]) => {
						const caught = new Map(caughtBy(step));
						const ensured = ensuredErrorOf(step);
						return [
							...(ensured === undefined ? [] : [ensured]),
							...CATCHING.filter((kind) => isKind(step, kind)).flatMap((kind) =>
								throws(step, kind, useCase).map((error) =>
									caught.has(error) ? caught.get(error) : error,
								),
							),
							...caught.values(),
						].filter(
							(error): error is string =>
								typeof error === "string" &&
								conflicts.has(error) &&
								outcomeIn(tries, error, conflicts) === "passes",
						);
					})
				: [
						...byKind(
							generic === "register" ? "create" : shown(generic),
							declared(shown(repository))?.entity,
						),
						...(generic === "register" ? ["UseCaseEntityConflict"] : []),
						...Object.values(isObject(errors) ? errors : {}).map((error) =>
							shown(isObject(error) ? error.core : error),
						),
					].filter((error) => conflicts.has(error));
		const all = [...new Set(thrown)];
		ofUseCases.set(useCase, all);
		return all;
	};
	const throws: Throws = (step, kind, { dependencies }) => {
		const named = namedBy(step, kind);
		const declaration = declared(
			shown(isObject(dependencies) ? dependencies[named] : named),
		);
		if (declaration === undefined) return [];
		return kind === "call"
			? throwsIn(declaration)
			: byKind(kind, declaration.entity);
	};
	return throws;
}

/** The use cases of a spec by name, those a command makes in place by `Command.operation`. */
const useCasesOf = (spec: Json): [string, Json][] => [
	...objects(spec.useCases),
	...objects(spec.commands).flatMap(([command, { useCases }]) =>
		objects(useCases).map(([operation, useCase]): [string, Json] => [
			`${command}.${operation}`,
			useCase,
		]),
	),
];

/** How the sinks of an output read who calls: each setting of their `auth`. */
const authLines = (output: string, { pipe }: Json): string[] =>
	(Array.isArray(pipe) ? pipe : []).flatMap((stage) => {
		const options = isObject(stage) ? stage.options : undefined;
		const auth = isObject(options) ? options.auth : undefined;
		return auth === undefined
			? []
			: leavesOf(auth).map(
					([path, value]) =>
						`access: ${output} reads callers with ${path === "" ? "" : `${path} = `}${text(value)}`,
				);
	});

/** What answers a 409: exceptions, the steps that throw them, and what repositories refuse. */
function conflictLines(spec: Json): {
	lines: string[];
	/** The exceptions that answer one. */
	names: ReadonlySet<string>;
} {
	const outputs = objects(spec.outputs);
	const answers = outputs.flatMap(([output, { statuses }]) =>
		Object.entries(isObject(statuses) ? statuses : {}).map(
			([name, status]) => ({ output, name, status }),
		),
	);
	const conflicts = answers.filter(({ status }) => status === 409);
	const listed = new Set(answers.map(({ name }) => name));
	const own = objects(spec.exceptions)
		.filter(([name, { status }]) => status === 409 && !listed.has(name))
		.map(([name]) => name);
	/** Whether an output gives an exception of the core, a 409 on its own, another status. */
	const remapped = (name: string) =>
		answers.some((answer) => answer.name === name && answer.status !== 409);
	const names = new Set([
		...conflicts.map(({ name }) => name),
		...own,
		...CORE_CONFLICTS.filter((name) => !remapped(name)),
	]);
	const properties = isObject(spec.properties) ? spec.properties : {};
	const repositories = objects(spec.repositories);
	const stored = new Set(repositories.map(([, { entity }]) => entity));
	const entities = objects(spec.entities).filter(([name]) => stored.has(name));
	const lines = [
		...conflicts.map(({ output, name }) => `409: ${name} in ${output}`),
		...own.map((name) => `409: ${name}`),
		...useCasesOf(spec).flatMap(([name, { generic, options }]) => {
			const errors = isObject(options) ? options.errors : undefined;
			const thrown: Json = {
				...(generic === "register"
					? { conflict: "UseCaseEntityConflict" }
					: {}),
				...(isObject(errors) ? errors : {}),
			};
			return Object.entries(thrown).flatMap(([kind, error]) => {
				const exception = isObject(error) ? error.core : error;
				return typeof exception === "string" && names.has(exception)
					? [`409: ${name} answers one for "${kind}"`]
					: [];
			});
		}),
		...(remapped("RepositoryUniqueViolation")
			? []
			: entities.flatMap(([name, entity]) =>
					keysWith(entity, "unique", properties).map(
						(key) => `409: ${name}.${key} is unique`,
					),
				)),
		...(remapped("RepositoryConcurrencyConflict")
			? []
			: entities
					.filter(([, { versioned }]) => versioned === true)
					.map(([name]) => `409: ${name} is versioned`)),
		...(remapped("RepositoryDeleteRestricted")
			? []
			: repositories.flatMap(([name, { parents }]) =>
					objects(parents)
						.filter(([, { onDelete }]) => onDelete === "restrict")
						.map(([key]) => `409: ${name}.${key} keeps its parent`),
				)),
	];
	return { lines, names };
}

/** What a complete spec guarantees. */
interface Held {
	readonly lines: readonly string[];
	/** What is a guarantee as long as it does not grow. */
	readonly lives: ReadonlyMap<string, number>;
	/** What is a guarantee as long as it does not get looser. */
	readonly limits: ReadonlyMap<string, Limit>;
	readonly caught: ReadonlyMap<string, Caught>;
	/** The exceptions that answer a 409. */
	readonly conflicts: ReadonlySet<string>;
	/** What each use case and each team reaches. */
	readonly reaches: ReadonlyMap<string, Reach>;
	/** The use case each operation of a command runs. */
	readonly operations: ReadonlyMap<string, string>;
	/** What a use case asks of its caller, the same for two that ask the same. */
	readonly heldTo: (useCase: string) => readonly string[];
}

const NOTHING: Held = {
	lines: [],
	lives: new Map(),
	limits: new Map(),
	caught: new Map(),
	conflicts: new Set(),
	reaches: new Map(),
	operations: new Map(),
	heldTo: () => [],
};

/** Every guarantee of a complete spec. */
function heldBy({ spec: own, extended }: CheckedGuarantees): Held {
	const spec = withInherited(own, extended);
	const properties = isObject(spec.properties) ? spec.properties : {};
	const useCases = useCasesOf(spec);
	const conflicts = conflictLines(spec);
	const byName = new Map(useCases);
	const repositories = new Map(objects(spec.repositories));
	const declaration: Declared = (name) =>
		repositories.get(name) ?? byName.get(name);
	const known = new Map<string, Asked | undefined>();
	const reading: Reading = {
		conflicts: conflicts.names,
		declared: declaration,
		asked: (name) => {
			const useCase = byName.get(name);
			if (useCase === undefined || known.has(name)) return known.get(name);
			// One that calls itself, which no valid spec has, asks nothing more.
			known.set(name, undefined);
			const { options, repository } = useCase;
			const owner = isObject(options) ? options.owner : undefined;
			const { lines, asked } = stepsRead(name, useCase, reading);
			const found = isObject(owner)
				? {
						errors: undefined,
						keys: new Set([shown(owner.key ?? "ownerId")]),
						entities: new Set([shown(declaration(shown(repository))?.entity)]),
					}
				: lines.some(ofCaller)
					? asked
					: undefined;
			known.set(name, found);
			return found;
		},
	};
	const throws = throwsOf(spec, reading);
	const kept = keptFromCaller(spec);
	const operations = new Map(
		objects(spec.commands).flatMap(([command, { useCases }]) =>
			Object.entries(isObject(useCases) ? useCases : {}).map(
				([operation, named]): [string, string] => {
					const id = `${command}.${operation}`;
					return [id, typeof named === "string" ? named : id];
				},
			),
		),
	);
	const reaches = reachesOf(spec, useCases, operations);
	const declared = new Set([
		...useCases.flatMap(([name, useCase]) => [
			...accessLines(name, useCase.access),
			...ownerLines(name, useCase),
			...signInLines(name, useCase),
			...(useCase.idempotent === true ? [`idempotent: ${name}`] : []),
		]),
		...[...kept].flatMap(([name, keys]) =>
			keys.map((key) => `access: ${name} keeps ${key} from its caller`),
		),
		...objects(spec.outputs).flatMap(([name, output]) =>
			authLines(name, output),
		),
		...objects(spec.outputs)
			.filter(([, { access }]) => isObject(access) && access.required === true)
			.map(([name]) => `access: ${name} requires one of every operation`),
		...objects(spec.repositories).flatMap(([name, { scope, audit }]) => [
			...(isObject(scope)
				? [`tenant: ${name} by ${shown(scope.key)} = ${shown(scope.context)}`]
				: []),
			...(audit === true ? [`audit: ${name}`] : []),
		]),
		...objects(spec.teams).flatMap(([name, team]) => teamLines(name, team)),
		...objects(spec.commands)
			.filter(([, { transaction }]) => transaction === true)
			.flatMap(([name, { useCases }]) =>
				Object.keys(isObject(useCases) ? useCases : {}).map(
					(operation) => `transaction: ${name}.${operation}`,
				),
			),
		...conflicts.lines,
		...[spec.entities, spec.records, spec.blueprints].flatMap((collection) =>
			objects(collection).flatMap(([name, declaration]) =>
				keysWith(declaration, "sensitive", properties).map(
					(key) => `masked: ${name}.${key}`,
				),
			),
		),
	]);
	return {
		// The same check made twice is two lines, and so are two rows held.
		lines: [
			...declared,
			...useCases.flatMap(
				([name, useCase]) => stepsRead(name, useCase, reading).lines,
			),
			...useCases.flatMap(([name, useCase]) =>
				lockLines(name, useCase.implementation),
			),
		],
		lives: new Map(
			useCases.flatMap(([name, useCase]) => livesOf(name, useCase)),
		),
		limits: new Map(
			useCases.flatMap(([name, useCase]) => limitsOf(name, useCase)),
		),
		caught: new Map(
			useCases.flatMap(([name, useCase]) =>
				caughtIn(name, useCase, reading, throws),
			),
		),
		conflicts: conflicts.names,
		reaches,
		operations,
		heldTo: (name) => {
			const useCase = byName.get(name);
			if (useCase === undefined) return [];
			const it = "it";
			return [
				...accessLines(it, useCase.access),
				...ownerLines(it, useCase),
				...signInLines(it, useCase),
				...stepsRead(it, useCase, reading).lines,
				...(kept.get(name) ?? []).map((key) => `access: it keeps ${key}`),
			].filter(ofCaller);
		},
	};
}

/** The lines of `lines` that `others` does not have, or has fewer times. */
function beyond(lines: readonly string[], others: readonly string[]): string[] {
	const left = new Map<string, number>();
	for (const line of others) left.set(line, (left.get(line) ?? 0) + 1);
	return lines.filter((line) => {
		const count = left.get(line) ?? 0;
		left.set(line, count - 1);
		return count <= 0;
	});
}

/** The lines of a spec that was in the file, which may be anything: none for one nested deeper than the stack, so that it can be replaced. */
function readable(spec: CheckedGuarantees): Held {
	try {
		return heldBy(spec);
	} catch (error) {
		if (error instanceof RangeError) return NOTHING;
		throw error;
	}
}

/** The lives of `held` that `other` does not have, those it has longer or, with `any`, another. */
const livesBeyond = (held: Held, other: Held, any: boolean): string[] =>
	[...held.lives].flatMap(([what, life]) => {
		if (life === Number.POSITIVE_INFINITY) return [];
		const theirs = other.lives.get(what);
		return (theirs === undefined ? any : any ? theirs !== life : theirs > life)
			? [`${what} of ${life} s at most`]
			: [];
	});

/** The limits of `held` that `other` does not have, or has looser; with `any`, or other than these. */
const limitsBeyond = (held: Held, other: Held, any: boolean): string[] =>
	[...held.limits].flatMap(([what, { max, seconds }]) => {
		const theirs = other.limits.get(what);
		const differs =
			theirs === undefined ||
			(any
				? theirs.max !== max || theirs.seconds !== seconds
				: theirs.max > max || theirs.seconds < seconds);
		return differs ? [`${what}, ${max} in ${seconds} s`] : [];
	});

/**
 * The operations that run another use case in `other`, one that asks less of
 * its caller. One whose use case is gone has the lines of it; the scope an
 * entity is reached by has its own.
 */
const operationsBeyond = (held: Held, other: Held): string[] =>
	[...held.operations].flatMap(([operation, name]) => {
		const theirs = other.operations.get(operation);
		return theirs === undefined ||
			theirs === name ||
			!other.reaches.has(name) ||
			beyond(held.heldTo(name), other.heldTo(theirs)).length === 0
			? []
			: [`access: ${operation} runs ${name}`];
	});

/** The 409s that `after` catches as an exception that is not one, in a step that answered them in `before`. */
const caughtAway = (before: Held, after: Held): string[] => [
	...new Set(
		[...before.conflicts].flatMap((conflict) =>
			[...before.caught].flatMap(([steps, old]) => {
				const now = after.caught.get(steps);
				if (now === undefined) return [];
				const away = ({ errors }: Caught, { conflicts }: Held) =>
					errors.filter(
						({ from, to, tried }) =>
							from === conflict &&
							!conflicts.has(to as string) &&
							// A `try` takes nothing that no step threw.
							(!tried || old.throws.has(conflict)),
					).length;
				const [was, is] = [away(old, before), away(now, after)];
				// One more step that catches it takes nothing from the others.
				// Nor does one more that throws none, as far as the spec says.
				const fewer =
					now.steps - is < old.steps - was ||
					now.throwing(conflict) - is < old.throwing(conflict) - was;
				return is > was && fewer
					? [`409: ${old.told} with ${conflict} not caught as another status`]
					: [];
			}),
		),
	),
];

/** What `after` no longer guarantees, and what it does that `before` did not; all of it is added with no `before`. */
export function guaranteesOf(
	before: CheckedGuarantees | undefined,
	after: CheckedGuarantees,
): Guarantees {
	const old = before === undefined ? NOTHING : readable(before);
	const now = heldBy(after);
	return {
		lost: [
			...beyond(old.lines, now.lines),
			...livesBeyond(old, now, false),
			...limitsBeyond(old, now, false),
			...caughtAway(old, now),
			...reachBeyond(old.reaches, now.reaches),
			...operationsBeyond(old, now),
		],
		added: [
			...beyond(now.lines, old.lines),
			...livesBeyond(now, old, true),
			...limitsBeyond(now, old, true),
			...caughtAway(now, old),
			...reachBeyond(now.reaches, old.reaches),
			...operationsBeyond(now, old),
		],
	};
}

/** The most lines `added` is told in: the receipt lists what the spec declares. */
const ADDED_TOLD = 12;

/** The guarantees as a tool answers them: every line lost, and the first of those added. */
export const guaranteesTold = ({ lost, added }: Guarantees): Guarantees => ({
	lost,
	added:
		added.length > ADDED_TOLD
			? [...added.slice(0, ADDED_TOLD), `and ${added.length - ADDED_TOLD} more`]
			: added,
});
