import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import Compile from "typebox/compile";
import {
	checkExpression,
	EXPRESSION_OPERATORS,
	type ExpressionPath,
	type ExpressionVisitor,
	evaluateExpression,
	pointerOf,
} from "../../src/core/use-case/steps/expression";
import {
	followPath,
	resolveValue,
} from "../../src/core/use-case/steps/references";
import type { StepExpression } from "../../src/core/use-case/steps/types/expression.interface";
import { DIR, ROOT } from "./runner";

interface Vector {
	readonly id: string;
	readonly expression: unknown;
	readonly names?: Readonly<Record<string, unknown>>;
	readonly expect: {
		readonly value?: unknown;
		readonly absent?: true;
		readonly issues?: readonly {
			readonly code: string;
			readonly pointer: string;
		}[];
	};
}

const document = (await Bun.file(
	join(DIR, "expressions/expressions.json"),
).json()) as { readonly cases: readonly Vector[] };
const { cases } = document;

/** The check of `@afora/codegen`, imported by path at run time as the runner does. */
const codegen = (await import(
	join(ROOT, "packages/codegen/src/expression.ts")
)) as {
	checkExpression(expression: unknown, visitor: ExpressionVisitor): void;
};
const codegenOperators = (await import(
	join(ROOT, "packages/codegen/src/expression-operators.ts")
)) as { EXPRESSION_OPERATORS: unknown };

type Check = (expression: unknown, visitor: ExpressionVisitor) => void;
const CHECKS: [name: string, check: Check][] = [
	["@afora/core", checkExpression],
	["@afora/codegen", codegen.checkExpression],
];

function issuesOf(check: Check, expression: unknown) {
	const issues: { code: string; pointer: string }[] = [];
	check(expression, {
		reference: () => {},
		issue: (code: string, _reason: string, path: ExpressionPath) =>
			issues.push({ code, pointer: pointerOf(path) }),
	});
	return issues;
}

test("the file of vectors has the format of its schema, and unique ids (#358)", async () => {
	const schema = Compile(
		await Bun.file(join(DIR, "expressions.schema.json")).json(),
	);
	expect([...schema.Errors(document)]).toEqual([]);
	expect(new Set(cases.map(({ id }) => id)).size).toBe(cases.length);
});

test("every operator has vectors, and both checks know the same ones (#358)", () => {
	const groups = new Set(cases.map(({ id }) => id.split("/")[0]));
	const operators = Object.keys(EXPRESSION_OPERATORS);
	expect(operators.filter((operator) => !groups.has(operator))).toEqual([]);
	expect(codegenOperators.EXPRESSION_OPERATORS).toEqual(EXPRESSION_OPERATORS);
});

describe.each(CHECKS)("the check of %s", (_, check) => {
	test.each(cases.map((vector) => [vector.id, vector] as const))(
		"%s (#358)",
		(_id, { expression, expect: expected }) => {
			expect(issuesOf(check, expression)).toEqual([...(expected.issues ?? [])]);
		},
	);
});

describe("the value", () => {
	const valid = cases.filter((vector) => vector.expect.issues === undefined);
	test.each(valid.map((vector) => [vector.id, vector] as const))(
		"%s (#358)",
		(_id, { expression, names = {}, expect: expected }) => {
			const value = evaluateExpression(expression as StepExpression, (raw) =>
				resolveValue(raw, ({ root, path }) =>
					followPath(names, [root, ...path]),
				),
			);
			expect(value).toStrictEqual(expected.absent ? undefined : expected.value);
		},
	);
});
