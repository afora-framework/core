import { describe, expect, test } from "bun:test";
import {
	Access,
	blueprintOf,
	entityOf,
	InvalidUseCaseDeclaration,
	repositoryOf,
	useCaseOf,
} from "../../index";

class Note extends entityOf(
	blueprintOf((ctx) => ({ projectId: ctx.string, title: ctx.string })),
	{ name: "Note" },
) {}
class Task extends entityOf(
	blueprintOf((ctx) => ({ orgId: ctx.string, title: ctx.string })),
	{ name: "Task" },
) {}
const Notes = repositoryOf({
	entity: Note,
	actions: ["findMany"],
	scope: { key: "projectId", context: "workspace" },
});
const Tasks = repositoryOf({
	entity: Task,
	actions: ["findMany"],
	scope: { key: "orgId", context: "org" },
});
const Empty = blueprintOf(() => ({}));
const Context = blueprintOf((ctx) => ({
	projectId: ctx.string,
	workspace: ctx.string,
	org: ctx.string,
}));

const declare =
	(name: string, tenant: string, dependencies: Record<string, unknown>) => () =>
		useCaseOf({
			name,
			blueprint: Empty,
			response: Empty,
			context: Context,
			access: { scopes: ["notes:read"], tenant: { context: tenant } },
			dependencies: dependencies as never,
		});

const reasonOf = (declaration: () => unknown): string => {
	try {
		declaration();
	} catch (error) {
		expect(error).toBeInstanceOf(InvalidUseCaseDeclaration);
		return (error as { details: { reason: string } }).details.reason;
	}
	throw new Error("declared");
};

describe("SEC-72: the tenant the caller is checked in is the one the repositories read", () => {
	test("SEC-72: a tenant key other than the scope of a repository is refused", () => {
		const reason = reasonOf(declare("ListNotes", "projectId", { Notes }));
		expect(reason).toContain('"projectId"');
		expect(reason).toContain('"workspace"');
	});

	test("SEC-72: a repository reached through a use case it calls counts too", () => {
		class Inner extends useCaseOf({
			name: "Inner",
			blueprint: Empty,
			response: Empty,
			context: blueprintOf((ctx) => ({ workspace: ctx.string })),
			dependencies: { Notes },
		}) {
			override async execute() {
				return {};
			}
		}
		expect(reasonOf(declare("Outer", "projectId", { Inner }))).toContain(
			'"workspace"',
		);
	});

	test("SEC-72: repositories scoped by two context keys are refused, naming both", () => {
		const reason = reasonOf(declare("Both", "workspace", { Notes, Tasks }));
		expect(reason).toContain('"workspace"');
		expect(reason).toContain('"org"');
	});

	test("SEC-72: the same key, or no scoped repository, is declared", () => {
		expect(declare("Same", "workspace", { Notes })).not.toThrow();
		expect(declare("None", "projectId", {})).not.toThrow();
	});

	test("SEC-72: @Access holds the same rule", () => {
		const Plain = useCaseOf({
			name: "Plain",
			blueprint: Empty,
			response: Empty,
			context: Context,
			dependencies: { Notes },
		});
		expect(() =>
			Access({ scopes: ["notes:read"], tenant: { context: "projectId" } })(
				Plain as never,
				{ kind: "class" } as never,
			),
		).toThrow(InvalidUseCaseDeclaration);
	});
});
