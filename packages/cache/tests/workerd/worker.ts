/** A Worker with one cache for the isolate, as the docs say to make it. */
import { type CacheWithLogger, memoryCache } from "../../src/index";
import { redisCache } from "../../src/std";

const memory = memoryCache({ waitMs: 500 });
let redis: CacheWithLogger | undefined;

export default {
	async fetch(request: Request, env: { OUTSIDE: string }): Promise<Response> {
		const url = new URL(request.url);
		if (url.pathname === "/ping") return new Response("up");
		redis ??= redisCache({
			url: `${env.OUTSIDE}redis`,
			token: "t",
			waitMs: 500,
		});
		const [, which, action] = url.pathname.split("/");
		const cache = which === "redis" ? redis : memory;
		const key = url.searchParams.get("k") ?? "k";
		if (action === "set") {
			await cache.set(key, "set", { ttl: 60 });
			return new Response("set");
		}
		const value = await cache.remember(key, { ttl: 60 }, async () => {
			// What a request that leaves was waiting for.
			await (await fetch(`${env.OUTSIDE}slow`)).text();
			return "made";
		});
		return new Response(String(value));
	},
};
