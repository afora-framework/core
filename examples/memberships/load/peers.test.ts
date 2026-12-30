import { describe, expect, test } from "bun:test";
import { secretsOfRun, start } from "./child.ts";
import { clientOf, type Reader, record } from "./mix.ts";

const secrets = secretsOfRun();
const reader = (): Reader => ({ id: "r1", token: "t", activated: 0 });

/** Follows a socket of `server`, with `limit` ms to do it. */
async function followed(server: ReturnType<typeof Bun.serve>, limit = 200) {
	const seen = record();
	const url = server.url.href;
	try {
		const client = await clientOf({ url }, secrets, seen, limit);
		await client.follow(reader());
		return { error: "", seen };
	} catch (error) {
		return { error: (error as Error).message, seen };
	} finally {
		await server.stop(true);
	}
}

const socketServer = (reply?: string) =>
	Bun.serve({
		port: 0,
		fetch: (request, server) =>
			server.upgrade(request) ? undefined : new Response("no"),
		websocket: {
			message(ws) {
				if (reply) ws.send(reply);
			},
		},
	});

describe("a peer that never answers", () => {
	test("a socket with no reply fails by name (#694)", async () => {
		const { error } = await followed(socketServer());
		expect(error).toBe("Hung: the socket of reader r1 took over 200 ms.");
	});

	test("a handshake that never ends fails by name (#694)", async () => {
		const fetch = () => new Promise<Response>(() => {});
		const { error } = await followed(Bun.serve({ port: 0, fetch }));
		expect(error).toBe("Hung: the socket of reader r1 took over 200 ms.");
	});

	test("a refused topic fails by name and is told (#694)", async () => {
		const reply = JSON.stringify({ id: 1, problem: { status: 403 } });
		const { error, seen } = await followed(socketServer(reply), 5000);
		expect(error).toBe(
			"the socket of reader r1 was refused its topic with 403.",
		);
		expect([...seen.broken]).toEqual(["access: a topic was refused"]);
	});

	test("a question with no answer fails by name (#694)", async () => {
		const options = { limit: 200 };
		const child = await start(
			":memory:",
			secrets,
			options,
			"silent.fixture.ts",
		);
		try {
			await expect(child.ask("mails")).rejects.toThrow(
				'Hung: the answer to "mails" took over 200 ms.',
			);
		} finally {
			await child.kill();
		}
	}, 30_000);
});
