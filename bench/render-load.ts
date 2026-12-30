/**
 * The block "Under load" of docs/performance.md, from bench/results/load.json,
 * which `bun run load:record` in examples/memberships writes on an idle
 * machine. With no file, the block says that no run was recorded.
 */
export interface LoadRecord {
	readonly recordedAt: string;
	readonly afora: { readonly version: string; readonly commit: string };
	readonly versions: Readonly<Record<string, string>>;
	readonly runs: readonly LoadRun[];
	/** By route, on SQLite. */
	readonly cost: Readonly<
		Record<
			string,
			{
				readonly ratio: number;
				readonly ratios: readonly number[];
				readonly differenceUs: number;
				readonly p50Ms: { readonly afora: number; readonly hand: number };
			}
		>
	>;
}

export interface LoadRun {
	readonly database: string;
	readonly machine: {
		readonly cpu?: string;
		readonly cores: number;
		readonly memoryGB: number;
		readonly platform: string;
		readonly bun: string;
	};
	readonly steadySeconds: number;
	readonly operations: Readonly<
		Record<
			string,
			{
				readonly count: number;
				readonly perSecond?: number;
				readonly p50?: number;
				readonly p95?: number;
				readonly p99?: number;
			}
		>
	>;
	readonly delay: { readonly p95?: number };
	readonly payToFrame: { readonly p95?: number };
	readonly stopMs: number;
	readonly connections?: { readonly peak: number; readonly held: number };
	readonly measures: {
		readonly memory?: { readonly by: number; readonly ratio: number };
	};
}

const START = "<!-- load:start -->";
const END = "<!-- load:end -->";
const MB = 1024 * 1024;

const ms = (value: number | undefined) =>
	value === undefined ? "" : `${value.toFixed(value < 10 ? 2 : 0)} ms`;

function runLines(run: LoadRun): string[] {
	const { machine, measures } = run;
	const memory = measures.memory;
	return [
		`**${run.database === "postgres" ? "Postgres" : "SQLite"}**, ${Math.round(run.steadySeconds / 60)} minutes of steady traffic on ${machine.cpu}, ${machine.cores} cores, ${machine.memoryGB} GB, ${machine.platform}, Bun ${machine.bun}.`,
		"",
		"| Operation | Requests | Per second | p50 | p95 | p99 |",
		"| --- | ---: | ---: | ---: | ---: | ---: |",
		...Object.entries(run.operations)
			.filter(([, one]) => one.perSecond !== undefined)
			.map(
				([name, one]) =>
					`| ${name} | ${one.count} | ${Math.round(one.perSecond as number)} | ${ms(one.p50)} | ${ms(one.p95)} | ${ms(one.p99)} |`,
			),
		"",
		...(memory
			? [
					`- Heap: ${(memory.by / MB).toFixed(2)} MB (${(memory.ratio * 100).toFixed(1)} %) between the first and the last third of the run.`,
				]
			: []),
		`- Mail after its time: p95 ${ms(run.delay.p95)}. Payment to the frame on the socket: p95 ${ms(run.payToFrame.p95)}.`,
		`- Stop with work in flight: ${ms(run.stopMs)}.`,
		...(run.connections
			? [
					`- Connections: ${run.connections.peak} at most; ${run.connections.held} idle in a transaction while the gateway was slow.`,
				]
			: []),
		"",
	];
}

export function renderLoad(record: LoadRecord | undefined): string {
	if (!record) {
		return "No run has been recorded on an idle machine yet, so there are no numbers here.";
	}
	return [
		`afora ${record.afora.version} (${record.afora.commit}), recorded on ${record.recordedAt.slice(0, 10)} with ${Object.entries(
			record.versions,
		)
			.map(([name, version]) => `${name} ${version}`)
			.join(
				", ",
			)}; generated from \`bench/results/load.json\`. The numbers are of that machine.`,
		"",
		...record.runs.flatMap(runLines),
		"**Against the same routes by hand** (SQLite): CPU per request of the application over that of the hand-written route.",
		"",
		"| Route | afora / by hand | Range of the pairs | More CPU per request | p50 | p50 by hand |",
		"| --- | ---: | ---: | ---: | ---: | ---: |",
		...Object.entries(record.cost).map(
			([route, one]) =>
				`| ${route} | ${one.ratio.toFixed(2)}x | ${Math.min(...one.ratios).toFixed(2)} to ${Math.max(...one.ratios).toFixed(2)} | ${Math.round(one.differenceUs)} µs | ${ms(one.p50Ms.afora)} | ${ms(one.p50Ms.hand)} |`,
		),
	].join("\n");
}

/** `page` with its block of the load run replaced. */
export function withLoad(page: string, record: LoadRecord | undefined) {
	const start = page.indexOf(START);
	const end = page.indexOf(END);
	if (start === -1 || end === -1) {
		throw new Error(`docs/performance.md has no ${START} ... ${END} block.`);
	}
	return `${page.slice(0, start + START.length)}\n\n${renderLoad(record)}\n\n${page.slice(end)}`;
}
