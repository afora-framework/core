/**
 * `bun run load:record`: the long run on both databases and the cost, written
 * to bench/results/load.json for docs/performance.md. Only on an idle machine:
 * numbers taken under load are not published. Then `bun run bench -- --render`
 * at the root of the repository.
 */
import { cpus, loadavg } from "node:os";
import { type BudgetName, judge } from "./budgets.ts";
import { runCost } from "./compare.ts";
import { budgetsOf, load, type Options } from "./run.ts";
import { probeOf } from "./scratch.ts";

const root = `${import.meta.dir}/../../..`;

const idle = () => {
	const [now] = loadavg();
	if ((now as number) > cpus().length / 4) {
		throw new Error(
			`The load average is ${now?.toFixed(1)}: record on an idle machine.`,
		);
	}
};

const url = process.env.MEMBERSHIPS_PG_URL;
if (!url) throw new Error("load:record needs MEMBERSHIPS_PG_URL.");
idle();

const probe = probeOf(url);
const [{ server_version: postgres }] = await probe`show server_version`;
await probe.end();

const runs = [];
for (const database of ["sqlite", "postgres"] as const) {
	const options: Options = { database, steady: 30 * 60_000, long: true };
	const report = await load(options);
	const broken = judge(report.measures, budgetsOf(options)).filter(
		(one) => !one.ok,
	);
	if (broken.length > 0) {
		const names = broken.map((one): BudgetName => one.budget).join(", ");
		throw new Error(`Not recorded, ${database} broke: ${names}.`);
	}
	runs.push(report);
}
const cost = await runCost();

const { version } = await Bun.file(`${root}/package.json`).json();
const commit = await Bun.$`git rev-parse --short HEAD`.cwd(root).text();
await Bun.write(
	`${root}/bench/results/load.json`,
	`${JSON.stringify(
		{
			recordedAt: new Date().toISOString(),
			afora: { version, commit: commit.trim() },
			versions: { Postgres: String(postgres).split(" ")[0] },
			runs,
			cost,
		},
		null,
		"\t",
	)}\n`,
);
