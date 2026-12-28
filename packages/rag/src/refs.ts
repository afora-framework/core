/** The ids a declaration may refer to; those of no chunk are dropped after. */
import { entriesOf, idOf, list, record, text, texts } from "./read";

const id = (kind: string, name: unknown): string[] => {
	const named = text(name);
	return named === undefined ? [] : [idOf(kind, named)];
};

/** What a field refers to, at any depth. */
export function refsOfField(field: unknown): string[] {
	const own = record(field);
	const base = record(record(own.lineage).base).ref;
	switch (own.kind) {
		case "property":
			return [...id("property", own.ref), ...id("property", base)];
		case "record":
		case "entity":
			return id("entity", own.ref);
		case "list":
			return refsOfField(own.item);
		case "variant":
			return refsOfFields(own.variants);
		default:
			return [...id("blueprint", own.ref), ...refsOfFields(own.fields)];
	}
}

const refsOfFields = (fields: unknown): string[] =>
	Object.values(record(fields)).flatMap(refsOfField);

/** What a `run` names: a use case, or `Command.operation` and its use case. */
function refsOfRun(run: unknown, commands: unknown): string[] {
	const [name, operation] = (text(run) ?? "").split(".");
	if (operation === undefined) return id("useCase", name);
	const target = record(record(record(commands)[name ?? ""]).operations);
	return [
		...id("command", name),
		...id("useCase", record(target[operation]).ref),
	];
}

const KIND_OF_DEPENDENCY: Readonly<Record<string, string>> = {
	"use-case": "useCase",
	repository: "repository",
	service: "service",
	job: "job",
};

/** The references of the declarations, over the whole description. */
export function refsOf(description: {
	readonly repositories?: unknown;
	readonly commands?: unknown;
}) {
	const entityOfRepository = (name: unknown): string[] =>
		id(
			"entity",
			record(record(description.repositories)[text(name) ?? ""]).entity,
		);
	return {
		property: (own: Readonly<Record<string, unknown>>) =>
			id("property", record(record(own.lineage).base).ref),

		blueprint: (own: Readonly<Record<string, unknown>>) => {
			const view = record(own.view);
			return [
				...refsOfFields(own.fields),
				...id("blueprint", view.of),
				...id("entity", view.of),
				...Object.values(record(view.fields)).flatMap((field) =>
					id("blueprint", record(field).view),
				),
				...id("formula", record(own.origin).formula),
			];
		},

		entity: (own: Readonly<Record<string, unknown>>) => [
			...refsOfFields(own.fields),
			...Object.values(record(own.events)).flatMap((events) =>
				list(events).flatMap((event) => {
					const payload = record(record(event).payload);
					return [
						...id("blueprint", payload.ref),
						...refsOfFields(payload.fields),
					];
				}),
			),
			...list(own.formulas).flatMap((formula) =>
				id("formula", record(formula).name),
			),
		],

		repository: (own: Readonly<Record<string, unknown>>) => [
			...id("entity", own.entity),
			...texts(own.relations).flatMap((name) => id("repository", name)),
			...Object.values(record(own.parents)).flatMap((parent) =>
				id("repository", record(parent).repository),
			),
		],

		useCase: (own: Readonly<Record<string, unknown>>) => {
			const repository = record(own.generic).repository;
			const dependencies = Object.values(record(own.dependencies)).map(record);
			return [
				...["input", "response", "context"].flatMap((section) => [
					...id("blueprint", record(own.refs)[section]),
					...refsOfFields(own[section]),
				]),
				...refsOfField(own.responseList),
				...list(own.errors).flatMap((error) =>
					id("exception", record(error).ref),
				),
				...dependencies.flatMap(({ kind, ref }) => {
					const target = KIND_OF_DEPENDENCY[String(kind)];
					return [
						...(target ? id(target, ref) : []),
						...(kind === "repository" ? entityOfRepository(ref) : []),
					];
				}),
				...id("repository", repository),
				...entityOfRepository(repository),
				...id("formula", record(own.origin).formula),
			];
		},

		command: (own: Readonly<Record<string, unknown>>) => [
			...Object.values(record(own.operations)).flatMap((operation) =>
				id("useCase", record(operation).ref),
			),
			...id("blueprint", record(own.refs).context),
			...refsOfFields(own.context),
			...Object.keys(record(own.resources)).flatMap((name) =>
				id("repository", name),
			),
		],

		output: (own: Readonly<Record<string, unknown>>) => [
			...texts(own.commands).flatMap((name) => [
				...id("command", name),
				...entriesOf(
					record(record(description.commands)[name]).operations,
				).flatMap(([, operation]) => id("useCase", record(operation).ref)),
			]),
			...Object.keys(record(own.statuses)).flatMap((name) =>
				id("exception", name),
			),
		],

		job: (own: Readonly<Record<string, unknown>>) =>
			refsOfRun(own.run, description.commands),

		schedule: (own: Readonly<Record<string, unknown>>) => id("job", own.job),

		subscription: (own: Readonly<Record<string, unknown>>) => {
			const source = text(own.on)?.split(".")[0];
			return [
				...id("entity", source),
				...id("command", source),
				...refsOfRun(own.run, description.commands),
			];
		},
	};
}
