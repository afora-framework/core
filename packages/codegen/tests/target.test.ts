import { afterAll, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SUPPORT_CASES } from "../src/support-data";
import { columnOf, discoverSupport, targetsOf } from "../src/target";
import { run } from "./project";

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

const rowOf = (row: string) =>
	Object.entries(SUPPORT_CASES).flatMap(([path, one]) =>
		one === row ? [path] : [],
	);
const writes = "provider contract > writes and reads > remove deletes the row";
const lock =
	"provider contract > transactions > commits the writes when the callback resolves";
const report = (cases: unknown[], name = "acme") => ({
	name,
	source: "1.0.0",
	cases,
});

describe("check --target", () => {
	test.each([
		[
			"the unique list of the entity",
			{ fields: { code: "string" }, unique: ["code"] },
		],
		["a slug", { fields: { code: "slug" } }],
	])(
		"check refuses a patch of a key unique by %s on dynamodb (#692)",
		async (_, order) => {
			const root = await mkdtemp(join(tmpdir(), "afora-target-"));
			folders.push(root);
			await writeFile(
				join(root, "afora.json"),
				JSON.stringify({
					version: 1,
					entities: { Order: { ...order, change: ["code"] } },
					repositories: { Orders: { entity: "Order" } },
					useCases: {
						Rename: {
							input: { id: "uuid", code: "string" },
							repositories: ["Orders"],
							response: { id: "uuid" },
							implementation: {
								steps: [
									{
										patch: "Orders",
										id: "$input.id",
										set: { code: "$input.code" },
										as: "order",
									},
									{ return: { id: "$input.id" } },
								],
							},
						},
					},
				}),
			);
			const cli = join(import.meta.dir, "../src/cli.ts");
			const checked = await run(
				root,
				"bun",
				cli,
				"check",
				"--target",
				"dynamodb",
			);
			expect(checked.output).toContain(
				"`patch` of a unique key is not offered",
			);
			expect(checked.code).toBe(1);
		},
	);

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
				...rowOf("writes").map((path) => ({
					path,
					state: "passed",
					assertions: 2,
				})),
				...rowOf("transactions").map((path) => ({
					path,
					state: "passed",
					assertions: 0,
				})),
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

describe("check --target reads what the spec derives", () => {
	const base = {
		version: 1,
		entities: {
			Order: {
				fields: {
					total: "number",
					contains: "string",
					code: "string",
				},
				unique: ["code"],
			},
		},
	};
	const rowsOn = (rest: object) =>
		targetsOf({ ...base, ...rest }, ["dynamodb"]).issues.map(
			({ message }) => message.split(" is not offered")[0],
		);
	const steps = (...implementation: object[]) => ({
		repositories: { Orders: { entity: "Order" } },
		useCases: {
			Run: {
				repositories: ["Orders"],
				implementation: { steps: implementation },
			},
		},
	});

	test("a generic report on a repository with no actions (#692)", () => {
		expect(
			rowsOn({
				repositories: { Orders: { entity: "Order" } },
				useCases: {
					R: {
						generic: "report",
						repository: "Orders",
						options: { give: { orders: "count" } },
					},
				},
			}),
		).toContain("Aggregates");
	});

	test.each([
		["Aggregates", { find: "Orders.aggregate", args: [{ give: {} }] }],
		["Full-text search", { find: "Orders.search", args: [{}] }],
		["Writes over many rows", { patchMany: "Orders", where: {}, set: {} }],
		[
			"`patch` of a unique key",
			{ patch: "Orders", id: "x", set: { code: "a" } },
		],
		["Row locks", { find: "Orders.findById", lock: true }],
		["Reads with `include`", { find: "Orders.findMany", include: { x: {} } }],
		[
			"`contains`",
			{
				find: "Orders.findMany",
				args: [{ where: { code: { contains: "a" } } }],
			},
		],
	])("a step: %s (#692)", (title, step) => {
		expect(rowsOn(steps(step))).toContain(title);
	});

	test("ids the database assigns, and what a transaction holds (#692)", () => {
		const rows = rowsOn({
			entities: { Order: { id: "serial", fields: { total: "number" } } },
			repositories: { Orders: { entity: "Order" } },
			delivery: {},
			idempotency: {},
			useCases: {
				P: { generic: "create", repository: "Orders", transaction: true },
			},
		});
		for (const title of [
			"Ids the database assigns",
			"Transactions",
			"Deliveries and jobs stored in a transaction",
			"Idempotent operations in a transaction",
		]) {
			expect(rows).toContain(title);
		}
	});

	test("a field named contains is not the operator (#692)", () => {
		expect(
			rowsOn(
				steps({
					find: "Orders.findMany",
					args: [{ where: { contains: "a" } }],
				}),
			),
		).not.toContain("`contains`");
	});

	test("a report with one case of a row does not hold it (#692)", () => {
		const column = columnOf(
			report([{ path: lock, state: "passed", assertions: 1 }]),
			"p",
		);
		expect("cells" in column && column.cells.transactions?.state).toBe(
			"not run",
		);
	});

	test("a stale cell is told (#692)", () => {
		const cells = {
			writes: { state: "holds", page: "", stale: true },
		} as const;
		const { warnings } = targetsOf(
			{ ...base, repositories: { Orders: { entity: "Order" } } },
			["acme"],
			[{ name: "acme", package: "acme-store", cells }],
		);
		expect(warnings.map(({ message }) => message).join()).toContain(
			"older than the code",
		);
	});
});
