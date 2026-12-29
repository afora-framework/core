import {
	applicationOf,
	blueprintOf,
	commandOf,
	ExceptionLayers,
	environmentOf,
	exceptionOf,
	outputOf,
	serviceOf,
	useCaseOf,
} from "@afora/core";
import { hono } from "@afora/hono";

export const CatalogAnswerRejected = exceptionOf<{ reason: string }>({
	layer: ExceptionLayers.Service,
	name: "CatalogAnswerRejected",
	message: "The catalog gave an answer that cannot be used.",
});

// What a product of the catalog may be: nothing else gets in
const Answer = blueprintOf((ctx) => ({
	id: ctx.text({ max: 40 }),
	name: ctx.text({ max: 120 }),
	image: ctx.url.with({ protocols: ["https:"], hosts: "public" }),
	tags: ctx.listOf(ctx.text({ max: 40 }), { maxItems: 10 }),
}));

type Send = (url: URL, init: RequestInit) => Promise<Response>;
const CatalogFetch = serviceOf<Send>("catalogFetch");
const Env = environmentOf(
	blueprintOf((ctx) => ({ CATALOG_API_KEY: ctx.text })),
);

const BASE = "https://catalog.example.com/v1/"; // never from the input
const MAX_BYTES = 64 * 1024;

const rejected = (reason: string) =>
	new CatalogAnswerRejected({ source: "GetProduct", details: { reason } });

// The JSON of a 2xx answer of at most 64 KiB
const jsonOf = async (response: Response): Promise<unknown> => {
	if (!response.ok) {
		await response.body?.cancel();
		throw rejected(`status ${response.status}`);
	}
	// Counted as it arrives: `response.json()` would hold any size in memory
	const reader = response.body?.getReader();
	const decoder = new TextDecoder();
	let text = "";
	let bytes = 0;
	while (reader) {
		const { done, value } = await reader.read();
		if (done) break;
		bytes += value.byteLength;
		if (bytes > MAX_BYTES) {
			await reader.cancel();
			throw rejected("answer too large");
		}
		text += decoder.decode(value, { stream: true });
	}
	return JSON.parse(text + decoder.decode());
};

export class GetProduct extends useCaseOf({
	name: "GetProduct",
	blueprint: blueprintOf((ctx) => ({
		id: ctx.text({ max: 40, pattern: "^[a-z0-9-]+$" }),
	})),
	response: Answer,
	errors: [CatalogAnswerRejected],
	dependencies: { fetch: CatalogFetch, env: Env },
	route: { method: "get", path: "/products/{id}" },
	access: { public: true },
}) {
	override async execute({
		fetch = this.dependencies.fetch,
		env = this.dependencies.env,
	} = {}) {
		let answer: unknown;
		try {
			const url = new URL(
				`products/${encodeURIComponent(this.input.id)}`,
				BASE,
			);
			answer = await jsonOf(
				await fetch(url, {
					redirect: "manual", // a 3xx is then an answer that is not 2xx
					signal: AbortSignal.timeout(5000),
					headers: {
						accept: "application/json",
						authorization: `Bearer ${env.CATALOG_API_KEY}`,
					},
				}),
			);
		} catch (error) {
			if (error instanceof CatalogAnswerRejected) throw error;
			// No cause: the request holds the key, and the body is not ours
			throw rejected("no JSON answer could be read");
		}
		const parsed = Answer.safeParse(answer);
		if (parsed.issues) {
			throw rejected(
				parsed.issues
					.slice(0, 10)
					.map(({ path, code }) => {
						// The other side names keys: none may break a line of your log
						const at = path.join(".").replace(/[^\w.-]/g, "?");
						return `${at}: ${code}`.slice(0, 80);
					})
					.join("; "),
			);
		}
		return parsed.value;
	}
}

const Catalog = commandOf({ name: "Catalog", useCases: { get: GetProduct } });

export const appWith = (send: Send = fetch) => {
	const app = applicationOf({
		name: "shop",
		environments: { Env },
		useCases: { GetProduct },
		commands: { Catalog },
		services: { catalogFetch: () => send },
		outputs: {
			Api: outputOf({
				name: "Api",
				commands: [Catalog],
				statuses: { CatalogAnswerRejected: 502 },
				pipe: [hono()],
			}),
		},
	});
	return { app, api: app.outputs.Api.build() };
};
