import { parseFields } from "./model";
import { scopeOfRepository } from "./repository-scope";
import { type Decl, issue, type Scope } from "./scope";
import { isObject } from "./spec/field";
import type { SpecIssue } from "./spec/types";
import { isGeneric } from "./use-case";

/** The standard use cases whose context is only the key of their `owner`, and those of scoped repositories. */
const OWNER_CONTEXT = [
	"create",
	"get",
	"list",
	"update",
	"delete",
	"restore",
	"search",
];

const stringsOf = (value: unknown): string[] =>
	Array.isArray(value) ? value.filter((item) => typeof item === "string") : [];

/** The keys of the context a command declares, when the spec tells them. */
function contextKeysOf(
	context: unknown,
	scope: Scope,
): readonly string[] | undefined {
	const fields = isObject(context)
		? context.fields
		: typeof context === "string"
			? scope.decls.get(context)?.spec.fields
			: undefined;
	const parsed = isObject(fields) ? parseFields(fields, [], []) : undefined;
	return parsed ? Object.keys(parsed) : undefined;
}

/**
 * The `access.context` of a standard use case that an output serves fills only
 * keys its operation has: those of the context of the command, else that of
 * its `owner` and of the scoped repositories. The application refuses any
 * other when the output is made (`InvalidOutputStage`).
 */
export function checkAccessContext(scope: Scope, issues: SpecIssue[]): void {
	const decls = [...scope.decls.values()];
	const served = new Set(
		decls.flatMap((decl) =>
			decl.kind === "output" ? stringsOf(decl.spec.commands) : [],
		),
	);
	const scoped = decls.flatMap((decl: Decl) =>
		decl.kind === "repository" ? (scopeOfRepository(decl)?.context ?? []) : [],
	);
	const told = new Set<string>();
	for (const command of decls) {
		if (command.kind !== "command" || !served.has(command.name)) continue;
		const { useCases, context } = command.spec;
		for (const name of isObject(useCases) ? Object.values(useCases) : []) {
			const useCase =
				typeof name === "string" ? scope.decls.get(name) : undefined;
			if (useCase?.kind !== "useCase" || !isGeneric(useCase.spec)) continue;
			const { generic, access, options } = useCase.spec;
			if (!isObject(access) || !isObject(access.context)) continue;
			let keys: readonly string[] | undefined;
			if (context !== undefined) keys = contextKeysOf(context, scope);
			else if (
				OWNER_CONTEXT.includes(String(generic)) &&
				// What a hook depends on may bring keys of its own.
				!(isObject(options) && options.dependencies !== undefined)
			) {
				const owner = isObject(options) ? options.owner : undefined;
				keys = [
					...scoped,
					...(isObject(owner) && typeof owner.context === "string"
						? [owner.context]
						: []),
				];
			}
			if (keys === undefined) continue;
			for (const key of Object.keys(access.context)) {
				const at = ["useCases", useCase.name, "access", "context", key];
				if (keys.includes(key) || told.has(at.join("/"))) continue;
				told.add(at.join("/"));
				issues.push(
					issue(
						at,
						"invalid_access",
						`"${key}" is not a key of the context of "${useCase.name}" in "${command.name}"${keys.length > 0 ? `, which has ${[...new Set(keys)].join(", ")}` : ", which has none"}: declare it in the "context" of the command, or remove it from "access.context".`,
					),
				);
			}
		}
	}
}
