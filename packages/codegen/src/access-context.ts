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

/**
 * The `access.context` of a standard use case that an output serves, in a
 * command with no `context`, fills only keys its operation has: that of its
 * `owner` and of the scoped repositories. The application refuses any other
 * when the output is made (`InvalidOutputStage`).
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
		if (context !== undefined) continue;
		for (const name of isObject(useCases) ? Object.values(useCases) : []) {
			const useCase =
				typeof name === "string" ? scope.decls.get(name) : undefined;
			if (useCase?.kind !== "useCase" || !isGeneric(useCase.spec)) continue;
			const { generic, access, options } = useCase.spec;
			if (!isObject(access) || !isObject(access.context)) continue;
			// What a hook depends on may bring keys of its own.
			if (
				!OWNER_CONTEXT.includes(String(generic)) ||
				(isObject(options) && options.dependencies !== undefined)
			) {
				continue;
			}
			const owner = isObject(options) ? options.owner : undefined;
			const keys = [
				...scoped,
				...(isObject(owner) && typeof owner.context === "string"
					? [owner.context]
					: []),
			];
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
