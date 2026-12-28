/** A Worker that asks the model, once and streamed. */
import { openRouterModel } from "../../src/openrouter/model";

export default {
	async fetch(request: Request, env: { OUTSIDE: string }): Promise<Response> {
		if (new URL(request.url).pathname === "/ping") return new Response("up");
		const model = openRouterModel({
			models: { fast: { id: "vendor/model-small" } },
			apiKey: "sk-or-test",
			url: env.OUTSIDE,
		});
		const ask = {
			model: "fast",
			messages: [{ role: "user", content: "Capital of France?" }],
		} as const;
		try {
			const { text } = await model.generate(ask);
			let parts = "";
			for await (const part of model.stream(ask)) {
				if (part.type === "text") parts += part.text;
			}
			return new Response(`${text}|${parts}`);
		} catch (error) {
			const { name, details } = error as Error & { details?: object };
			return new Response(`${name} ${JSON.stringify(details)}`, {
				status: 500,
			});
		}
	},
};
