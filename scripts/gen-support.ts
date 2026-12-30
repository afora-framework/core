/**
 * Writes the tables of docs/support.md (#692) from runs: the contract kits
 * over each adapter, and the check each runtime has. How every case ended is
 * kept in tests/support/results.json, so the page is checked without a server.
 * The codegen data of `check --target` is written beside it.
 *
 * In memory and SQLite always run. Postgres runs with AFORA_POSTGRES_URL,
 * MySQL with AFORA_MYSQL_URL (and MariaDB with AFORA_MARIADB_URL), DynamoDB
 * Local with DYNAMODB_ENDPOINT. What does not run keeps its last result, shown
 * as stale once the code that gave it changes. A case that asserted nothing is
 * never told as holding.
 *
 *   bun scripts/gen-support.ts               run what can run, write the files
 *   bun scripts/gen-support.ts --runtimes    the same, and the runtimes
 *   bun scripts/gen-support.ts --all         all of it, and fail when a server is missing
 *   bun scripts/gen-support.ts --check       run nothing; exit 1 when a file is not what the results give
 *   bun scripts/gen-support.ts --check --all run all of it, and exit 1 when a file differs or a result is stale
 */
import {
	existsSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { deliveryContract } from "../src/testing/delivery-contract";
import { idempotencyContract } from "../src/testing/idempotency-contract";
import {
	type ContractRunner,
	providerContract,
} from "../src/testing/provider-contract";
import {
	type RecordedCase,
	recordedRunner,
} from "../src/testing/recorded-runner";
import {
	ADAPTERS,
	type Cases,
	NO_ROWS,
	NOT_OFFERED,
	PROVIDER_ROWS,
	type Reason,
	type Row,
	RUNTIME_ROWS,
	RUNTIMES,
	SERVICES,
} from "./support-map";

const root = join(import.meta.dir, "..");
const START = "<!-- support:start (bun run docs:support writes this block) -->";
const END = "<!-- support:end -->";

/** `empty`: it passed and asserted nothing. A case that did not run is absent. */
export type CaseState = "holds" | "empty" | "fails";
export interface Kept {
	/** Of the code that gave the result. */
	readonly source: string;
	readonly cases: Readonly<Record<string, CaseState>>;
	/** For a row of {@link VERSIONED}: the Node and the code that ran it. */
	readonly on?: Readonly<Record<string, { node: string; source: string }>>;
}
export type Results = Record<string, Kept>;

/**
 * What to keep of a run. A row this Node cannot run keeps what a newer one
 * recorded, with the version and the code of that run.
 */
export function heldOn(
	column: string,
	cases: Kept["cases"],
	previous: Kept | undefined,
	source: string,
	node: string,
): Kept {
	const kept = { ...cases };
	const on: Record<string, { node: string; source: string }> = {};
	for (const id of VERSIONED[column] ?? []) {
		if (kept[id]) {
			on[id] = { node, source };
			continue;
		}
		const held = previous?.cases[id];
		const ran = previous?.on?.[id];
		if (held && ran) {
			kept[id] = held;
			on[id] = ran;
		}
	}
	return {
		source,
		cases: kept,
		...(Object.keys(on).length > 0 ? { on } : {}),
	};
}

/** Every case the kits register, whatever a provider takes. */
export function kitPaths(): string[] {
	const listing = recordedRunner({
		describe: (_, body) => body(),
		it: () => {},
		expect: () => ({ toBe: () => {}, toEqual: () => {} }),
	});
	for (const kit of [providerContract, deliveryContract, idempotencyContract]) {
		kit(listing.runner as ContractRunner, () => ({}) as never);
	}
	return listing.report().cases.map(({ path }) => path);
}

const SERVICE_KITS: Readonly<Record<string, (runner: ContractRunner) => void>> =
	{
		// `require`, so the root type check does not follow the package.
		storage: (runner) =>
			require("../packages/storage/src/contract").storageContract(runner, {
				name: "listed",
				create: () => ({}) as never,
			}),
		// `received`, so the cases of what was delivered are listed too.
		mail: (runner) =>
			require("../packages/mail/src/testing").mailContract(runner, {
				create: () => ({}) as never,
				received: () => undefined,
			}),
		// Every capability of the gateway in memory, so each case of it is listed.
		payments: (runner) => {
			const kit = require("../packages/payments/src/testing");
			kit.paymentGatewayContract(runner, {
				create: () => kit.memoryGateway(),
				settle: () => {},
				completeCheckout: () => "",
				subscription: { plan: "plan", customer: "customer" },
			});
		},
	};

/** The kit names its suite after the implementation: the rows do not. */
export const unnamed = (service: string, path: string) =>
	path
		.replace(
			/^(?:.*? > )?service contract(?: \(.*?\))? > /,
			`${service} contract > `,
		)
		.replace(
			/^payment gateway contract(?: \(.*?\))?: /,
			`${service} contract > `,
		);

/** The cases of the kit of a service. */
export function servicePaths(service: string): string[] {
	const listing = recordedRunner({
		describe: (_, body) => body(),
		it: () => {},
		expect: () => ({ toBe: () => {}, toEqual: () => {} }),
	});
	SERVICE_KITS[service]?.(listing.runner as ContractRunner);
	return listing.report().cases.map(({ path }) => unnamed(service, path));
}

/** The cases of each row; a case in no row and a row with no case are problems. */
export function rowsOf(
	paths: readonly string[],
	rows: readonly Row[],
): { byRow: Map<string, string[]>; problems: string[] } {
	const byRow = new Map(rows.map(({ id }) => [id, [] as string[]]));
	const problems: string[] = [];
	for (const path of paths) {
		const row = rows.find(({ cases }) => cases.test(path));
		if (row) byRow.get(row.id)?.push(path);
		else problems.push(`no row of scripts/support-map.ts takes "${path}".`);
	}
	for (const [id, taken] of byRow) {
		if (taken.length === 0) problems.push(`row "${id}" has no case.`);
	}
	return { byRow, problems };
}

export interface Cell {
	readonly state: "holds" | "not offered" | "fails" | "not run";
	/** Holds, and the adapter does not offer some of the row. */
	readonly partial?: boolean;
	readonly reason?: Reason;
}

/**
 * The cell of a row on an adapter. A case that asserted nothing, or did not
 * run beside cases that did, needs a declared reason.
 */
export function cellOf(
	paths: readonly string[],
	cases: Readonly<Record<string, CaseState>> | undefined,
	reason: Reason | undefined,
): Cell | { readonly problem: string } {
	const states = paths.map((path) => cases?.[path]);
	if (states.includes("fails")) return { state: "fails" };
	const holds = states.includes("holds");
	const empty = paths.filter((_, at) => states[at] === "empty");
	if (empty.length > 0 && !reason) {
		return {
			problem: `asserted nothing and declares no reason: "${empty.join('", "')}"`,
		};
	}
	// A case that did not run says nothing. A kit does not register some cases
	// of what a provider declares it lacks: none of the row ran, the kit did.
	if (states.length === 0 || states.includes(undefined)) {
		// "… in a transaction" is a kit a provider without one does not register.
		const kit = `${paths[0]?.split(" > ")[0]?.replace(/ in a transaction$/, "")} > `;
		return reason &&
			states.every((state) => state === undefined) &&
			Object.keys(cases ?? {}).some((path) => path.startsWith(kit))
			? { state: "not offered", reason }
			: { state: "not run" };
	}
	if (!holds) {
		return { state: "not offered", reason: reason as Reason };
	}
	if (empty.length === 0) return { state: "holds" };
	return { state: "holds", partial: true, reason: reason as Reason };
}

/** The runs of one adapter, as one: a failure wins, then what asserted. */
export function mergedCases(
	runs: readonly (readonly RecordedCase[])[],
): Record<string, CaseState> {
	const rank = { empty: 1, holds: 2, fails: 3 } as const;
	const merged: Record<string, CaseState> = {};
	for (const cases of runs) {
		for (const { path, state, assertions } of cases) {
			if (state === "not-run") continue;
			const next: CaseState =
				state === "failed" ? "fails" : assertions > 0 ? "holds" : "empty";
			const held = merged[path];
			if (!held || rank[next] > rank[held]) merged[path] = next;
		}
	}
	return Object.fromEntries(
		Object.entries(merged).sort(([a], [b]) => (a < b ? -1 : 1)),
	);
}

/** The sources under a folder, or one file, without its tests. */
function sourcesOf(path: string): string[] {
	const full = join(root, path);
	if (path.endsWith(".ts") || path.endsWith(".mjs")) return [path];
	return readdirSync(full, { recursive: true, encoding: "utf8" })
		.filter((file) => /\.ts$/.test(file) && !/\.(test|sandbox)\.ts$/.test(file))
		.sort()
		.map((file) => `${path}/${file}`);
}

/** The code of the files, without comments, types and layout, and the versions of what they run on. */
export function digestOf(
	files: readonly (readonly [name: string, code: string])[],
): string {
	const compiler = new Bun.Transpiler({ loader: "ts", minifyWhitespace: true });
	const hash = new Bun.CryptoHasher("sha256");
	for (const [name, code] of files) {
		const text = /\.(ts|mjs)$/.test(name) ? compiler.transformSync(code) : code;
		hash.update(`${name}\n${text}\n`);
	}
	return hash.digest("hex").slice(0, 16);
}

/** The range a package asks for of a dependency, part of what it ran on. */
function rangeOf(folder: string, name: string): [string, string] {
	const manifest = JSON.parse(
		readFileSync(join(root, folder, "package.json"), "utf8"),
	);
	const range =
		manifest.devDependencies?.[name] ?? manifest.peerDependencies?.[name];
	return [name, String(range)];
}

const KITS = ["src/testing", "src/core/repository", "src/core/delivery"];
const DRIZZLE = [...KITS, "packages/drizzle/src"];

/** What each column ran: the paths, and the dependency. */
const SOURCES: Readonly<
	Record<string, readonly [string[], [string, string]?]>
> = {
	memory: [KITS],
	sqlite: [DRIZZLE, ["packages/drizzle", "drizzle-orm"]],
	postgres: [DRIZZLE, ["packages/drizzle", "drizzle-orm"]],
	mysql: [DRIZZLE, ["packages/drizzle", "drizzle-orm"]],
	mariadb: [DRIZZLE, ["packages/drizzle", "drizzle-orm"]],
	dynamodb: [
		[...KITS, "packages/dynamodb/src"],
		["packages/dynamodb", "@aws-sdk/lib-dynamodb"],
	],
	bun: [["src"]],
	node: [["src", "scripts/smoke.mjs"]],
	workers: [["src", "packages/workers/src"]],
	lambda: [["src", "packages/lambda/src"]],
	browser: [["src", "tests/bundle-size/bundle-size.test.ts"]],
	"storage-memory": [["src/testing", "packages/storage/src"]],
	"storage-local": [["src/testing", "packages/storage/src"]],
	"storage-s3": [["src/testing", "packages/storage/src"]],
	"mail-memory": [["src/testing", "packages/mail/src"]],
	"mail-smtp": [["src/testing", "packages/mail/src"]],
	"payments-memory": [["src/testing", "packages/payments/src"]],
};

/** The image of the server of each column, as the job that reruns it pins it. */
const SERVERS: Readonly<Record<string, readonly [string, RegExp]>> = {
	postgres: ["guarantees", /image: postgres:\S+/g],
	mysql: ["guarantees", /image: mysql:\S+/g],
	mariadb: ["guarantees", /image: mariadb:\S+/g],
	dynamodb: ["guarantees", /image: amazon\/dynamodb-local:\S+/g],
	"storage-s3": ["ci", /MINIO_IMAGE: \S+/g],
	"mail-smtp": ["ci", /image: axllent\/mailpit:\S+/g],
};

function sourceOf(column: string): string {
	const [paths, dependency] = SOURCES[column] as [string[], [string, string]?];
	const files: [string, string][] = paths
		.flatMap(sourcesOf)
		.map((file) => [file, readFileSync(join(root, file), "utf8")]);
	if (dependency) {
		const [name, range] = rangeOf(...dependency);
		files.push([name, range]);
	}
	const server = SERVERS[column];
	if (server) {
		const [workflow, image] = server;
		const used =
			readFileSync(
				join(root, `.github/workflows/${workflow}.yml`),
				"utf8",
			).match(image) ?? [];
		files.push(["server", [...new Set(used)].join("\n")]);
	}
	return digestOf(files);
}

const escaped = (text: string) => text.replaceAll("|", "\\|");
const row = (cells: readonly string[]) => `| ${cells.join(" | ")} |`;
const table = (head: readonly string[], rows: readonly string[][]) =>
	[row(head), row(head.map(() => "---")), ...rows.map(row)].join("\n");
const fromDocs = (path: string) =>
	path.startsWith("docs/") ? path.slice(5) : `../${path}`;

export interface Rendered {
	readonly block: string;
	/** Of codegen's `check --target`. */
	readonly data: string;
	readonly problems: string[];
}

/** The page and the data of codegen, from the results. */
export function render(
	results: Results,
	sources: Readonly<Record<string, string>>,
): Rendered {
	const { byRow, problems } = rowsOf(kitPaths(), PROVIDER_ROWS);
	const stale = (column: string) =>
		results[column] !== undefined && results[column].source !== sources[column];
	const reasons = new Map<string, Reason & { adapter: string }>();
	const cells: Record<string, Record<string, object>> = {};

	const text = (column: string, cell: Cell, file: string) => {
		const link =
			cell.state === "not offered"
				? `[not offered](${fromDocs(cell.reason?.page ?? "")})`
				: cell.state === "not run"
					? `[not run](${fromDocs(file)})`
					: `[${cell.state}](${fromDocs(file)})`;
		const part = cell.partial
			? `, [not offered](${fromDocs(cell.reason?.page ?? "")}) in part`
			: "";
		const old = cell.state !== "not run" && stale(column) ? " (stale)" : "";
		return `${link}${part}${old}`;
	};
	const tell = (column: string, id: string, cell: Cell, file: string) => {
		cells[column] ??= {};
		(cells[column] as Record<string, object>)[id] = {
			state: cell.state,
			...(cell.partial ? { partial: true } : {}),
			...(cell.state !== "not run" && stale(column) ? { stale: true } : {}),
			...(cell.reason
				? { reason: cell.reason.reason, page: cell.reason.page }
				: { page: file }),
		};
	};

	const providers = PROVIDER_ROWS.map(({ id, title, file }) => [
		title,
		...ADAPTERS.map((adapter) => {
			const declared = NOT_OFFERED[adapter.id]?.[id];
			const paths = byRow.get(id) ?? [];
			const cell = cellOf(paths, results[adapter.id]?.cases, declared);
			if ("problem" in cell) {
				problems.push(`${adapter.title}, ${id}: ${cell.problem}`);
				return "";
			}
			if (cell.reason) {
				reasons.set(`${adapter.id} ${id}`, {
					...cell.reason,
					adapter: adapter.title,
				});
			}
			tell(adapter.id, id, cell, file);
			return text(adapter.id, cell, file);
		}),
	]);

	// MariaDB runs the cases of MySQL; one column, and what differs is said.
	const differs: string[] = [];
	const { mysql, mariadb } = results;
	if (mysql && mariadb) {
		for (const { id, title } of PROVIDER_ROWS) {
			const of = (kept: Kept) =>
				(byRow.get(id) ?? []).map((path) => kept.cases[path] ?? "not run");
			if (of(mysql).join() !== of(mariadb).join()) differs.push(title);
		}
	}
	const maria = !mariadb
		? "MariaDB was not run."
		: differs.length === 0
			? `MariaDB ran the same cases with the same results${stale("mariadb") ? " (stale)" : ""}.`
			: `On MariaDB the results differ in: ${differs.join(", ")}.`;

	const runtimes = RUNTIME_ROWS.map((one) => [
		one.title,
		...RUNTIMES.map(({ id }) => {
			const source = one.on[id];
			const file =
				typeof source === "string" ? "scripts/smoke.mjs" : (source?.file ?? "");
			const held = results[id]?.cases[one.id];
			const cell: Cell =
				held === "holds"
					? { state: "holds" }
					: held === "fails"
						? { state: "fails" }
						: { state: "not run" };
			tell(id, one.id, cell, file);
			if (file === "") return "not run";
			const ran = results[id]?.on?.[one.id];
			if (!ran || cell.state === "not run") return text(id, cell, file);
			const old = ran.source === sources[id] ? "" : " (stale)";
			return `${text(id, cell, file).replace(" (stale)", "")} on Node ${ran.node}${old}`;
		}),
	]);

	const serviceTables = () =>
		SERVICES.flatMap((service) => {
			const { byRow, problems: own } = rowsOf(
				servicePaths(service.id),
				service.rows,
			);
			problems.push(...own);
			const rows = service.rows.map(({ id, title, file }) => [
				title,
				...service.columns.map((column) => {
					const declared = service.notOffered[column.id]?.[id];
					const paths = byRow.get(id) ?? [];
					const cell = cellOf(paths, results[column.id]?.cases, declared);
					if ("problem" in cell) {
						problems.push(`${column.title}, ${id}: ${cell.problem}`);
						return "";
					}
					if (cell.reason) {
						reasons.set(`${column.id} ${id}`, {
							...cell.reason,
							adapter: column.title,
						});
					}
					return text(column.id, cell, file);
				}),
			]);
			const why = service.rows.flatMap(({ id, title }) =>
				service.columns.flatMap((column) => {
					const reason = reasons.get(`${column.id} ${id}`);
					reasons.delete(`${column.id} ${id}`);
					return reason
						? [`- ${column.title}, ${title}: ${escaped(reason.reason)}.`]
						: [];
				}),
			);
			return [
				"",
				`### ${service.title}`,
				"",
				table(
					["Capability", ...service.columns.map(({ title }) => title)],
					rows,
				),
				...(why.length > 0 ? ["", ...why.sort()] : []),
				...(service.note ? ["", service.note] : []),
			];
		});

	const block = [
		START,
		"",
		NO_ROWS,
		"",
		"## By provider",
		"",
		table(["Capability", ...ADAPTERS.map(({ title }) => title)], providers),
		"",
		`MySQL: ${maria}`,
		"",
		"Why something is not offered:",
		"",
		...[...reasons]
			.map(([key, { adapter, reason }]) => {
				const id = key.split(" ")[1] as string;
				const title = PROVIDER_ROWS.find((each) => each.id === id)?.title;
				return `- ${adapter}, ${title}: ${escaped(reason)}.`;
			})
			.sort(),
		"",
		"## By runtime",
		"",
		table(["Feature", ...RUNTIMES.map(({ title }) => title)], runtimes),
		"",
		"## By service",
		...serviceTables(),
		"",
		END,
	].join("\n");

	const rows = [...PROVIDER_ROWS, ...RUNTIME_ROWS];
	const data = `// Written by \`bun run docs:support\` from tests/support/results.json.

/** A cell of docs/support.md. */
export interface SupportCell {
	readonly state: "holds" | "not offered" | "fails" | "not run";
	readonly partial?: boolean;
	/** The code changed after the run that gave the cell. */
	readonly stale?: boolean;
	readonly reason?: string;
	/** From the root of the repository. */
	readonly page: string;
}

/** The title of each row. */
export const SUPPORT_ROWS: Readonly<Record<string, string>> = ${JSON.stringify(Object.fromEntries(rows.map(({ id, title }) => [id, title])), null, "\t")};

/** The row of a case, by its path: what reads the report of a package. */
export const SUPPORT_CASES: Readonly<Record<string, string>> = ${JSON.stringify(Object.fromEntries([...byRow].flatMap(([id, paths]) => paths.map((path) => [path, id]))), null, "\t")};

/** By target, then by row. */
export const SUPPORT: Readonly<Record<string, Readonly<Record<string, SupportCell>>>> = ${JSON.stringify(cells, null, "\t")};
`;
	return { block, data, problems };
}

/** The page with the block in place of the one it holds. */
export function written(page: string, block: string): string | undefined {
	const [from, to] = [page.indexOf(START), page.indexOf(END)];
	if (from < 0 || to < from) return undefined;
	return page.slice(0, from) + block + page.slice(to + END.length);
}

/** Without the marks of staleness, which `--check` alone does not refuse. */
export const unmarked = (text: string) => text.replaceAll(" (stale)", "");

async function spawn(command: string[], cwd: string, env: object) {
	const child = Bun.spawn(command, {
		cwd,
		env: { ...process.env, ...env },
		stdout: "inherit",
		stderr: "inherit",
	});
	return await child.exited;
}

/** The kit tests of each package, and the adapters whose cases they record. */
const KIT_RUNS = [
	{
		cwd: ".",
		files: [
			"src/testing/provider-contract.test.ts",
			"src/testing/delivery-contract.test.ts",
			"src/testing/idempotency-contract.test.ts",
		],
		adapters: ["memory"],
	},
	{
		cwd: "packages/drizzle",
		files: [
			"src/sqlite.test.ts",
			"src/delivery.test.ts",
			"src/idempotency.test.ts",
			"tests/support-postgres.test.ts",
			"src/mysql-provider.test.ts",
			"src/mysql-delivery.test.ts",
			"src/mysql-idempotency.test.ts",
		],
		adapters: ["sqlite", "postgres", "mysql", "mariadb"],
	},
	{
		cwd: "packages/dynamodb",
		files: [
			"tests/indexes.test.ts",
			"tests/delivery.test.ts",
			"tests/idempotency.test.ts",
		],
		adapters: ["dynamodb"],
	},
	{
		cwd: "packages/storage",
		files: [
			"tests/memory.test.ts",
			"tests/local.test.ts",
			"tests/s3-integration.test.ts",
		],
		adapters: ["storage-memory", "storage-local", "storage-s3"],
	},
	{
		cwd: "packages/mail",
		files: ["tests/memory.test.ts", "tests/smtp-integration.test.ts"],
		adapters: ["mail-memory", "mail-smtp"],
	},
	{
		cwd: "packages/payments",
		files: ["tests/memory.test.ts"],
		adapters: ["payments-memory"],
	},
] as const;

const NEEDS: Readonly<Record<string, string | undefined>> = {
	memory: undefined,
	sqlite: undefined,
	postgres: "AFORA_POSTGRES_URL",
	mysql: "AFORA_MYSQL_URL",
	mariadb: "AFORA_MARIADB_URL",
	dynamodb: "DYNAMODB_ENDPOINT",
	"storage-memory": undefined,
	"storage-local": undefined,
	"storage-s3": "STORAGE_INTEGRATION",
	"mail-memory": undefined,
	"mail-smtp": "MAIL_INTEGRATION",
	"payments-memory": undefined,
};

/** Run by the job of their package, with its server: `--all` does not ask for them. */
const ELSEWHERE: ReadonlySet<string> = new Set(["storage-s3", "mail-smtp"]);

/** The adapters this run can try, and how each of their cases ended. */
export async function runKits(
	folder: string,
	run: typeof spawn = spawn,
	only = "",
): Promise<Ran> {
	const asked = Object.entries(NEEDS)
		.filter(([id]) => id.startsWith(only))
		.filter(([, variable]) => !variable || process.env[variable])
		.map(([id]) => id);
	const problems: string[] = [];
	const broken = new Set<string>();
	for (const { cwd, files, adapters } of KIT_RUNS) {
		if (!adapters.some((id) => asked.includes(id))) continue;
		const exit = await run(
			[
				process.execPath,
				"test",
				"--timeout",
				"180000",
				"-t",
				"provider contract|delivery contract|idempotent operations|service contract|webhook signatures",
				...files,
			],
			join(root, cwd),
			{ AFORA_SUPPORT_DIR: folder },
		);
		if (exit !== 0) {
			for (const id of adapters) broken.add(id);
			problems.push(
				`bun test ended with ${exit} in ${cwd}: nothing recorded for ${adapters.join(", ")}.`,
			);
		}
	}
	const runs = new Map<string, RecordedCase[][]>();
	for (const file of readdirSync(folder)) {
		const { adapter, cases } = JSON.parse(
			readFileSync(join(folder, file), "utf8"),
		);
		if (!adapter) continue;
		const service = SERVICES.find(({ id }) => adapter.startsWith(`${id}-`));
		const named = service
			? (cases as RecordedCase[]).map((one) => ({
					...one,
					path: unnamed(service.id, one.path),
				}))
			: cases;
		runs.set(adapter, [...(runs.get(adapter) ?? []), named]);
	}
	const cases: Ran["cases"] = {};
	for (const id of asked) {
		const merged = mergedCases(runs.get(id) ?? []);
		if (!broken.has(id)) cases[id] = merged;
		else problems.push(...failuresOf(id, merged));
	}
	return { cases, problems };
}

/** What the runs gave, by column, and why something of them is not recorded. */
interface Ran {
	readonly cases: Record<string, Kept["cases"]>;
	readonly problems: string[];
}

const failuresOf = (column: string, cases: Kept["cases"]) =>
	Object.entries(cases)
		.filter(([, state]) => state === "fails")
		.map(([path]) => `${column}: fails: ${path}`);

/** The rows that need a newer Node than some runs have: argon2 is native from 24.7. */
const VERSIONED: Readonly<Record<string, readonly string[]>> = {
	node: ["passwords"],
};

/** What of a column says the same on every version the runs are made on. */
export function comparable(
	column: string,
	cases: Readonly<Record<string, CaseState>>,
): Record<string, CaseState> {
	const skip = VERSIONED[column] ?? [];
	return Object.fromEntries(
		Object.entries(cases).filter(([id]) => !skip.includes(id)),
	);
}

/** The test cases of a junit report of `bun test`. */
export function junitCases(
	xml: string,
): { file: string; name: string; state: CaseState }[] {
	const unescaped = (text: string) =>
		text
			.replaceAll("&lt;", "<")
			.replaceAll("&gt;", ">")
			.replaceAll("&quot;", '"')
			.replaceAll("&apos;", "'")
			.replaceAll("&amp;", "&");
	const found: { file: string; name: string; state: CaseState }[] = [];
	for (const [, attributes, inside = ""] of xml.matchAll(
		/<testcase ([^>]*?)(?:\/>|>([\s\S]*?)<\/testcase>)/g,
	)) {
		const of = (key: string) =>
			unescaped(
				new RegExp(`\\b${key}="([^"]*)"`).exec(attributes ?? "")?.[1] ?? "",
			);
		if (inside?.includes("<skipped")) continue;
		found.push({
			file: of("file"),
			name: `${of("classname")} ${of("name")}`,
			state: inside.includes("<failure")
				? "fails"
				: of("assertions") === "0"
					? "empty"
					: "holds",
		});
	}
	return found;
}

/** The rows of a runtime from the cases that ran: all of them must hold. */
function runtimeCases(
	runtime: "bun" | "workers" | "lambda" | "browser",
	ran: ReturnType<typeof junitCases>,
): Record<string, CaseState> {
	return Object.fromEntries(
		RUNTIME_ROWS.flatMap(({ id, on }): [string, CaseState][] => {
			const wanted: Cases | undefined = on[runtime];
			if (!wanted) return [];
			const states = ran
				.filter(
					({ file, name }) =>
						wanted.file.endsWith(file) && (wanted.name?.test(name) ?? true),
				)
				.map(({ state }) => state);
			if (states.includes("fails")) return [[id, "fails"]];
			return states.includes("holds") ? [[id, "holds"]] : [];
		}),
	);
}

/** Runs the check of every runtime. */
async function runRuntimes(folder: string): Promise<Ran> {
	const found: Ran["cases"] = {};
	const problems: string[] = [];
	// Builds dist/, which the browser cases read, and runs smoke.mjs on Node.
	const smoke = await spawn([process.execPath, "run", "smoke"], root, {
		AFORA_SUPPORT_DIR: folder,
	});
	const node = join(folder, "node.json");
	const checked: string[] =
		smoke === 0 && existsSync(node)
			? JSON.parse(readFileSync(node, "utf8")).checked
			: [];
	if (smoke !== 0) {
		problems.push(`smoke ended with ${smoke}: nothing recorded for node.`);
	}
	const onNode = Object.fromEntries(
		RUNTIME_ROWS.flatMap(({ id, on }): [string, CaseState][] => {
			if (!on.node) return [];
			return checked.includes(on.node) ? [[id, "holds"]] : [];
		}),
	);
	if (smoke === 0) found.node = onNode;
	for (const runtime of ["bun", "workers", "lambda", "browser"] as const) {
		const files = [
			...new Set(RUNTIME_ROWS.flatMap(({ on }) => on[runtime]?.file ?? [])),
		];
		// Each package is run from its own folder, which maps `@afora/core`.
		const byFolder = new Map<string, string[]>();
		for (const file of files) {
			const [, cwd = ".", rest = file] =
				/^(packages\/[^/]+)\/(.*)$/.exec(file) ?? [];
			byFolder.set(cwd, [...(byFolder.get(cwd) ?? []), rest]);
		}
		const ran: ReturnType<typeof junitCases> = [];
		let broken = false;
		for (const [cwd, own] of byFolder) {
			const report = join(folder, `${runtime}.xml`);
			rmSync(report, { force: true });
			const exit = await spawn(
				[
					process.execPath,
					"test",
					"--timeout",
					"180000",
					"--reporter=junit",
					`--reporter-outfile=${report}`,
					...own.map((file) => `./${file}`),
				],
				join(root, cwd),
				{},
			);
			if (exit !== 0) {
				broken = true;
				problems.push(
					`bun test ended with ${exit} in ${cwd}: nothing recorded for ${runtime}.`,
				);
			}
			if (existsSync(report)) {
				ran.push(...junitCases(readFileSync(report, "utf8")));
			}
		}
		const cases = runtimeCases(runtime, ran);
		if (!broken) found[runtime] = cases;
		else problems.push(...failuresOf(runtime, cases));
	}
	return { cases: found, problems };
}

/** What a column of {@link ELSEWHERE} needs set, for `--all` to run it. */
const VARIABLES: Readonly<Record<string, string>> = {
	"storage-s3":
		"STORAGE_INTEGRATION=1, AWS_ACCESS_KEY_ID and AWS_SECRET_ACCESS_KEY, with its MinIO",
	"mail-smtp":
		"MAIL_INTEGRATION=1, MAIL_INTEGRATION_USER, MAIL_INTEGRATION_PASS, MAIL_INTEGRATION_CA and MAIL_INTEGRATION_TLS_CA, with its two Mailpit",
};

/** How to record a column again. */
export const howToRecord = (column: string) =>
	`${VARIABLES[column] ? `set ${VARIABLES[column]}, and ` : ""}run \`bun run docs:support --all\` (CONTRIBUTING.md, "Record what runs where")`;

/** Runs the columns that start with `only` and compares their states. */
async function checkOnly(only: string, results: Results): Promise<number> {
	const folder = mkdtempSync(join(tmpdir(), "afora-support-"));
	try {
		const { cases, problems } = await runKits(folder, spawn, only);
		if (!(only in cases))
			problems.push(`${only} did not run: set its variables.`);
		for (const [column, ran] of Object.entries(cases)) {
			const sorted = (held: Kept["cases"]) =>
				JSON.stringify(Object.entries(held).sort());
			if (sorted(results[column]?.cases ?? {}) !== sorted(ran)) {
				problems.push(
					`tests/support/results.json is not what ran: ${column}. To record it, ${howToRecord(column)}.`,
				);
			}
		}
		if (problems.length === 0) return 0;
		console.error(problems.join("\n"));
		return 1;
	} finally {
		rmSync(folder, { recursive: true, force: true });
	}
}

/** The major and minor of the `node` that runs the smoke check. */
const nodeVersion = () =>
	Bun.spawnSync(["node", "--version"])
		.stdout.toString()
		.trim()
		.replace(/^v(\d+\.\d+).*$/, "$1");

async function main(argv: readonly string[]): Promise<number> {
	const flags = new Set(argv);
	const [check, all] = [flags.has("--check"), flags.has("--all")];
	const value = (flag: string, otherwise: string) => {
		const at = argv.indexOf(flag);
		return at === -1 ? join(root, otherwise) : (argv[at + 1] as string);
	};
	const page = value("--page", "docs/support.md");
	const kept = value("--results", "tests/support/results.json");
	const data = value("--data", "packages/codegen/src/support-data.ts");
	const problems: string[] = [];
	const results: Results = existsSync(kept)
		? JSON.parse(readFileSync(kept, "utf8"))
		: {};
	const sources = Object.fromEntries(
		Object.keys(SOURCES).map((column) => [column, sourceOf(column)]),
	);

	// The job of a package checks its own columns, with its server.
	const only = argv[argv.indexOf("--only") + 1];
	if (argv.includes("--only")) return checkOnly(only ?? "", results);

	// `--check` alone runs nothing: the job with servers reruns and compares.
	const next: Results = { ...results };
	if (!check || all) {
		if (all) {
			for (const [id, variable] of Object.entries(NEEDS)) {
				if (variable && !process.env[variable] && !ELSEWHERE.has(id)) {
					problems.push(`not every provider ran: set ${variable}.`);
				}
			}
		}
		const folder = mkdtempSync(join(tmpdir(), "afora-support-"));
		try {
			const kits = await runKits(folder);
			const runtimes =
				all || flags.has("--runtimes")
					? await runRuntimes(folder)
					: { cases: {}, problems: [] };
			problems.push(...kits.problems, ...runtimes.problems);
			for (const [column, cases] of Object.entries({
				...kits.cases,
				...runtimes.cases,
			})) {
				if (Object.keys(cases).length === 0) {
					problems.push(`${column} was asked and no case of it ran.`);
					continue;
				}
				problems.push(...failuresOf(column, cases));
				next[column] = heldOn(
					column,
					cases,
					results[column],
					sources[column] as string,
					VERSIONED[column] ? nodeVersion() : "",
				);
			}
		} finally {
			rmSync(folder, { recursive: true, force: true });
		}
	}

	const made = render(next, sources);
	problems.push(...made.problems);
	const text = readFileSync(page, "utf8");
	const out = written(text, made.block);
	if (out === undefined) {
		console.error(`${page} needs the lines ${START} and ${END}.`);
		return 1;
	}
	const json = `${JSON.stringify(next, null, "\t")}\n`;
	const held = (file: string) =>
		existsSync(file) ? readFileSync(file, "utf8") : "";
	if (check) {
		const same = all
			? // The same states: the run of a server gives no other word.
				Object.entries(next).every(([column, { cases }]) => {
					const sorted = (held: Kept["cases"]) =>
						JSON.stringify(Object.entries(comparable(column, held)).sort());
					return sorted(results[column]?.cases ?? {}) === sorted(cases);
				})
			: true;
		if (!same) problems.push("tests/support/results.json is not what ran.");
		if (all) {
			for (const [column, { source }] of Object.entries(results)) {
				if (source !== sources[column]) {
					problems.push(`${column} is stale: ${howToRecord(column)}.`);
				}
			}
		}
		for (const [file, content] of [
			[page, out],
			[data, made.data],
		] as const) {
			// The data file is formatted by biome after it is written.
			const laid = file === data ? formatted : (text: string) => text;
			const read = (text: string) =>
				unmarked(laid(text)).replaceAll("stale:true", "");
			if (read(held(file)) === read(content)) {
				continue;
			}
			problems.push(`${file} is stale: run \`bun run docs:support\`.`);
		}
	} else {
		writeFileSync(page, out);
		writeFileSync(kept, json);
		writeFileSync(data, made.data);
	}
	if (problems.length > 0) {
		console.error([...new Set(problems)].join("\n"));
		return 1;
	}
	for (const [column, { source }] of Object.entries(next)) {
		if (source !== sources[column]) console.log(`${column}: stale.`);
	}
	console.log(
		check ? "docs/support.md is up to date." : "Wrote docs/support.md.",
	);
	return 0;
}

/** A text without its layout, trailing commas and quotes. */
const formatted = (text: string) => text.replace(/[\s,"']/g, "");

if (import.meta.main) process.exit(await main(process.argv.slice(2)));
