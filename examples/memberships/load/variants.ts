/**
 * Careless and slow applications, for the negative controls: each one has to
 * fail the budget it names. Nothing in `src/` knows of them.
 */
import {
	applicationOf,
	blueprintOf,
	commandOf,
	useApplication,
	useCaseOf,
} from "@afora/core";
import { App } from "../src/domain";
import { Plans } from "../src/domain/repositories";
import type { Served } from "../src/serve.ts";

export const VARIANTS = ["held", "leak", "slow", "twice"] as const;
export type Variant = (typeof VARIANTS)[number];

type Payments = import("@afora/payments/testing").MemoryGateway;
type Mail = {
	send(message: { to: unknown; subject: string }): Promise<{ id: string }>;
};

/** What a variant changes: the application, the gateway, the mail or what is served. */
export interface Change {
	/** The application to start in place of that of the example. */
	readonly application?: typeof App;
	readonly payments?: (gateway: Payments) => Payments;
	readonly mail?: <M extends Mail>(mail: M) => M;
	readonly served?: (app: Served) => Served;
}

/** Serves the application through `around`, which sees each request. */
const wrapped =
	(
		around: (
			request: Request,
			next: () => Response | Promise<Response>,
		) => Promise<Response>,
	) =>
	(app: Served): Served => ({
		outputs: {
			Live: app.outputs.Live,
			ProbeApi: app.outputs.ProbeApi,
			Api: {
				build: () => {
					const api = app.outputs.Api.build();
					return {
						fetch: (request: Request) =>
							around(request, () => api.fetch(request)),
					};
				},
			},
		},
	});

/** A millisecond of work, on the processor. */
const busy = () => {
	const until = performance.now() + 1;
	while (performance.now() < until);
};

export const CHANGES: Readonly<Record<Variant, () => Change>> = {
	/**
	 * Asks the gateway inside a transaction of the application that already
	 * has its connection, as it read a page of plans. No service reaches the
	 * application's provider, so the careless command is one more command of
	 * an application that extends it.
	 */
	held: () => {
		const asks: Array<() => Promise<void>> = [];
		class Hold extends useCaseOf({
			name: "Hold",
			blueprint: blueprintOf(() => ({})),
			response: blueprintOf(() => ({})),
			dependencies: { plans: Plans },
		}) {
			override async execute() {
				await this.dependencies.plans.findPage();
				await asks.shift()?.();
				return {};
			}
		}
		const Holding = commandOf({
			name: "Holding",
			useCases: { hold: Hold },
			transaction: true,
		});
		const Held = applicationOf({
			name: "held",
			extends: [App],
			useCases: { Hold },
			commands: { Holding },
		});
		return {
			application: Held as unknown as typeof App,
			payments: (gateway) => ({
				...gateway,
				subscriptionCheckout: (request) =>
					new Promise((resolve, reject) => {
						asks.push(() =>
							gateway.subscriptionCheckout(request).then(resolve, reject),
						);
						(useApplication() as unknown as typeof Held).commands.Holding.run(
							"hold",
							{},
						).catch(reject);
					}),
			}),
		};
	},
	/** Keeps every request, as a cache with no end would. */
	leak: () => {
		const kept: unknown[] = [];
		return {
			served: wrapped(async (request, next) => {
				const copy = request.clone();
				kept.push([copy.url, [...copy.headers], await copy.text()]);
				return next();
			}),
		};
	},
	/** A millisecond more on `GET /api/plans`. */
	slow: () => ({
		served: wrapped(async (request, next) => {
			if (new URL(request.url).pathname === "/api/plans") busy();
			return next();
		}),
	}),
	/** Sends each mail twice, as one that sends again to be sure would. */
	twice: () => ({
		mail: (mail) => ({
			...mail,
			send: async (message: { to: unknown; subject: string }) => {
				await mail.send(message);
				return mail.send(message);
			},
		}),
	}),
};
