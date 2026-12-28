import { fieldLines, rulesOf } from "./field-lines";
import type { ProjectDescription } from "./project";
import {
	byCode,
	entriesOf,
	idOf,
	keys,
	list,
	record,
	text,
	texts,
} from "./read";
import { refsOf } from "./refs";
import { type Secrets, secretsOf } from "./secrets";
import { stepLines } from "./step-lines";
import type { Chunk } from "./types";

/** Past this, a chunk is split by section. */
const MAX_LENGTH = 4000;

/** A part of a chunk that can be read apart: its name and its lines. */
type Section = readonly [name: string, lines: readonly string[]];

interface Declaration {
	readonly kind: string;
	readonly name: string;
	/** The first is the head, which keeps the id when the chunk is split. */
	readonly sections: readonly Section[];
	/** The ids it may refer to. */
	readonly refs?: readonly string[];
}

const line = (key: string, value: unknown): string[] => {
	const said =
		typeof value === "number" || typeof value === "boolean"
			? String(value)
			: text(value);
	// one line, whatever the text holds
	return said === undefined
		? []
		: [`${key}: ${said.replace(/\s+/g, " ").trim()}`];
};

const listed = (key: string, values: unknown): string[] =>
	line(key, texts(values).join(", "));

function routeLines(route: unknown): string[] {
	const { method, path } = record(route);
	return line(
		"route",
		[text(method)?.toUpperCase(), text(path)].filter(Boolean).join(" "),
	);
}

function accessLines(access: unknown): string[] {
	const own = record(access);
	return [
		...line("access required", own.required),
		...listed("access roles", own.roles),
		...listed("access scopes", own.scopes),
		...line("access tenant", record(own.tenant).context),
		...listed("access context", keys(own.context)),
	];
}

const limitLines = (limits: unknown): string[] =>
	list(limits).flatMap((limit) => {
		const { max, per, window } = record(limit);
		const span = entriesOf(window)
			.map(([unit, size]) => `${size} ${unit}`)
			.join(" ");
		return line("limit", `${max} per ${[per].flat().join(", ")} in ${span}`);
	});

function property(name: string, value: unknown, secrets: Secrets): Declaration {
	const own = record(value);
	const type = text(record(own.schema).type) ?? text(own.name);
	if (secrets.property(name)) {
		const lines = [...line("type", type), "sensitive: true"];
		return { kind: "property", name, sections: [["head", lines]] };
	}
	return {
		kind: "property",
		name,
		sections: [
			[
				"head",
				[
					...line("type", type),
					...line("base", record(record(own.lineage).base).ref),
					...line("optional", own.optional || undefined),
					...line("unique", own.unique || undefined),
					...rulesOf(own.schema).flatMap((rule) => line("rule", rule)),
				],
			],
		],
	};
}

/** Every key of what a sensitive key holds is secret. */
const all = (): boolean => true;

function blueprint(
	name: string,
	value: unknown,
	secrets: Secrets,
): Declaration {
	const own = record(value);
	return {
		kind: "blueprint",
		name,
		sections: [
			["head", line("view of", record(own.view).of)],
			[
				"fields",
				fieldLines(
					"",
					own.fields,
					secrets.declaration(name) ? all : secrets.field,
				),
			],
		],
	};
}

function entity(name: string, value: unknown, secrets: Secrets): Declaration {
	const own = record(value);
	const options = record(own.options);
	const marked = new Map(
		(["sensitive", "unique", "change"] as const).map((flag) => [
			flag,
			new Set(texts(options[flag])),
		]),
	);
	return {
		kind: "entity",
		name,
		sections: [
			[
				"head",
				[
					...list(own.plugins).flatMap((plugin) =>
						line("plugin", record(plugin).name ?? plugin),
					),
					...list(own.formulas).flatMap((formula) =>
						line("formula", record(formula).name),
					),
					...listed("sensitive keys", options.sensitive),
					...listed("encrypted keys", own.encrypted),
					...listed("derived keys", keys(own.derive)),
				],
			],
			[
				"fields",
				fieldLines(
					"",
					own.fields,
					secrets.declaration(name) ? all : secrets.field,
					(key) =>
						["unique", "change"].filter((flag) =>
							marked.get(flag as "unique")?.has(key),
						),
				),
			],
			[
				"events",
				entriesOf(own.events).flatMap(([cycle, events]) =>
					list(events).flatMap((event) =>
						line(`event ${cycle}`, record(event).name),
					),
				),
			],
		],
	};
}

function repository(name: string, value: unknown): Declaration {
	const own = record(value);
	const scope = record(own.scope);
	return {
		kind: "repository",
		name,
		sections: [
			[
				"head",
				[
					...line("entity", own.entity),
					...listed("actions", own.actions),
					...line("deletion", own.deletion),
					...line(
						"scope",
						text(scope.key) && `${scope.key} from ${scope.context}`,
					),
					...listed("relations", own.relations),
					...entriesOf(own.parents).flatMap(([key, parent]) =>
						line(`parent ${key}`, record(parent).repository),
					),
				],
			],
			[
				"indexes",
				entriesOf(own.indexes).flatMap(([index, declared]) =>
					listed(`index ${index}`, record(declared).where),
				),
			],
		],
	};
}

function useCase(name: string, value: unknown, secrets: Secrets): Declaration {
	const own = record(value);
	const refs = record(own.refs);
	const generic = record(own.generic);
	const fields = (section: string): Section => [
		section,
		[
			...line(`${section} blueprint`, refs[section]),
			...fieldLines(
				section,
				own[section],
				secrets.declaration(refs[section]) ? all : secrets.field,
			),
		],
	];
	return {
		kind: "useCase",
		name,
		sections: [
			[
				"head",
				[
					...line("description", own.description),
					...listed("tags", own.tags),
					...line("deprecated", own.deprecated || undefined),
					...routeLines(own.route),
					...line("generic", generic.name),
					...line("repository", generic.repository),
					...listed("options", keys(generic.options)),
					...entriesOf(own.dependencies).flatMap(([key, dependency]) => {
						const { kind, ref } = record(dependency);
						return line(`dependency ${key}`, `${kind} ${ref}`);
					}),
					...list(own.errors)
						.flatMap((error) =>
							line("error", record(error).ref ?? record(error).name),
						)
						.sort(byCode),
				],
			],
			["access", [...accessLines(own.access), ...limitLines(own.limits)]],
			fields("input"),
			[
				"response",
				[
					...fields("response")[1],
					...(own.responseList
						? fieldLines("", { response: own.responseList }, secrets.field)
						: []),
				],
			],
			fields("context"),
			["steps", stepLines(record(own.implementation).steps)],
		],
	};
}

function command(name: string, value: unknown, secrets: Secrets): Declaration {
	const own = record(value);
	return {
		kind: "command",
		name,
		sections: [
			[
				"head",
				[
					...line("description", own.description),
					...listed("tags", own.tags),
					...line("transaction", own.transaction || undefined),
					...line("events", own.events),
					...line("events", record(own.events).name),
					...listed("environments", own.environments),
				],
			],
			[
				"operations",
				entriesOf(own.operations).flatMap(([operation, target]) =>
					line(`operation ${operation}`, record(target).ref),
				),
			],
			[
				"context",
				[
					...line("context blueprint", record(own.refs).context),
					...fieldLines(
						"context",
						own.context,
						secrets.declaration(record(own.refs).context) ? all : secrets.field,
					),
				],
			],
		],
	};
}

function output(name: string, value: unknown): Declaration {
	const own = record(value);
	return {
		kind: "output",
		name,
		sections: [
			[
				"head",
				[
					...listed("commands", texts(own.commands).sort(byCode)),
					...line("access required", record(own.access).required),
					...list(own.pipe).flatMap((stage) => {
						const { kind, name: used, options } = record(stage);
						return line(
							`stage`,
							[
								kind,
								used,
								keys(options).length > 0
									? `with options ${keys(options).join(", ")}`
									: undefined,
							]
								.filter(Boolean)
								.join(" "),
						);
					}),
				],
			],
			[
				"statuses",
				entriesOf(own.statuses).flatMap(([error, status]) =>
					line(`status ${error}`, status),
				),
			],
		],
	};
}

const simple =
	(kind: string, lines: (own: ReturnType<typeof record>) => string[]) =>
	(name: string, value: unknown): Declaration => ({
		kind,
		name,
		sections: [["head", lines(record(value))]],
	});

/** The sections of a description, in the order their chunks come in. */
const KINDS = [
	["properties", "property", property],
	["blueprints", "blueprint", blueprint],
	["entities", "entity", entity],
	["repositories", "repository", repository],
	["useCases", "useCase", useCase],
	["commands", "command", command],
	["outputs", "output", output],
	[
		"exceptions",
		"exception",
		simple("exception", (own) => [
			...line("layer", own.layer),
			...line("message", own.message),
		]),
	],
	[
		"services",
		"service",
		simple("service", (own) => [
			...line("catalog", own.use),
			...listed("options", keys(own.options)),
		]),
	],
	[
		"jobs",
		"job",
		simple("job", (own) => [
			...line("run", own.run),
			...line("queue", own.queue),
			...line("max attempts", own.maxAttempts),
		]),
	],
	[
		"schedules",
		"schedule",
		simple("schedule", (own) => [
			...line("job", own.job),
			...line("cron", own.cron),
			...line(
				"every",
				entriesOf(own.every)
					.map(([unit, size]) => `${size} ${unit}`)
					.join(" "),
			),
			...line("timezone", own.timezone),
		]),
	],
	[
		"subscriptions",
		"subscription",
		simple("subscription", (own) => [
			...line("on", own.on),
			...line("run", own.run),
			...line("queue", own.queue),
		]),
	],
] as const;

/** The formulas the entities apply, one declaration each. */
function formulas(entities: unknown): Declaration[] {
	const applied = new Map<string, { version: unknown; on: string[] }>();
	for (const [name, value] of entriesOf(entities)) {
		for (const formula of list(record(value).formulas)) {
			const { name: used, version } = record(formula);
			const named = text(used);
			if (!named) continue;
			const known = applied.get(named) ?? { version, on: [] };
			known.on.push(name);
			applied.set(named, known);
		}
	}
	return [...applied]
		.sort(([a], [b]) => byCode(a, b))
		.map(([name, { version, on }]) => ({
			kind: "formula",
			name,
			refs: on.map((entity) => idOf("entity", entity)),
			sections: [
				["head", [...line("version", version), ...listed("applied to", on)]],
			],
		}));
}

/** The lines in groups of at most `room` characters; a longer line is alone. */
function grouped(lines: readonly string[], room: number): string[][] {
	const groups: string[][] = [];
	let size = 0;
	for (const next of lines) {
		const group = groups.at(-1);
		if (group && size + 1 + next.length <= room) {
			group.push(next);
			size += 1 + next.length;
		} else {
			groups.push([next]);
			size = next.length;
		}
	}
	return groups;
}

/**
 * The chunk of a declaration, or its parts when it is too long for one. The
 * first part keeps the id; a section longer than a part is cut between lines.
 * Of the refs, those of the `known` chunks stay, sorted and once each.
 */
function chunked(
	{ kind, name, sections, refs = [] }: Declaration,
	known: ReadonlySet<string>,
): Chunk[] {
	const id = idOf(kind, name);
	const chunk = (
		part: string,
		lines: readonly string[],
		referred: readonly string[] = refs,
	): Chunk => ({
		id: part,
		kind,
		name,
		text: lines.join("\n"),
		refs: [...new Set(referred)]
			.filter((ref) => ref !== part && known.has(ref))
			.sort(byCode),
	});
	const named = line("name", name);
	const whole = [...named, ...sections.flatMap(([, lines]) => lines)];
	if (whole.join("\n").length <= MAX_LENGTH) return [chunk(id, whole)];

	const parts = sections.flatMap(([section, lines], at) => {
		const headed = [...named, `section: ${section}`].join("\n").length + 1;
		return grouped(lines, MAX_LENGTH - headed).map((group, index) => ({
			// the head is the chunk of the id, and needs no name of its own
			title: at === 0 && index === 0 ? undefined : section,
			suffix: index === 0 ? section : `${section}-${index + 1}`,
			group,
		}));
	});
	return parts.map(({ title, suffix, group }, at) => {
		const lines = [
			...named,
			...(title === undefined ? [] : [`section: ${title}`]),
			...group,
		];
		return at === 0
			? chunk(id, lines)
			: chunk(`${id}#${suffix}`, lines, [...refs, id]);
	});
}

/**
 * The declarations of a project as chunks of text, one each, by kind and then
 * by name; the same description gives the same bytes, whatever the order of
 * its keys. A chunk over 4,000 characters is split by section.
 */
export function chunksOf(description: ProjectDescription): Chunk[] {
	const references = refsOf(description);
	const secrets = secretsOf(description);
	const declarations = [
		...KINDS.flatMap(([section, kind, declared]) =>
			entriesOf(description[section]).map(
				([name, value]): Declaration => ({
					...declared(name, value, secrets),
					refs:
						kind in references
							? references[kind as keyof typeof references](record(value))
							: [],
				}),
			),
		),
		...formulas(description.entities),
	];
	const known = new Set(declarations.map(({ kind, name }) => idOf(kind, name)));
	return declarations.flatMap((declaration) => chunked(declaration, known));
}
