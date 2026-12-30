/**
 * `bun run load`: the application of this example under load, its budgets, and
 * exit 1 when one is broken.
 *
 *   --long [--minutes n]   30 minutes of steady traffic, or n, and the memory budget
 *   --database <d>         sqlite (default) or postgres (MEMBERSHIPS_PG_URL)
 *   --variant <v>          a careless application, for a negative control
 *   --expect <budget>      exit 0 only when that budget, and no other, fails
 *   --json <file>          the report
 */
import { cpus, totalmem } from "node:os";
import { parseArgs } from "node:util";
import { type BudgetName, brokeOnly, judge, type Measures } from "./budgets.ts";
import { secretsOfRun, start, within } from "./child.ts";
import { runCost } from "./compare.ts";
import { growth, percentile, summary } from "./measure.ts";
import {
	clientOf,
	pay,
	type Reader,
	record,
	slow,
	steady,
	until,
} from "./mix.ts";
import { type DatabaseKind, probeOf, scratch } from "./scratch.ts";
import { VARIANTS, type Variant } from "./variants.ts";
import { verify } from "./verify.ts";

export interface Options {
	readonly database: DatabaseKind;
	readonly variant?: Variant;
	/** How long the steady phase lasts, in ms. */
	readonly steady: number;
	/** Every how long an edition is sent and the memory read, in ms. */
	readonly every?: number;
	readonly readers?: number;
	/** How many more subscribe while the gateway is slow, and how slow. */
	readonly slow?: { readonly readers: number; readonly delay: number };
	/** How long each mail takes while the application is stopped, in ms. */
	readonly stopMail?: number;
	/** Judges the growth of the heap. */
	readonly long?: boolean;
	/** `false`: the routes are not compared with the ones written by hand. */
	readonly cost?: boolean;
}

const email = (ids: ReadonlyMap<string, number>) => (id: string) =>
	`reader-${ids.get(id)}@example.com`;

/** Samples the connections of the application until told to end. */
function connectionsOf(url: string, seen: ReturnType<typeof record>) {
	const probe = probeOf(url);
	let ended = false;
	const sampling = (async () => {
		while (!ended) {
			const [row] = await probe`
				select count(*)::int as open,
					count(*) filter (where state like 'idle in transaction%')::int as idle,
					count(*) filter (where state like 'idle in transaction%'
						and now() - state_change > interval '500 ms')::int as held
				from pg_stat_activity
				where application_name = 'memberships' and datname = current_database()`;
			const { connections } = seen;
			connections.peak = Math.max(connections.peak, row.open);
			connections.idle = Math.max(connections.idle, row.idle);
			connections.held = Math.max(connections.held, row.held);
			await Bun.sleep(100);
		}
	})();
	return {
		async left() {
			ended = true;
			await sampling;
			let open = 1;
			await until(async () => {
				const [row] = await probe`
					select count(*)::int as open from pg_stat_activity
					where application_name = 'memberships' and datname = current_database()`;
				open = row.open;
				return open === 0;
			}, 2000);
			return open;
		},
		async close() {
			ended = true;
			await sampling.catch(() => {});
			await probe.end();
		},
	};
}

export async function load(options: Options) {
	const {
		database,
		variant,
		readers: M = 50,
		slow: slowed = { readers: 20, delay: 2000 },
		every = 10_000,
		stopMail = 1000,
		long = false,
	} = options;
	const postgres = database === "postgres";
	const at = new Date().toISOString();
	const db = await scratch(database);
	const secrets = secretsOfRun();
	const seen = record();
	const child = await start(db.url, secrets, { variant });
	const connections = postgres ? connectionsOf(db.url, seen) : undefined;
	try {
		const client = await clientOf(child, secrets, seen);
		const made = await within(
			60_000,
			"the setup",
			child.ask("setup", { readers: M + slowed.readers }),
		);
		const writer = await client.token(made.writer, ["writer"]);
		const readers: Reader[] = await Promise.all(
			made.readers.map(async (id) => ({
				id,
				token: await client.token(id, []),
				activated: 0,
			})),
		);
		const members = readers.slice(0, M);
		const others = readers.slice(M);
		const added = await client.call("plan", "POST", "/plans", 200, {
			token: writer,
			body: { name: "Monthly", price: 1900, gatewayPlanId: "plan_monthly" },
		});
		const planId = added.plan.id as string;

		await within(
			90_000,
			"the pay phase",
			pay(child, client, seen, members, planId),
		);
		await within(
			options.steady + 60_000,
			"the steady phase",
			steady(child, client, seen, members, writer, {
				ms: options.steady,
				every,
			}),
		);
		// Ten seconds for what the phase queued to be done.
		let owed = 0;
		await until(async () => {
			seen.mails.push(...(await child.ask("mails")));
			const distinct = new Set(seen.mails.map(([to, of]) => `${of} ${to}`));
			owed = seen.editions.length * M - distinct.size;
			return owed <= 0;
		}, 10_000);
		await within(
			60_000,
			"the slow phase",
			slow(child, client, seen, others, writer, planId, slowed.delay),
		);

		// Stopped with an edition on its way out.
		await child.ask("delay", { mail: stopMail });
		const sendAt = Date.now();
		const written = await client.call("edition", "POST", "/editions", 200, {
			token: writer,
			body: { title: `stop ${sendAt}`, body: "Hello, members." },
			fresh: true,
		});
		const stopped = written.edition.id as string;
		await client.call(
			"schedule",
			"POST",
			`/editions/${stopped}/schedule`,
			200,
			{
				token: writer,
				body: { sendAt: new Date(sendAt).toISOString() },
			},
		);
		const sending = await until(async () => {
			seen.mails.push(...(await child.ask("mails")));
			// A mail of this edition, not one still owed of another.
			return seen.mails.some(([, subject]) => subject === `stop ${sendAt}`);
		}, 15_000);
		const activations = members.filter((reader) => reader.activated !== 1);
		for (const reader of readers) reader.socket?.close();
		const stop = await child.terminate();
		seen.mails.push(...stop.mails);
		if (stop.code !== 0) seen.broken.add(`stop: ended with ${stop.code}`);
		if (!sending) seen.broken.add("stop: no edition was being sent");
		const open = (await connections?.left()) ?? 0;
		if (open > 0) seen.broken.add(`stop: ${open} connections left open`);

		const numbers = new Map(made.readers.map((id, n) => [id, n]));
		const stored = await verify(db.url, {
			members: members.map((reader) => reader.id),
			pending: others.map((reader) => reader.id),
			planId,
			events: seen.events.map((event) => event.id),
			drafts: seen.drafts,
			editions: seen.editions,
			stopped,
			mails: seen.mails,
			email: email(numbers),
		});
		if (activations.some((reader) => reader.activated > 1)) {
			seen.broken.add("once: a member was told twice");
		}

		const delays = seen.mails
			.filter(([, subject]) => subject.startsWith("load "))
			.map(([, subject, sentAt]) => sentAt - Number(subject.slice(5)));
		const seconds = options.steady / 1000;
		const operations = Object.fromEntries(
			Object.entries(seen.latencies).map(([name, values]) => [
				name,
				summary(values, STEADY.includes(name) ? seconds : undefined),
			]),
		);
		const measures: Measures = {
			answers: seen.unexpected.length,
			invariants: [...seen.broken, ...stored.broken],
			frames: activations.filter((reader) => reader.activated === 0).length,
			jobs: stored.dead + Math.max(0, owed),
			...(postgres && { held: seen.connections.held }),
			waiting: seen.waiting.length ? Math.max(...seen.waiting) : undefined,
			latency: latencyOf(operations),
			delay: percentile(delays, 95),
			// A stop with nothing left to do measured nothing.
			stop: stored.left > 0 ? stop.ms : undefined,
			memory: long ? growth(seen.heap) : undefined,
		};
		return {
			at,
			machine: {
				cpu: cpus()[0]?.model,
				cores: cpus().length,
				memoryGB: Math.round(totalmem() / 1024 ** 3),
				platform: `${process.platform} ${process.arch}`,
				bun: Bun.version,
			},
			database,
			...(variant && { variant }),
			steadySeconds: seconds,
			operations,
			payToFrame: summary(seen.payToFrame),
			delay: summary(delays),
			slowestWhileSlow: measures.waiting,
			heap: seen.heap,
			rss: seen.rss,
			...(postgres && { connections: seen.connections }),
			stopMs: Math.round(stop.ms),
			unexpected: seen.unexpected.slice(0, 20),
			measures,
		};
	} finally {
		await child.kill();
		await connections?.close();
		await db.drop();
	}
}

/** The highest p99 of the steady operations; `undefined` when none was timed. */
export function latencyOf(
	operations: Readonly<Record<string, { readonly p99?: number }>>,
) {
	const p99s = STEADY.flatMap((name) => operations[name]?.p99 ?? []);
	return p99s.length > 0 ? Math.max(...p99s) : undefined;
}

/** The operations of the steady phase. */
const STEADY = ["mine", "plans", "draft", "again", "socket"];

/** The budgets a run of these options has to hold. */
export function budgetsOf(options: Options): BudgetName[] {
	const budgets: BudgetName[] = [
		"answers",
		"invariants",
		"frames",
		"jobs",
		"waiting",
		"latency",
		"delay",
		"stop",
	];
	if (options.database === "postgres") budgets.push("held");
	if (options.long) budgets.push("memory");
	if (options.cost) budgets.push("cost");
	return budgets;
}

export async function main(args: string[]) {
	const { values } = parseArgs({
		args,
		options: {
			long: { type: "boolean" },
			minutes: { type: "string" },
			database: { type: "string", default: "sqlite" },
			variant: { type: "string" },
			expect: { type: "string" },
			json: { type: "string" },
		},
	});
	const database = values.database as DatabaseKind;
	if (database !== "sqlite" && database !== "postgres") {
		throw new Error("--database is sqlite or postgres.");
	}
	const variant = values.variant as Variant | undefined;
	if (variant && !VARIANTS.includes(variant)) {
		throw new Error(`--variant is one of ${VARIANTS.join(", ")}.`);
	}
	const minutes = Number(values.minutes ?? (values.long ? 30 : 0));
	if (values.long && !(minutes > 0)) {
		throw new Error("--minutes is a number above 0.");
	}
	const options: Options = {
		database,
		...(variant && { variant }),
		steady: values.long ? minutes * 60_000 : 20_000,
		long: values.long,
		// Once per job, on SQLite, and not of an application made careless.
		cost:
			database === "sqlite" && !values.long && (!variant || variant === "slow"),
	};
	const report = await load(options);
	const cost = options.cost ? await runCost({ variant }) : undefined;
	const measures: Measures = {
		...report.measures,
		...(cost && {
			cost: Object.fromEntries(
				Object.entries(cost).map(([route, one]) => [route, one.ratio]),
			),
		}),
	};
	const verdicts = judge(measures, budgetsOf(options));
	const whole = { ...report, ...(cost && { cost }), budgets: verdicts };
	if (values.json) {
		await Bun.write(values.json, `${JSON.stringify(whole, null, "\t")}\n`);
	}
	console.log(
		JSON.stringify(
			{ ...whole, heap: undefined, rss: undefined, budgets: undefined },
			null,
			"\t",
		),
	);
	for (const { budget, ok, told } of verdicts) {
		console.log(`${ok ? "held  " : "BROKEN"} ${budget}: ${told}`);
	}
	const failed = verdicts.filter((one) => !one.ok).map((one) => one.budget);
	if (values.expect) {
		const right = brokeOnly(verdicts, measures, values.expect as BudgetName);
		console.log(
			right
				? `The control broke ${values.expect}, as it has to.`
				: `The control had to break ${values.expect} and nothing else; broken: ${failed.join(", ") || "nothing"}.`,
		);
		return right ? 0 : 1;
	}
	return failed.length > 0 ? 1 : 0;
}

if (import.meta.main) process.exit(await main(process.argv.slice(2)));
