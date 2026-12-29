import { describe, expect, test } from "bun:test";
import type { Json } from "./harness.ts";

/** What the process printed, read until `pattern` is in it. */
async function printed(stream: ReadableStream<Uint8Array>, pattern: RegExp) {
	let text = "";
	for await (const chunk of stream) {
		text += new TextDecoder().decode(chunk);
		const found = pattern.exec(text);
		if (found !== null) return found;
	}
	throw new Error(`The process ended and never printed ${pattern}: ${text}`);
}

describe("the server", () => {
	test("the server starts, upgrades a socket with a token and stops (#344)", async () => {
		const server = Bun.spawn([process.execPath, "src/server.ts"], {
			cwd: import.meta.dir,
			env: {
				...process.env,
				JWT_SECRET: "a-test-secret-of-at-least-32-characters",
				PAYMENTS_WEBHOOK_SECRET: `whsec_${btoa("a-webhook-secret-of-the-test-only")}`,
				MEMBERSHIPS_DB: ":memory:",
				PORT: "0",
			},
			stdout: "pipe",
			stderr: "inherit",
		});
		try {
			const [, url] = await printed(server.stdout, /on (http:\/\/[^\s/]+)/);
			const post = async (path: string, body: object): Promise<Json> => {
				const answer = await fetch(`${url}/api${path}`, {
					method: "POST",
					headers: { "content-type": "application/json" },
					body: JSON.stringify(body),
				});
				return answer.json();
			};
			const ana = { email: "ana@example.com", password: "ana-S3cret-pass!" };
			const { user } = await post("/register", { name: "ana", ...ana });
			const { token } = await post("/login", ana);

			// A body is refused by its size, before it is read or verified.
			const large = await fetch(`${url}/api/billing/webhook`, {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: "a".repeat(2 * 1024 * 1024),
			});
			expect(large.status).toBe(413);

			expect((await fetch(`${url}/ws`)).status).toBe(401);
			const forged = await fetch(`${url}/ws`, {
				headers: { authorization: `Bearer ${token}x` },
			});
			expect(forged.status).toBe(401);

			const socket = new WebSocket(`${url?.replace("http", "ws")}/ws`, {
				headers: { authorization: `Bearer ${token}` },
			});
			const closed = new Promise((resolve) => {
				socket.onclose = resolve;
			});
			await new Promise((resolve, reject) => {
				socket.onopen = resolve;
				socket.onerror = reject;
			});
			const ask = (message: object) =>
				new Promise<Json>((resolve) => {
					socket.onmessage = ({ data }) => resolve(JSON.parse(String(data)));
					socket.send(JSON.stringify({ id: 1, ...message }));
				});
			const topic = `memberships/${user.id}`;
			expect((await ask({ subscribe: topic })).subscribed).toBe(topic);
			const other = await ask({ subscribe: "memberships/another" });
			expect(other.problem.status).toBe(403);
			// The socket knows who asks: this reader has no membership.
			const mine = await ask({ op: "Reading.mine" });
			expect(mine.problem.status).toBe(404);

			server.kill("SIGTERM");
			await closed;
			expect(await server.exited).toBe(0);
		} finally {
			server.kill("SIGKILL");
			await server.exited;
		}
	}, 30_000);
});
