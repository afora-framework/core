import { afterAll, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { columnOf, discoverSupport, targetsOf } from "../src/target";

const spec = {
	version: 1,
	entities: { Order: { fields: { total: "number" } } },
	repositories: { Orders: { entity: "Order" } },
	useCases: {
		PlaceOrder: { generic: "create", repository: "Orders", transaction: true },
	},
};

const folders: string[] = [];
afterAll(async () => {
	for (const folder of folders) await rm(folder, { recursive: true });
});

/** A project whose dependency `acme-store` publishes `report`. */
async function project(report: unknown): Promise<string> {
	const root = await mkdtemp(join(tmpdir(), "afora-target-"));
	folders.push(root);
	const pkg = join(root, "node_modules/acme-store");
	await mkdir(pkg, { recursive: true });
	await writeFile(
		join(root, "package.json"),
		JSON.stringify({ dependencies: { "acme-store": "1.0.0" } }),
	);
	await writeFile(
		join(pkg, "package.json"),
		JSON.stringify({
			name: "acme-store",
			afora: { support: "./support.json" },
		}),
	);
	await writeFile(join(pkg, "support.json"), JSON.stringify(report));
	return root;
}

const writes = "provider contract > writes and reads > remove deletes the row";
const lock =
	"provider contract > transactions > commits the writes when the callback resolves";
const report = (cases: unknown[], name = "acme") => ({
	name,
	source: "1.0.0",
	cases,
});

describe("check --target", () => {
	test("transaction: true against dynamodb gets that line with its page (#692)", () => {
		const { issues } = targetsOf(spec, ["dynamodb"]);
		expect(issues).toEqual([
			{
				path: ["useCases", "PlaceOrder", "transaction"],
				code: "unsupported_on_target",
				message:
					"Transactions is not offered by dynamodb: there are no transactions. https://github.com/afora-framework/core/blob/main/packages/dynamodb/README.md#what-it-does-not-do",
			},
		]);
	});

	test("the same spec against postgres has no issue (#692)", () => {
		expect(targetsOf(spec, ["postgres"]).issues).toEqual([]);
	});

	test("two targets give the issues of each (#692)", () => {
		const { issues } = targetsOf(spec, ["dynamodb", "postgres", "dynamodb"]);
		expect(issues.length).toBe(1);
	});

	test("what never ran is a warning, not a pass (#692)", () => {
		const { issues, warnings } = targetsOf(spec, ["lambda"]);
		expect(issues).toEqual([]);
		expect(warnings.length).toBe(1);
		expect(warnings[0]?.code).toBe("not_run_on_target");
		expect(warnings[0]?.message).toStartWith(
			"lambda: not run, so not known to hold: Properties, records and entities.",
		);
	});

	test("a project whose rows all hold prints nothing (#692)", () => {
		expect(targetsOf(spec, ["postgres", "memory"])).toEqual({
			issues: [],
			warnings: [],
		});
	});

	test("the table of an application holds the report of a package outside core (#692)", async () => {
		const root = await project(
			report([
				{ path: writes, state: "passed", assertions: 2 },
				{ path: lock, state: "passed", assertions: 0 },
			]),
		);
		const { columns, issues } = await discoverSupport(root);
		expect(issues).toEqual([]);
		expect(columns.map(({ name }) => name)).toEqual(["acme"]);
		const found = targetsOf(spec, ["acme"], columns);
		expect(found.issues.map(({ message }) => message)).toEqual([
			"Transactions is not offered by acme (as acme-store reports).",
		]);
	});

	test.each([
		[report([], "dynamodb"), "is the name of an adapter of afora"],
		[report([{ path: "x > y", state: "passed", assertions: 1 }]), "no row"],
		[report([{ path: writes, state: "holds", assertions: 1 }]), "not a state"],
		[{ name: "acme" }, "a report is"],
	])("a report that cannot be trusted is refused (#692)", (given, why) => {
		expect(columnOf(given, "acme-store")).toEqual({
			problem: expect.stringContaining(why),
		});
	});

	test("a report outside its package is not read (#692)", async () => {
		const root = await project(report([]));
		await writeFile(join(root, "outside.json"), JSON.stringify(report([])));
		await writeFile(
			join(root, "node_modules/acme-store/package.json"),
			JSON.stringify({ afora: { support: "./../../outside.json" } }),
		);
		const { columns, issues } = await discoverSupport(root);
		expect(columns).toEqual([]);
		expect(issues[0]?.code).toBe("invalid_support_report");
	});
});
