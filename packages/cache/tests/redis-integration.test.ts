/**
 * The contract on a real Redis, over a client of the application (Bun's) and
 * over HTTP through a local fake of the Upstash REST shape that forwards to
 * that Redis. Skipped without AFORA_REDIS_URL (`redis://localhost:6379`),
 * which the CI sets.
 */
import { afterAll, describe, expect, it, test } from "bun:test";
import { redisCache, redisCacheService } from "@afora/cache/std";
import { cacheContract } from "@afora/cache/testing";
import { RedisClient } from "bun";
import { upstashFake } from "./upstash-fake";

const url = process.env.AFORA_REDIS_URL;

if (url === undefined) {
	describe.skip("redisCache on a real Redis", () => {
		test("needs AFORA_REDIS_URL", () => {});
	});
} else {
	const redis = new RedisClient(url);
	const command = ([name, ...args]: string[]) =>
		redis.send(name as string, args);
	const fake = upstashFake("test-token", command);
	afterAll(async () => {
		redis.close();
		await fake.stop();
	});
	// A prefix of this run, since the Redis may be shared.
	const prefix = `test-${crypto.randomUUID()}`;

	cacheContract(
		{ describe, it, expect },
		{
			name: "redisCache with a client",
			create: () => redisCache({ client: { command }, prefix }),
		},
	);
	cacheContract(
		{ describe, it, expect },
		{
			name: "redisCache over HTTP",
			create: () => redisCache({ url: fake.url, token: "test-token", prefix }),
		},
	);
	cacheContract(
		{ describe, it, expect },
		{
			name: "redisCacheService",
			use: "redisCache",
			create: redisCacheService({ prefix }),
			scope: {
				environment: () =>
					({
						UPSTASH_REDIS_REST_URL: fake.url,
						UPSTASH_REDIS_REST_TOKEN: "test-token",
					}) as never,
			},
		},
	);

	test("Redis itself holds the expiry of the key (#336)", async () => {
		const cache = redisCache({ client: { command }, prefix });
		await cache.set("expiring", 1, { ttl: 30 });
		const left = Number(await command(["TTL", `${prefix}:expiring`]));
		expect(left).toBeGreaterThan(0);
		expect(left).toBeLessThanOrEqual(30);
		await cache.delete("expiring");
	});
}
