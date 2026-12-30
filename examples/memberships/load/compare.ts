/**
 * The processor time a request takes, in the application and in the same route
 * written by hand (`hand.ts`): two processes over one SQLite file, asked one
 * request at a time, in turns.
 */
import { jwtOf } from "@afora/core/adapters";
import { type Child, secretsOfRun, start } from "./child.ts";
import { median, percentile } from "./measure.ts";
import { scratch } from "./scratch.ts";
import type { Variant } from "./variants.ts";

export const ROUTES = {
	plans: { method: "GET", path: "/api/plans" },
	mine: { method: "GET", path: "/api/memberships/mine" },
	editions: { method: "POST", path: "/api/editions" },
} as const;
export type Route = keyof typeof ROUTES;

export async function runCost({
	requests = 2000,
	pairs = 5,
	warmup = 2000,
	variant,
	routes = Object.keys(ROUTES) as Route[],
}: {
	requests?: number;
	pairs?: number;
	warmup?: number;
	variant?: Variant;
	routes?: Route[];
} = {}) {
	const database = await scratch("sqlite");
	const secrets = secretsOfRun();
	const children: Child[] = [];
	try {
		const afora = await start(database.url, secrets, { variant, cost: true });
		children.push(afora);
		const made = await afora.ask("setup", { readers: 1 });
		const jwt = jwtOf({ secret: secrets.JWT_SECRET });
		const tokens = {
			plans: undefined,
			mine: await jwt.sign(
				{ subject: made.readers[0] as string, scopes: [] },
				{ expiresIn: 86_400 },
			),
			editions: await jwt.sign(
				{ subject: made.writer, scopes: ["writer"] },
				{ expiresIn: 86_400 },
			),
		};
		const added = await fetch(new URL("/api/plans", afora.url), {
			method: "POST",
			headers: {
				authorization: `Bearer ${tokens.editions}`,
				"content-type": "application/json",
			},
			body: JSON.stringify({
				name: "Monthly",
				price: 1900,
				gatewayPlanId: "plan_monthly",
			}),
		});
		const { plan } = (await added.json()) as { plan: { id: string } };
		await afora.ask("members", { ids: made.readers, planId: plan.id });
		const hand = await start(database.url, secrets, {}, "hand-serve.ts");
		children.push(hand);

		/** Asks `count` times, one at a time, and gives the CPU of each and the p50. */
		async function sample(child: Child, route: Route, count: number) {
			const { method, path } = ROUTES[route];
			const token = tokens[route];
			const url = new URL(path, child.url);
			const init = {
				method,
				headers: {
					...(token && { authorization: `Bearer ${token}` }),
					...(method === "POST" && { "content-type": "application/json" }),
				},
				...(method === "POST" && {
					body: JSON.stringify({ title: "Cost", body: "Not sent." }),
				}),
			};
			const took: number[] = [];
			const before = await child.ask("cpu");
			for (let n = 0; n < count; n++) {
				const from = performance.now();
				const answer = await fetch(url, init);
				await answer.arrayBuffer();
				took.push(performance.now() - from);
				if (answer.status !== 200) {
					throw new Error(`${route} answered ${answer.status}.`);
				}
			}
			const spent = (await child.ask("cpu")) - before;
			return { each: spent / count, p50: percentile(took, 50) as number };
		}

		const measured: Partial<Record<Route, Cost>> = {};
		for (const route of routes) {
			await sample(afora, route, warmup);
			await sample(hand, route, warmup);
			const ratios: number[] = [];
			const differences: number[] = [];
			const p50 = { afora: [] as number[], hand: [] as number[] };
			for (let pair = 0; pair < pairs; pair++) {
				// Who goes first alternates, so that drift favours neither.
				const order = pair % 2 ? [hand, afora] : [afora, hand];
				const one = await sample(order[0] as Child, route, requests);
				const two = await sample(order[1] as Child, route, requests);
				const [own, by] = pair % 2 ? [two, one] : [one, two];
				ratios.push(own.each / by.each);
				differences.push(own.each - by.each);
				p50.afora.push(own.p50);
				p50.hand.push(by.p50);
			}
			measured[route] = {
				ratio: median(ratios) as number,
				ratios,
				differenceUs: median(differences) as number,
				p50Ms: {
					afora: median(p50.afora) as number,
					hand: median(p50.hand) as number,
				},
			};
		}
		return measured as Record<Route, Cost>;
	} finally {
		for (const child of children) await child.kill();
		await database.drop();
	}
}

export interface Cost {
	/** The median over the pairs of the CPU of afora over that by hand. */
	readonly ratio: number;
	readonly ratios: readonly number[];
	/** The median difference of CPU per request, in microseconds. */
	readonly differenceUs: number;
	/** Reported, not budgeted. */
	readonly p50Ms: { readonly afora: number; readonly hand: number };
}

if (import.meta.main) {
	console.log(JSON.stringify(await runCost(), null, "\t"));
}
