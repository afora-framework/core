import { fieldLines, rulesOf } from "./field-lines";
import type { ProjectDescription } from "./project";
import { byCode, entriesOf, list, record, text, texts } from "./read";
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
		...listed("access context", Object.keys(record(own.context))),
	];
}

const limitLines = (limits: unknown): string[] =>
	list(limits).flatMap((limit) => {
		const { max, per, window } = record(limit);
		const span = Object.entries(record(window))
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
			["fields", fieldLines("", own.fields, secrets.field)],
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
					...listed("derived keys", Object.keys(record(own.derive))),
				],
			],
			[
				"fields",
				fieldLines("", own.fields, secrets.field, (key) =>
					["unique", "change"].filter((flag) =>
						marked.get(flag as "unique")?.has(key),
					),
				),
			],
			[
				"events",
				Object.entries(record(own.events)).flatMap(([cycle, events]) =>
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
			...fieldLines(section, own[section], secrets.field),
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
					...listed("options", Object.keys(record(generic.options))),
					...entriesOf(own.dependencies).flatMap(([key, dependency]) => {
						const { kind, ref } = record(dependency);
						return line(`dependency ${key}`, `${kind} ${ref}`);
					}),
					...list(own.errors).flatMap((error) =>
						line("error", record(error).ref ?? record(error).name),
					),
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
					...fieldLines("context", own.context, secrets.field),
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
					...listed("commands", own.commands),
					...line("access required", record(own.access).required),
					...list(own.pipe).flatMap((stage) => {
						const { kind, name: used, options } = record(stage);
						return line(
							`stage`,
							[
								kind,
								used,
								Object.keys(record(options)).length > 0
									? `with options ${Object.keys(record(options)).join(", ")}`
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
			...listed("options", Object.keys(record(own.options))),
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
				Object.entries(record(own.every))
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
			refs: on.map((entity) => `entity:${entity}`),
			sections: [
				["head", [...line("version", version), ...listed("applied to", on)]],
			],
		}));
}

/**
 * The chunk of a declaration, or its parts when it is too long for one. Of
 * its refs, those of the `known` chunks stay, sorted and once each.
 */
function chunked(
	{ kind, name, sections, refs = [] }: Declaration,
	known: ReadonlySet<string>,
): Chunk[] {
	const id = `${kind}:${name}`;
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
	const whole = chunk(id, [
		...named,
		...sections.flatMap(([, lines]) => lines),
	]);
	const [head, ...rest] = sections;
	const parts = rest.filter(([, lines]) => lines.length > 0);
	if (whole.text.length <= MAX_LENGTH || !head || parts.length === 0) {
		return [whole];
	}
	return [
		chunk(id, [...named, ...head[1]]),
		...parts.map(([section, lines]) =>
			chunk(
				`${id}#${section}`,
				[...named, `section: ${section}`, ...lines],
				[...refs, id],
			),
		),
	];
}

/**
 * The declarations of a project as chunks of text, one each, by kind and then
 * by name; the same description gives the same bytes. A chunk over 4,000
 * characters is split by section, never inside one.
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
	const known = new Set(
		declarations.map(({ kind, name }) => `${kind}:${name}`),
	);
	return declarations.flatMap((declaration) => chunked(declaration, known));
}
