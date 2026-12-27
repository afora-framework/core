import { afterAll, describe, expect, test } from "bun:test";
import { join } from "node:path";
import {
	Applications,
	type CaseFile,
	codegen,
	DIR,
	execute,
	issueCodesOfCore,
	loadCaseFiles,
	outcomeDifference,
	schemaErrors,
	specOf,
	uncoveredCodes,
	valueDifference,
} from "./runner";

const files = await loadCaseFiles();
const applications = new Applications();
afterAll(() => applications.dispose());

describe("the case format", () => {
	test("a file that breaks the schema is reported (#297)", () => {
		expect(
			schemaErrors({ format: 1, group: "blueprints", cases: [] }),
		).not.toEqual([]);
		expect(
			schemaErrors({
				format: 1,
				group: "blueprints",
				cases: [
					{ id: "a", operation: "parse", target: "T", expect: { value: 1 } },
				],
			}),
		).not.toEqual([]); // neither spec nor specFile
		expect(
			schemaErrors({
				format: 1,
				group: "blueprints",
				cases: [
					{
						id: "a",
						spec: { version: 1 },
						operation: "parse",
						target: "T",
						expect: { issues: [{ code: "required", path: [], message: "x" }] },
					},
				],
			}),
		).not.toEqual([]); // a message is not part of an expected issue
	});

	test("a matcher the format does not have is reported, at any depth (#297)", () => {
		const file = (value: unknown) => ({
			format: 1,
			group: "blueprints",
			cases: [
				{
					id: "a",
					spec: { version: 1 },
					operation: "parse",
					target: "T",
					expect: { value },
				},
			],
		});
		expect(schemaErrors(file({ $match: "uuid" }))).toEqual([]);
		expect(
			schemaErrors(file({ a: [{ b: { $match: "isoDateTime" } }] })),
		).toEqual([]);
		expect(schemaErrors(file({ $match: "uuidd" }))).not.toEqual([]);
		expect(schemaErrors(file({ a: [{ b: { $match: "nope" } }] }))).not.toEqual(
			[],
		);
	});

	test("an issue code may have digits (#297)", () => {
		const file = {
			format: 1,
			group: "blueprints",
			cases: [
				{
					id: "a",
					spec: { version: 1 },
					operation: "parse",
					target: "T",
					expect: { issues: [{ code: "too_deep_2", path: [] }] },
				},
			],
		};
		expect(schemaErrors(file)).toEqual([]);
	});

	test("case ids are unique (#297)", () => {
		const ids = files.flatMap((file) => file.cases.map((item) => item.id));
		expect(ids.filter((id, index) => ids.indexOf(id) !== index)).toEqual([]);
	});
});

for (const file of files) {
	describe(`${file.group} (${file.file})`, () => {
		for (const item of file.cases) {
			test(`${item.id} (#297)`, async () => {
				const app = await applications.load(await specOf(item));
				expect(
					outcomeDifference(item.expect, execute(app, item)),
				).toBeUndefined();
			});
		}
	});
}

describe("coverage of the issue codes", () => {
	test("every IssueCode of @afora/core has a case in the std properties or blueprints groups (#297)", async () => {
		const codes = issueCodesOfCore();
		expect(codes.length).toBeGreaterThan(0);
		expect(uncoveredCodes(codes, files)).toEqual([]);
	});

	test("the check fails for a code that has no case (#297)", async () => {
		const codes = issueCodesOfCore();
		const without = (code: string): CaseFile[] =>
			files.map((file) => ({
				...file,
				cases: file.cases.filter(
					(item) =>
						!("issues" in item.expect) ||
						!item.expect.issues.some((issue) => issue.code === code),
				),
			}));
		for (const code of codes) {
			expect(uncoveredCodes(codes, without(code))).toContain(code);
		}
		expect(uncoveredCodes([...codes, "a_new_code"], files)).toEqual([
			"a_new_code",
		]);
	});

	test("a case names only codes that @afora/core has (#297)", async () => {
		const codes = new Set(issueCodesOfCore());
		const unknown = files.flatMap((file) =>
			file.cases.flatMap((item) =>
				"issues" in item.expect
					? item.expect.issues
							.filter((issue) => !codes.has(issue.code))
							.map((issue) => `${item.id}: ${issue.code}`)
					: [],
			),
		);
		expect(unknown).toEqual([]);
	});
});

describe("coverage of the Std properties", () => {
	test("every Std property a spec can use has a valid and an invalid case, but `file` (#297)", async () => {
		const usable = codegen
			.catalog()
			.properties.filter(
				(property) => property.usable && property.name !== "file",
			)
			.map((property) => property.name);
		const std = await Bun.file(join(DIR, "specs/std.afora.json")).json();
		const boxOf = new Map<string, string>();
		for (const [name, blueprint] of Object.entries<{
			fields: { value: unknown };
		}>(std.blueprints)) {
			if (typeof blueprint.fields.value === "string")
				boxOf.set(blueprint.fields.value, name);
		}
		const cases = files.flatMap((file) => file.cases);
		const missing = usable.filter((name) => {
			const box = boxOf.get(name);
			const own = cases.filter((item) => item.target === box);
			return (
				!box ||
				!own.some((item) => "value" in item.expect) ||
				!own.some((item) => "issues" in item.expect)
			);
		});
		expect(missing).toEqual([]);
	});
});

describe("the comparison", () => {
	test("an object is compared by its keys, an array by its order (#297)", () => {
		expect(valueDifference({ a: 1, b: 2 }, { b: 2, a: 1 })).toBeUndefined();
		expect(valueDifference([1, 2], [2, 1])).toBeDefined();
	});

	test("an absent key is not null (#297)", () => {
		expect(valueDifference({ a: 1 }, { a: 1, b: null })).toBeDefined();
		expect(valueDifference({ a: 1, b: null }, { a: 1 })).toBeDefined();
		expect(valueDifference({ a: null }, { a: null })).toBeUndefined();
	});

	test("a number is not a string with the same digits (#297)", () => {
		expect(valueDifference({ a: 1 }, { a: "1" })).toBeDefined();
	});

	test("$match accepts a generated value of the right kind and nothing else (#297)", () => {
		const uuid = "019b0000-0000-7000-8000-000000000000";
		expect(
			valueDifference({ id: { $match: "uuid" } }, { id: uuid }),
		).toBeUndefined();
		expect(
			valueDifference({ id: { $match: "uuid" } }, { id: "abc" }),
		).toBeDefined();
		expect(
			valueDifference(
				{ at: { $match: "isoDateTime" } },
				{ at: "2026-12-19T10:00:00Z" },
			),
		).toBeUndefined();
		expect(
			valueDifference({ at: { $match: "isoDateTime" } }, { at: "2026-12-19" }),
		).toBeDefined();
		expect(valueDifference({ x: { $match: "any" } }, { x: 0 })).toBeUndefined();
		expect(valueDifference({ x: { $match: "any" } }, {})).toBeDefined();
		expect(valueDifference({ x: { $match: "nope" } }, { x: 1 })).toBeDefined();
	});

	test("issues are a set of code and path: order and repeats do not count (#297)", () => {
		const issue = (code: string, ...path: (string | number)[]) => ({
			code,
			path,
		});
		expect(
			outcomeDifference(
				{ issues: [issue("a", "x"), issue("b")] },
				{ issues: [issue("b"), issue("a", "x"), issue("a", "x")] },
			),
		).toBeUndefined();
		expect(
			outcomeDifference(
				{ issues: [issue("a", "x")] },
				{ issues: [issue("a", "y")] },
			),
		).toBeDefined();
		expect(
			outcomeDifference({ issues: [issue("a")] }, { value: 1 }),
		).toBeDefined();
	});
});
