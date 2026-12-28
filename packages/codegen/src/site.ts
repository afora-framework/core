/** What `validateSpec` checks of the `sitemap` and `feed` sinks. */
import { feed, sitemap } from "@afora/core/experimental";
import { operationOf } from "./messages";
import { type Decl, issue, type Scope } from "./scope";
import { isObject } from "./spec/field";
import type { SpecIssue } from "./spec/types";

type Path = (string | number)[];

const SINKS = { sitemap, feed } as const;

/** The listings the sink of `options` reads, with their place in the options. */
function sourcesOf(
	sink: keyof typeof SINKS,
	options: Readonly<Record<string, unknown>>,
): { readonly from: unknown; readonly at: Path }[] {
	if (sink === "feed") return [{ from: options.from, at: ["from"] }];
	const entries = Array.isArray(options.entries) ? options.entries : [];
	return entries.map((entry, index) => ({
		from: isObject(entry) ? entry.from : undefined,
		at: ["entries", index, "from"],
	}));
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

/**
 * Checks the outputs that end in `sitemap` or `feed`: their options, and that
 * each listing is an operation of the output anyone may call. That it answers
 * a list is checked when the output is declared.
 */
export function checkSites(scope: Scope, issues: SpecIssue[]): void {
	for (const output of scope.decls.values()) {
		if (output.kind !== "output" || output.via !== undefined) continue;
		const { pipe } = output.spec;
		if (!Array.isArray(pipe)) continue;
		const index = pipe.length - 1;
		const entry: unknown = pipe[index];
		if (!isObject(entry)) continue;
		const sink = entry.sink;
		if (sink !== "sitemap" && sink !== "feed") continue;
		const { options } = entry;
		if (options !== undefined && !isObject(options)) continue;
		const path = ["outputs", output.name, "pipe", index, "options"];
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
			continue;
		}
		for (const { from, at } of sourcesOf(sink, options ?? {})) {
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
			const refusal = refusalOf(from as string, target.useCase);
			if (refusal !== undefined) {
				issues.push(issue([...path, ...at], "invalid_stage_options", refusal));
			}
		}
	}
}
