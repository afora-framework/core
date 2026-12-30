import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { join } from "node:path";
import { MailRejected } from "@afora/mail";
import { SECRET, worldOf } from "../harness.ts";
import { serve } from "../src/serve.ts";

const ROOT = join(import.meta.dir, "..");

let lines: string[] = [];
let spy: ReturnType<typeof spyOn>;
beforeEach(() => {
	lines = [];
	spy = spyOn(console, "log").mockImplementation((line: unknown) => {
		lines.push(String(line));
	});
});
afterEach(() => spy.mockRestore());

const events = () => lines.map((line) => JSON.parse(line).event as string);

/** No line may hold one of `values`, nor anything shaped like an address. */
function expectClean(...values: string[]) {
	const text = lines.join("\n");
	for (const value of [SECRET, "whsec_", "S3cret-pass", ...values]) {
		expect(text).not.toContain(value);
	}
	expect(text).not.toMatch(/[\w.+-]+@[\w-]+\.\w+/);
}

describe("the log of the reference application", () => {
	test("a dead job leaves a line, and no line holds an e-mail, a token or a secret (#693)", async () => {
		const world = await worldOf({
			replace: {
				services: {
					mail: () => ({
						send: async () => {
							throw new MailRejected({
								source: "smtp",
								details: {
									service: "mail",
									code: 550,
									reply: "550 <ana@example.com> no such user",
									recipient: "ana@example.com",
								},
							});
						},
					}),
				},
			},
		});
		const { reader } = await world.member();
		const writer = await world.writer("eve");
		const { body } = await world.fetch("POST", "/editions", {
			token: writer.token,
			body: { title: "First", body: "Hello." },
		});
		await world.fetch("POST", `/editions/${body.edition.id}/schedule`, {
			token: writer.token,
			body: { sendAt: new Date(world.now()).toISOString() },
		});
		for (let attempt = 0; attempt < 12; attempt++) {
			await world.drain();
			world.advance(3_600_000);
		}
		expect(events()).toContain("delivery-failed");
		expect(events()).toContain("delivery-dead");
		// The refusals a client can provoke are told with no value either.
		await world.fetch("POST", "/register", {
			body: {
				name: "Ana",
				email: reader.email,
				password: "Other-S3cret-pass!",
			},
		});
		await world.fetch("POST", "/login", {
			body: { email: reader.email, password: "Wrong-S3cret-pass!" },
		});
		expectClean(reader.token, writer.token);
	}, 120_000);

	test("a paid plan the catalog lacks leaves a line (#693)", async () => {
		const world = await worldOf();
		const paid = await world.subscriber();
		world.says(paid.subscription.id, { plan: "plan_nobody_added" });
		await world.deliver(paid.event);
		await world.drain();
		expect(events()).toContain("membership-plan-unknown");
		expectClean();
	}, 60_000);

	test("a subscription the gateway does not know leaves a line (#693)", async () => {
		const world = await worldOf();
		const paid = await world.subscriber();
		world.hide(paid.subscription.id);
		await world.deliver(paid.event);
		await world.drain();
		expect(events()).toContain("membership-event-subscription-unknown");
		expectClean(paid.subscription.id);
	}, 60_000);

	test("an event dropped as handled leaves a line (#693)", async () => {
		const world = await worldOf();
		const paid = await world.subscriber();
		world.says(paid.subscription.id, { reference: "no-such-membership" });
		await world.deliver(paid.event);
		await world.drain();
		expect(events()).toContain("membership-event-dropped");
		expectClean(paid.subscription.id);
	}, 60_000);

	test("a refused webhook and a skipped item leave a line (#693)", async () => {
		const world = await worldOf();
		const skipped = await world.webhook(
			await world.gateway.webhookOf([{ id: "evt_1" } as never]),
		);
		expect(skipped.status).toBe(200);
		expect(events()).toContain("webhook-items-skipped");
		const server = serve(world.app, 0);
		try {
			const response = await fetch(
				new URL("/api/billing/webhook", server.url),
				{
					method: "POST",
					headers: { "content-type": "application/json" },
					body: "{}",
				},
			);
			expect(response.status).toBeGreaterThanOrEqual(400);
		} finally {
			server.stop();
		}
		expect(events()).toContain("webhook-refused");
		expectClean();
	}, 60_000);

	test.each([
		[
			"a crash",
			`const { tellCrashes } = await import("./src/crash.ts");
			tellCrashes(logger);
			setTimeout(() => { throw new TypeError("secret@example.com"); }, 1);`,
			"crash",
		],
		[
			"a stop that gives up with work running",
			`const { onStopSignal } = await import("./src/shutdown.ts");
			const onStop = onStopSignal(200, () => logger.error("stop-timeout"));
			onStop({ close: () => new Promise(() => {}), force: () => {} }, () => new Promise(() => {}));
			setInterval(() => {}, 1000);
			process.kill(process.pid, "SIGTERM");`,
			"stop-timeout",
		],
	])(
		"%s leaves a line and exits 1 (#693)",
		async (_, script, event) => {
			const child = Bun.spawn(
				[
					process.execPath,
					"-e",
					`const logger = { error: (event, fields) => process.stdout.write(JSON.stringify({ event, ...fields }) + "\\n") };
				${script}`,
				],
				{ cwd: ROOT, stdout: "pipe", stderr: "pipe" },
			);
			const out = await new Response(child.stdout).text();
			expect(await child.exited).toBe(1);
			expect(JSON.parse(out.trim()).event).toBe(event);
			expect(out).not.toContain("secret@example.com");
		},
		30_000,
	);
});
