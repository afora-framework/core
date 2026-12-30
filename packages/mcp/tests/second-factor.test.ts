import { describe, expect, test } from "bun:test";
import { diagramOf, type Spec } from "@afora/codegen";
import {
	applicationOf,
	blueprintOf,
	commandOf,
	outputOf,
	useCaseOf,
} from "@afora/core";
import { guaranteesOf } from "../src/guarantees";
import {
	projectViewOfDescription,
	projectViewOfSpec,
} from "../src/project-view";

/** A spec with one operation, of this access. */
const specOf = (access: object) =>
	({
		version: 1,
		name: "vault",
		useCases: {
			Close: {
				input: { fields: {} },
				response: { fields: {} },
				access,
				route: { method: "post", path: "/close" },
				implementation: { steps: [{ return: {} }] },
			},
		},
		commands: { Things: { useCases: { close: "Close" } } },
		outputs: { Api: { commands: ["Things"], pipe: [] } },
	}) as unknown as Spec;

const strong = specOf({ scopes: ["a"], secondFactor: true });
const weak = specOf({ scopes: ["a"] });

describe("access.secondFactor in the readers", () => {
	test("afora_project shows it (#668)", () => {
		expect(JSON.stringify(projectViewOfSpec(strong))).toContain(
			"scopes: a; second factor",
		);
		expect(JSON.stringify(projectViewOfSpec(weak))).not.toContain(
			"second factor",
		);
		class Close extends useCaseOf({
			name: "Close",
			blueprint: blueprintOf(() => ({})),
			response: blueprintOf(() => ({})),
			access: { secondFactor: true },
			route: { method: "post", path: "/close" },
		}) {
			override async execute() {
				return {};
			}
		}
		const Things = commandOf({ name: "Things", useCases: { close: Close } });
		const App = applicationOf({
			name: "vault",
			useCases: { Close },
			commands: { Things },
			outputs: { Api: outputOf({ name: "Api", commands: [Things] }) },
		});
		expect(JSON.stringify(projectViewOfDescription(App.describe()))).toContain(
			"authenticated; second factor",
		);
	});

	test("a change that stops asking for it loses a guarantee (#668)", () => {
		const checked = (spec: Spec) => ({ spec, extended: {} });
		const line = "access: Close needs a second factor";
		expect(guaranteesOf(checked(strong), checked(weak)).lost).toContain(line);
		expect(guaranteesOf(checked(weak), checked(strong)).added).toContain(line);
	});

	test("the diagram says it (#668)", () => {
		expect(diagramOf(strong, { view: "operations" })).toContain(
			"second factor",
		);
	});
});
