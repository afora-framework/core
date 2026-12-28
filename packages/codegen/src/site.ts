/** What `validateSpec` checks of the `sitemap` and `feed` sinks. */
import { feed, sitemap } from "@afora/core/experimental";
import { genericUseCase } from "./catalog";
import { fieldsOfDecl, flagOf } from "./graph";
import { fieldsOfRef } from "./jobs";
import { operationOf } from "./messages";
import { parseField } from "./model";
import { type Decl, issue, type Scope } from "./scope";
import { isListResponseSpec, isObject } from "./spec/field";
import type { SpecIssue } from "./spec/types";
import { sensitiveKeysOf } from "./use-case";

type Path = (string | number)[];

const SINKS = { sitemap, feed } as const;

const PLACEHOLDER = /\{([A-Za-z_][A-Za-z0-9_]*)\}/g;

/** A key of the rows the sink shows, and where the options name it. */
interface Mapped {
	readonly key: string;
	readonly at: Path;
}

/** The listings the sink of `options` reads, with their place in the options and the keys it maps. */
function sourcesOf(
	sink: keyof typeof SINKS,
	options: Readonly<Record<string, unknown>>,
): {
	readonly from: unknown;
	readonly at: Path;
	readonly mapped: readonly Mapped[];
}[] {
	if (sink === "feed") {
		const map = isObject(options.map) ? options.map : {};
		const mapped = Object.entries(map).flatMap(([name, key]) =>
			typeof key === "string" ? [{ key, at: ["map", name] }] : [],
		);
		return [{ from: options.from, at: ["from"], mapped }];
	}
	const entries = Array.isArray(options.entries) ? options.entries : [];
	return entries.map((given, index) => {
		const entry: Record<string, unknown> = isObject(given) ? given : {};
		const at = ["entries", index];
		const mapped: Mapped[] = [];
		if (typeof entry.page === "string") {
			for (const [, key = ""] of entry.page.matchAll(PLACEHOLDER)) {
				if (key === "lang" && entry.languages !== undefined) continue;
				mapped.push({ key, at: [...at, "page"] });
			}
		}
		if (typeof entry.lastmod === "string") {
			mapped.push({ key: entry.lastmod, at: [...at, "lastmod"] });
		}
		return { from: entry.from, at: [...at, "from"], mapped };
	});
}

/**
 * What a row of `useCase` is, as far as the spec tells: `"one"` when it
 * answers one item and no list, else the keys of a row that are sensitive.
 */
function rowsOf(useCase: Decl, scope: Scope): "one" | ReadonlySet<string> {
	const none = new Set<string>();
	const { generic, repository, response } = useCase.spec;
	const sensitiveIn = (name: unknown): ReadonlySet<string> => {
		const decl = typeof name === "string" ? scope.decls.get(name) : undefined;
		if (decl === undefined) return none;
		if (decl.kind === "entity" || decl.kind === "record") {
			return sensitiveKeysOf(decl, scope);
		}
		return flagged(fieldsOfDecl(decl));
	};
	const flagged = (fields: ReturnType<typeof fieldsOfRef>) =>
		new Set(
			Object.entries(fields ?? {}).flatMap(([key, field]) =>
				flagOf(field, "sensitive", scope) ? [key] : [],
			),
		);
	if (typeof generic === "string") {
		if (genericUseCase(generic)?.ids?.response.includes("item.id")) {
			return "one";
		}
		if (generic !== "list" && generic !== "search") return none;
		const held =
			typeof repository === "string" ? scope.decls.get(repository) : undefined;
		return sensitiveIn(held?.spec.entity);
	}
	if (response === undefined) return none;
	let items = isListResponseSpec(response)
		? parseField(response, [], [])
		: undefined;
	if (items === undefined) {
		// Only fields written here or there say for sure that there is no list.
		const written =
			typeof response === "string"
				? scope.decls.get(response)?.spec.fields
				: isObject(response)
					? response.fields
					: undefined;
		if (written === undefined) return none;
		items = fieldsOfRef(response, scope)?.items;
		if (items?.list === undefined) return "one";
	}
	if (items.list === undefined) return none;
	if (items.kind === "type") return sensitiveIn(items.type);
	return items.kind === "inline" ? flagged(items.fields) : none;
}

/** Why the listing of `useCase` cannot be read for a site, or `undefined`. */
function refusalOf(id: string, useCase: Decl): string | undefined {
	const { access, route } = useCase.spec;
	if (isObject(access) && access.flag !== undefined) {
		return `"${id}" asks for a flag: a listing behind one is not read for a site.`;
	}
	if (
		access !== undefined &&
		!(
			isObject(access) &&
			access.public === true &&
			Object.keys(access).length === 1
		)
	) {
		return `"${id}" asks who calls: only a listing whose access is { "public": true } can be read for a site.`;
	}
	return isObject(route) && route.method !== undefined && route.method !== "get"
		? `"${id}" is not routed as a get: it is no listing.`
		: undefined;
}

/** The sinks that serve HTTP, whose options may hold the documents of a site. */
const HTTP_SINKS: readonly unknown[] = ["hono", "fastify", "express", "elysia"];

/** The documents the sink `entry` of a pipe declares, with their place in its options. */
function documentsOf(entry: Record<string, unknown>): {
	readonly sink: keyof typeof SINKS;
	readonly options: unknown;
	readonly at: Path;
}[] {
	const { sink, options } = entry;
	if (sink === "sitemap" || sink === "feed") {
		return [{ sink, options: options ?? {}, at: [] }];
	}
	if (!HTTP_SINKS.includes(sink) || !isObject(options)) return [];
	const { sitemap, feed } = options;
	return [
		...(sitemap === undefined
			? []
			: [{ sink: "sitemap" as const, options: sitemap, at: ["sitemap"] }]),
		...(feed === undefined ? [] : Array.isArray(feed) ? feed : [feed]).map(
			(one, index) => ({
				sink: "feed" as const,
				options: one as unknown,
				at: Array.isArray(feed) ? ["feed", index] : ["feed"],
			}),
		),
	];
}

/**
 * Checks the outputs that end in `sitemap` or `feed`, or in a sink that serves
 * HTTP with them: their options, and that each listing is an operation of the
 * output anyone may call, that it does not clearly answer one item, and that
 * no mapped key is sensitive. What the spec does not tell is checked when the
 * output is declared.
 */
export function checkSites(scope: Scope, issues: SpecIssue[]): void {
	for (const output of scope.decls.values()) {
		if (output.kind !== "output" || output.via !== undefined) continue;
		const { pipe } = output.spec;
		if (!Array.isArray(pipe)) continue;
		const index = pipe.length - 1;
		const entry: unknown = pipe[index];
		if (!isObject(entry)) continue;
		const path = ["outputs", output.name, "pipe", index, "options"];
		for (const { sink, options, at } of documentsOf(entry)) {
			checkDocument(sink, options, [...path, ...at], output, scope, issues);
		}
	}
}

function checkDocument(
	sink: keyof typeof SINKS,
	options: unknown,
	path: Path,
	output: Decl,
	scope: Scope,
	issues: SpecIssue[],
): void {
	try {
		SINKS[sink](options as never);
	} catch (error) {
		const { details } = error as { details?: { reason?: string } };
		issues.push(
			issue(
				path,
				"invalid_stage_options",
				details?.reason ?? "The options are not valid.",
			),
		);
		return;
	}
	for (const { from, at, mapped } of sourcesOf(
		sink,
		options as Record<string, unknown>,
	)) {
		const target = operationOf(from as string, output, scope);
		if (target === undefined) {
			issues.push(
				issue(
					[...path, ...at],
					"unknown_operation",
					`"${from}" is not an operation of the commands of the output: name one as "<Command>.<operation>".`,
				),
			);
			continue;
		}
		const refuse = (where: Path, reason: string) => {
			issues.push(issue([...path, ...where], "invalid_stage_options", reason));
		};
		const refusal = refusalOf(from as string, target.useCase);
		if (refusal !== undefined) {
			refuse(at, refusal);
			continue;
		}
		const rows = rowsOf(target.useCase, scope);
		if (rows === "one") {
			refuse(at, `"${from}" answers one item, not a list: it is no listing.`);
			continue;
		}
		for (const { key, at: where } of mapped) {
			if (rows.has(key)) {
				refuse(
					where,
					`"${key}" is sensitive in what "${from}" answers: a public document would hold only its mask. Map another key.`,
				);
			}
		}
	}
}
