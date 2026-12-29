import { describe, expect, test } from "bun:test";
import { worldOf } from "./harness.ts";
import { databaseOf } from "./src/database.ts";

type World = Awaited<ReturnType<typeof worldOf>>;

/** A plan the writer added. */
async function planOf(world: World) {
	const { token } = await world.writer();
	const added = await world.fetch("POST", "/plans", {
		token,
		body: { name: "Monthly", price: 1900, gatewayPlanId: "plan_monthly" },
	});
	expect(added.status).toBe(200);
	return { id: added.body.plan.id as string, writer: token };
}

describe("accounts and plans", () => {
	test("register cannot choose a role (#344)", async () => {
		const world = await worldOf();
		const account = {
			name: "Eve",
			email: "eve@example.com",
			password: "S3cret-pass!",
		};
		const chosen = await world.fetch("POST", "/register", {
			body: { ...account, roles: ["writer"] },
		});
		expect(chosen.status).toBe(400);
		const eve = await world.reader("eve");
		const added = await world.fetch("POST", "/plans", {
			token: eve.token,
			body: { name: "Free", price: 0, gatewayPlanId: "plan_free" },
		});
		expect(added.status).toBe(403);
	});

	test("no response holds a password, a hash or a subscription id (#344)", async () => {
		const world = await worldOf();
		const plan = await planOf(world);
		const ana = await world.reader("ana");
		const registered = await world.fetch("POST", "/register", {
			body: {
				name: "Bia",
				email: "bia@example.com",
				password: "Bia-S3cret-pass!",
			},
		});
		const signed = await world.fetch("POST", "/login", {
			body: { email: ana.email, password: ana.password },
		});
		await world.fetch("POST", "/memberships/subscribe", {
			token: ana.token,
			body: { planId: plan.id },
		});
		// a member who paid has a subscription to hide
		await world.app.repositories.Memberships.patch(ana.id, {
			status: "active",
			subscriptionId: "sub_secret_1",
		});
		const mine = await world.fetch("GET", "/memberships/mine", {
			token: ana.token,
		});
		expect(mine.status).toBe(200);
		expect(mine.body.membership.status).toBe("active");

		const stored = await world.app.repositories.Users.findById(ana.id);
		for (const { text } of [registered, signed, mine]) {
			expect(text).not.toContain("S3cret-pass");
			expect(text).not.toContain("$argon2");
			expect(text).not.toContain("sub_secret_1");
		}
		expect(stored?.email).toBe(ana.email);
		expect(registered.body.user.password).toBe("********");
		expect(signed.body.user.password).toBe("********");
		expect(mine.body.membership.subscriptionId).toBe("********");
	});

	test("a title refuses control characters (#344)", async () => {
		for (const url of [undefined, ":memory:"]) {
			const world = await worldOf({ store: databaseOf(url) });
			const { token } = await world.writer();
			for (const title of [
				"a\u0000b",
				"a\r\nBcc: x@y.example",
				"a\tb",
				"\u007f",
			]) {
				const drafted = await world.fetch("POST", "/editions", {
					token,
					body: { title, body: "Two\nlines are a body." },
				});
				expect([title, drafted.status]).toEqual([title, 400]);
			}
		}
	});

	test("a gateway plan is added once (#344)", async () => {
		for (const url of [undefined, ":memory:"]) {
			const world = await worldOf({ store: databaseOf(url) });
			const { writer } = await planOf(world);
			const again = await world.fetch("POST", "/plans", {
				token: writer,
				body: { name: "Other", price: 1, gatewayPlanId: "plan_monthly" },
			});
			expect(again.status).toBe(409);
		}
	});

	test("an empty or short webhook secret refuses the start (#344)", () => {
		for (const secret of ["", "x", `whsec_${btoa("short")}`]) {
			// A process of its own: the variables are read once, at its start.
			const started = Bun.spawnSync(
				[
					process.execPath,
					"-e",
					'import { App } from "./src/domain"; await App.start();',
				],
				{
					cwd: import.meta.dir,
					env: { ...process.env, PAYMENTS_WEBHOOK_SECRET: secret },
				},
			);
			const output = started.stderr.toString();
			expect([secret, started.exitCode === 0]).toEqual([secret, false]);
			expect(output).toContain("PAYMENTS_WEBHOOK_SECRET");
			if (secret.length > 1) expect(output).not.toContain(secret);
		}
	}, 30_000);

	test("an empty or short token secret refuses the start (#344)", () => {
		for (const secret of ["", "short-secret"]) {
			const started = Bun.spawnSync(
				[
					process.execPath,
					"-e",
					'import { App } from "./src/domain"; await App.start();',
				],
				{ cwd: import.meta.dir, env: { ...process.env, JWT_SECRET: secret } },
			);
			const output = started.stderr.toString();
			expect([secret, started.exitCode === 0]).toEqual([secret, false]);
			expect(output).toContain("JWT_SECRET");
			if (secret !== "") expect(output).not.toContain(secret);
		}
	}, 30_000);

	test("only a writer adds a plan (#344)", async () => {
		const world = await worldOf();
		const body = { name: "Monthly", price: 1900, gatewayPlanId: "plan_m" };
		expect((await world.fetch("POST", "/plans", { body })).status).toBe(401);
		const ana = await world.reader("ana");
		const refused = await world.fetch("POST", "/plans", {
			token: ana.token,
			body,
		});
		expect(refused.status).toBe(403);
		await planOf(world);
		const listed = await world.fetch("GET", "/plans");
		expect(listed.status).toBe(200);
		expect(listed.body.total).toBe(1);
	});

	test("subscribe opens a checkout for the caller and refuses an active member (#344)", async () => {
		const world = await worldOf();
		const plan = await planOf(world);
		const ana = await world.reader("ana");
		const subscribe = (planId: string) =>
			world.fetch("POST", "/memberships/subscribe", {
				token: ana.token,
				body: { planId },
			});

		expect((await subscribe("no-such-plan")).status).toBe(404);
		const none = await world.fetch("GET", "/memberships/mine", {
			token: ana.token,
		});
		expect(none.status).toBe(404);
		expect(none.body.title).toBe("MembershipNotFound");

		const opened = await subscribe(plan.id);
		expect(opened.status).toBe(200);
		const checkout = opened.body.redirectUrl.split("/").pop() as string;
		const paid = world.gateway.completeCheckout(checkout);
		expect(paid.reference).toBe(ana.id);
		expect(paid.plan).toBe("plan_monthly");

		// still pending here: the gateway is heard through its webhook
		expect((await subscribe(plan.id)).status).toBe(200);
		for (const status of ["active", "grace"] as const) {
			await world.app.repositories.Memberships.patch(ana.id, { status });
			const calls = world.gateway.calls.length;
			const refused = await subscribe(plan.id);
			expect(refused.status).toBe(409);
			expect(refused.body.title).toBe("AlreadySubscribed");
			expect(world.gateway.calls.length).toBe(calls);
		}
		await world.app.repositories.Memberships.patch(ana.id, { status: "ended" });
		expect((await subscribe(plan.id)).status).toBe(200);
	});

	test("Lifecycle and Mailing have no route (#344)", async () => {
		const world = await worldOf();
		const { token } = await world.writer();
		for (const path of [
			"/lifecycle/activate",
			"/lifecycle/reconcile",
			"/lifecycle/close-lapsed",
			"/mailing/dispatch",
			"/mailing/deliver",
			"/sending/deliver",
		]) {
			const answer = await world.fetch("POST", path, { token, body: {} });
			expect([path, answer.status]).toEqual([path, 404]);
		}
		const response =
			await world.app.outputs.Api.build().request("/openapi.json");
		const { paths } = (await response.json()) as { paths: object };
		expect(Object.keys(paths).sort()).toEqual([
			"/api/billing/webhook",
			"/api/editions",
			"/api/editions/{id}/schedule",
			"/api/login",
			"/api/memberships/mine",
			"/api/memberships/subscribe",
			"/api/plans",
			"/api/register",
		]);
	});

	test("a draft belongs to the writer who wrote it (#344)", async () => {
		const world = await worldOf();
		const writer = await world.writer();
		const draft = await world.fetch("POST", "/editions", {
			token: writer.token,
			body: { title: "First", body: "Hello" },
		});
		expect(draft.status).toBe(200);
		expect(draft.body.edition).toMatchObject({
			writerId: writer.id,
			status: "draft",
		});
	});

	test("a title longer than a mail subject allows is refused when written (#344)", async () => {
		const world = await worldOf();
		const writer = await world.writer();
		const draft = (title: string) =>
			world.fetch("POST", "/editions", {
				token: writer.token,
				body: { title, body: "Hello" },
			});
		expect((await draft("a".repeat(200))).status).toBe(200);
		const refused = await draft("a".repeat(201));
		expect(refused.status).toBe(400);
		expect(refused.text).toContain("title");
	});
});
