/**
 * Runs the guarantees of `@afora/core/testing` on each provider and writes
 * the tables of docs/guarantees.md. How each check ended is kept in
 * tests/guarantees/results.json, so the page is checked without a server.
 *
 * In memory and SQLite always run. Postgres runs with AFORA_POSTGRES_URL,
 * MySQL with AFORA_MYSQL_URL and DynamoDB Local with DYNAMODB_ENDPOINT; what does not run keeps its last
 * result, with a digest of the checks that gave it: once their code changes,
 * the result is stale and the server is needed. A guarantee that does not hold is never written: the script fails
 * and says what it found.
 *
 *   bun scripts/gen-guarantees.ts               run what can run, write both files
 *   bun scripts/gen-guarantees.ts --all         the same, and fail when a server is missing
 *   bun scripts/gen-guarantees.ts --check       write nothing; exit 1 when a file is stale
 *   bun scripts/gen-guarantees.ts --check --all the same, over every provider
 */
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { inMemoryProvider } from "../src/index";
import {
	type Guarantee,
	type GuaranteeReport,
	guarantees,
	runGuarantees,
} from "../src/testing/index";

const root = join(import.meta.dir, "..");
const page = join(root, "docs/guarantees.md");
const kept = join(root, "tests/guarantees/results.json");
const START =
	"<!-- guarantees:start (bun run docs:guarantees writes this block) -->";
const END = "<!-- guarantees:end -->";

const flags = new Set(process.argv.slice(2));
const [check, all] = [flags.has("--check"), flags.has("--all")];

type Make = Parameters<typeof runGuarantees>[0];
interface Store {
	readonly make: Make;
	close(): Promise<void>;
}
/** `holds` or `not-offered`, by guarantee and check. */
type Outcomes = Record<string, Record<string, string>>;
interface Result {
	/** Of the code of the checks that gave it. */
	readonly source: string;
	readonly outcomes: Outcomes;
}
type Results = Record<string, Result>;

/** The code of the checks, without comments, types and layout. */
function digestOfChecks(): string {
	const folder = join(root, "src/testing/guarantees");
	const compiler = new Bun.Transpiler({
		loader: "ts",
		minifyWhitespace: true,
	});
	const hash = new Bun.CryptoHasher("sha256");
	for (const file of readdirSync(folder).sort()) {
		if (!file.endsWith(".ts")) continue;
		const code = readFileSync(join(folder, file), "utf8");
		hash.update(`${file}\n${compiler.transformSync(code)}\n`);
	}
	return hash.digest("hex").slice(0, 16);
}
const source = digestOfChecks();

/**
 * Imported by path: the packages have their own `tsconfig.json`, which points
 * `@afora/core` to `src/`, and the root one does not compile them.
 */
const storesOf = (name: string) =>
	import(join(root, `packages/${name}/tests/guarantees.ts`));
const {
	AFORA_POSTGRES_URL: postgres,
	AFORA_MYSQL_URL: mysql,
	DYNAMODB_ENDPOINT: dynamo,
} = process.env;

const providers: {
	readonly id: string;
	readonly title: string;
	/** What says where the server is, when it needs one. */
	readonly needs?: { readonly name: string; readonly value?: string };
	open(): Promise<Store>;
}[] = [
	{
		id: "memory",
		title: "In memory",
		open: async () => ({
			make: () => inMemoryProvider(),
			close: async () => {},
		}),
	},
	{
		id: "sqlite",
		title: "SQLite",
		open: async () => (await storesOf("drizzle")).sqliteStore(),
	},
	{
		id: "postgres",
		title: "Postgres 17",
		needs: { name: "AFORA_POSTGRES_URL", value: postgres },
		open: async () => (await storesOf("drizzle")).postgresStore(postgres),
	},
	{
		id: "mysql",
		title: "MySQL 8.4",
		needs: { name: "AFORA_MYSQL_URL", value: mysql },
		open: async () => (await storesOf("drizzle")).mysqlStore(mysql),
	},
	{
		id: "dynamodb",
		title: "DynamoDB",
		needs: { name: "DYNAMODB_ENDPOINT", value: dynamo },
		open: async () => (await storesOf("dynamodb")).dynamoStore(),
	},
];

const problems: string[] = [];

const outcomesOf = (reports: readonly GuaranteeReport[]): Outcomes =>
	Object.fromEntries(
		reports.map(({ id, checks }) => [
			id,
			Object.fromEntries(checks.map((ended) => [ended.id, ended.state])),
		]),
	);

const results: Results = existsSync(kept)
	? JSON.parse(readFileSync(kept, "utf8"))
	: {};
const next: Results = {};
for (const { id, title, needs, open } of providers) {
	if (needs && !needs.value) {
		if (all) problems.push(`${title} did not run: set ${needs.name}.`);
		const last = results[id];
		if (last) next[id] = last;
		if (last && last.source !== source) {
			problems.push(
				`The checks changed after the result of ${title}: run \`bun run docs:guarantees\` with ${needs.name}.`,
			);
		}
		continue;
	}
	const started = performance.now();
	const store = await open();
	try {
		const reports = await runGuarantees(store.make);
		for (const { id: guarantee, checks } of reports) {
			for (const { id: name, state, reason } of checks) {
				if (state === "holds" || state === "not-offered") continue;
				problems.push(`${title}: ${guarantee}, ${name}: ${state}. ${reason}`);
			}
		}
		next[id] = { source, outcomes: outcomesOf(reports) };
	} finally {
		await store.close();
	}
	const seconds = ((performance.now() - started) / 1000).toFixed(1);
	console.log(`${title}: ran in ${seconds} s`);
}

/** The cell of a guarantee on a provider, from how its checks ended. */
function cellOf(provider: string, { id, checks, limits }: Guarantee): string {
	const states = checks.map((one) => next[provider]?.outcomes[id]?.[one.id]);
	if (states.includes(undefined)) {
		problems.push(
			`${provider} has no result for ${id}: run \`bun run docs:guarantees --all\` with every server.`,
		);
		return "";
	}
	if (states.every((state) => state === "holds")) return "holds";
	const text = states.includes("holds") ? "known limit" : "not offered";
	if (limits === undefined) {
		problems.push(`${id} is "${text}" on ${provider} and has no \`limits\`.`);
		return text;
	}
	return `[${text}](${limits})`;
}

/** The checks a provider could not run, as `DynamoDB`. */
const missingOn = (guarantee: string, name: string): string => {
	const missing = providers
		.filter(({ id }) => next[id]?.outcomes[guarantee]?.[name] === "not-offered")
		.map(({ title }) => title);
	return missing.length === 0 ? "all" : `all but ${missing.join(", ")}`;
};

const row = (cells: readonly string[]) => `| ${cells.join(" | ")} |`;
const table = (head: readonly string[], rows: readonly string[][]) =>
	[row(head), row(head.map(() => "---")), ...rows.map(row)].join("\n");

const block = [
	START,
	"",
	table(
		["Guarantee", ...providers.map(({ title }) => title)],
		guarantees.map((guarantee) => [
			`[${guarantee.states}](${guarantee.docs})`,
			...providers.map(({ id }) => cellOf(id, guarantee)),
		]),
	),
	"",
	"### What each check does",
	"",
	table(
		[
			"Guarantee",
			"Check",
			"What must be stored at the end",
			"The careless variant",
			"Runs on",
		],
		guarantees.flatMap(({ id, checks }) =>
			checks.map((one) => [
				`\`${id}\``,
				`\`${one.id}\``,
				one.holds,
				one.careless,
				missingOn(id, one.id),
			]),
		),
	),
	"",
	END,
].join("\n");

const text = readFileSync(page, "utf8");
const [from, to] = [text.indexOf(START), text.indexOf(END)];
if (from < 0 || to < from) {
	console.error(`docs/guarantees.md needs the lines ${START} and ${END}.`);
	process.exit(1);
}
const written = text.slice(0, from) + block + text.slice(to + END.length);
const data = `${JSON.stringify(next, null, "\t")}\n`;

if (check) {
	const stale = [
		[page, written, "docs/guarantees.md"],
		[kept, data, "tests/guarantees/results.json"],
	] as const;
	for (const [file, content, name] of stale) {
		if (existsSync(file) && readFileSync(file, "utf8") === content) continue;
		problems.push(`${name} is stale: run \`bun run docs:guarantees\`.`);
	}
}
if (problems.length > 0) {
	console.error([...new Set(problems)].join("\n"));
	process.exit(1);
}
if (!check) {
	writeFileSync(page, written);
	writeFileSync(kept, data);
}
console.log(
	check
		? "docs/guarantees.md is up to date."
		: "Wrote docs/guarantees.md and tests/guarantees/results.json.",
);
process.exit(0);
