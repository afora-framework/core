import { jwtOf } from "@afora/core/adapters";
import {
	manualClock,
	sequentialIds,
	testApplicationOf,
} from "@afora/core/testing";
import { type MemoryGateway, memoryGateway } from "@afora/payments/testing";
import { App } from "./src/domain";
import { addWriter } from "./src/seed.ts";

export const SECRET = "a-test-secret-of-at-least-32-characters";
const WEBHOOK_SECRET = `whsec_${btoa("a-webhook-secret-of-the-test-only")}`;
process.env.JWT_SECRET = SECRET;
process.env.PAYMENTS_WEBHOOK_SECRET = WEBHOOK_SECRET;
const jwt = jwtOf({ secret: SECRET });

// biome-ignore lint/suspicious/noExplicitAny: a JSON body, read by the tests
export type Json = any;

export interface Answer {
	readonly status: number;
	readonly body: Json;
	readonly text: string;
}

type Replace = Parameters<typeof App.with>[0];

/**
 * An application of its own for one test: an empty store, a gateway and a
 * clock of its own, and `fetch` for the API. The clock starts now, as the
 * memory gateway dates its periods by the clock of the process.
 */
export async function worldOf({ replace }: { replace?: Replace } = {}) {
	const gateway: MemoryGateway = memoryGateway({
		webhookSecret: WEBHOOK_SECRET,
	});
	const clock = manualClock(Date.now());
	const app = await testApplicationOf(
		App.with({
			...replace,
			services: { payments: () => gateway, ...replace?.services },
		}),
		{ runtime: { clock, idGenerator: sequentialIds() } },
	);
	const api = app.outputs.Api.build();

	/** Calls `path` under `/api`, with the token when there is one. */
	async function fetch(
		method: string,
		path: string,
		{ body, token }: { body?: unknown; token?: string } = {},
	): Promise<Answer> {
		const response = await api.request(`/api${path}`, {
			method,
			headers: {
				...(token !== undefined && { authorization: `Bearer ${token}` }),
				...(body !== undefined && { "content-type": "application/json" }),
			},
			...(body !== undefined && { body: JSON.stringify(body) }),
		});
		const text = await response.text();
		const json = response.headers.get("content-type")?.includes("json");
		return {
			status: response.status,
			body: json ? JSON.parse(text) : undefined,
			text,
		};
	}

	/** Signs a reader up and in. */
	async function reader(name: string) {
		const account = {
			name,
			email: `${name}@example.com`,
			password: `${name}-S3cret-pass!`,
		};
		const registered = await fetch("POST", "/register", { body: account });
		const signed = await fetch("POST", "/login", {
			body: { email: account.email, password: account.password },
		});
		return {
			...account,
			id: registered.body.user.id as string,
			token: signed.body.token as string,
		};
	}

	/** A token of a writer the seed added. */
	async function writer(name = "writer") {
		const user = await addWriter(app, {
			name,
			email: `${name}@example.com`,
			password: `${name}-S3cret-pass!`,
		});
		return {
			id: user.id,
			token: await jwt.sign({ subject: user.id, scopes: ["writer"] }),
		};
	}

	return {
		app,
		fetch,
		reader,
		writer,
		gateway,
		drain: () => app.deliveries.drain(),
		advance: (ms: number) => clock.advance(ms),
	};
}
