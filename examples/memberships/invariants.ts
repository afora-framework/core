/**
 * What the newsletter promises, checked through the API, the socket session
 * and the mail that was sent, with no port open. Each check takes a world of
 * its own, so a careless application can be checked the same way.
 */
import type { PaymentEvent, PaymentWebhookRequest } from "@afora/payments";
import type { Answer, Json, worldOf } from "./harness.ts";

export type World = Awaited<ReturnType<typeof worldOf>>;

export const INVARIANTS = {
	sensitive: "No password, hash, secret or subscription id is sent out",
	signature: "A webhook is believed only with a valid signature",
	once: "An event is recorded once and activates once",
	ended: "An ended membership gets no edition",
	rolledBack: "A call that rolled back publishes and queues nothing",
	problems: "Errors are problem+json with the right status, never 5xx",
	access: "Each caller reaches only what is theirs",
	plan: "A membership has the plan the gateway says was paid",
	kept: "A paid event is applied once, after any outage or dead job",
	found: "A cancellation that no event told is found after the period",
	paying: "An answer that says active never ends a membership",
	unpaid: "A subscription that is no longer paid ends after the grace",
} as const;
export type Invariant = keyof typeof INVARIANTS;
export const INVARIANT_IDS = Object.keys(INVARIANTS) as Invariant[];

export interface Check {
	readonly invariant: Invariant;
	readonly name: string;
	readonly ok: boolean;
	/** What came back, when the check failed. */
	readonly detail?: string;
}

/** Records one check: `name` holds when `ok`. */
type Claim = (name: string, ok: boolean, detail?: unknown) => void;

const HOUR = 3_600_000;
const DAY = 86_400_000;

/** Runs what is queued and claims that no job failed. */
async function settle(world: World, claim: Claim) {
	const report = await world.drain();
	claim("no job fails", report.failed + report.dead === 0, report);
}

/** A writer with a draft, and how to schedule it. */
async function drafted(world: World, name = "eve") {
	const { token } = await world.writer(name);
	const written = await world.fetch("POST", "/editions", {
		token,
		body: { title: "First", body: "Hello, members." },
	});
	const id = written.body.edition.id as string;
	const schedule = (sendAt: number, as = token) =>
		world.fetch("POST", `/editions/${id}/schedule`, {
			token: as,
			body: { sendAt: new Date(sendAt).toISOString() },
		});
	return { id, token, written, schedule };
}

/** Sends `request` to the webhook and claims it is refused. */
async function refused(
	world: World,
	claim: Claim,
	name: string,
	event: PaymentEvent,
	request: PaymentWebhookRequest,
) {
	const answer = await world.webhook(request);
	claim(
		`${name} is 401`,
		answer.status === 401 && answer.text.includes("InvalidWebhookSignature"),
		answer.text,
	);
	const report = await world.drain();
	claim(`${name} queues nothing`, report.done === 0, report);
	const records = await recordsOf(world, event.id);
	claim(`${name} records nothing`, records === 0, records);
}

/** How many records, of both kinds, an event id has. */
async function recordsOf(world: World, eventId: string): Promise<number> {
	const { PaymentLog, Notices } = world.stored;
	const found = [
		await PaymentLog.findByEventId(eventId),
		await Notices.findByEventId(eventId),
	];
	return found.filter((record) => record !== undefined).length;
}

const statusOf = async (world: World, id: string) =>
	(await world.stored.Memberships.findById(id))?.status;

const activations = (frames: Json[]) =>
	frames.filter((frame) => frame.event?.name === "activated").length;

const SCENARIOS: Record<
	Invariant,
	(world: World, claim: Claim) => Promise<void>
> = {
	async sensitive(world, claim) {
		const account = {
			name: "Bia",
			email: "bia@example.com",
			password: "Bia-S3cret-pass!",
		};
		const registered = await world.fetch("POST", "/register", {
			body: account,
		});
		const signed = await world.fetch("POST", "/login", {
			body: { email: account.email, password: account.password },
		});
		const ana = await world.subscriber("ana");
		const socket = world.connect({ subject: ana.reader.id, scopes: [] });
		await socket.send({ subscribe: `memberships/${ana.reader.id}` });
		const webhook = await world.webhook(
			await world.gateway.webhookOf([ana.event]),
		);
		await settle(world, claim);
		const token = ana.reader.token;
		const mine = await world.fetch("GET", "/memberships/mine", { token });
		const again = await world.fetch("POST", "/memberships/subscribe", {
			token,
			body: { planId: ana.planId },
		});
		await socket.send({ op: "Reading.mine" });
		const edition = await drafted(world);
		const scheduled = await edition.schedule(world.now() + HOUR);
		claim("the reader is shown their membership", mine.status === 200, mine);
		claim("the session is told", activations(socket.frames) > 0);
		const sent = [
			registered,
			signed,
			webhook,
			mine,
			again,
			edition.written,
			scheduled,
		]
			.map((answer) => answer.text)
			.concat(JSON.stringify(socket.frames))
			.join("\n");
		for (const [name, secret] of [
			["a password", "S3cret-pass"],
			["a password hash", "$argon2"],
			["a subscription id", ana.subscription.id],
			["the token secret", process.env.JWT_SECRET as string],
			["the webhook secret", process.env.PAYMENTS_WEBHOOK_SECRET as string],
		] as const) {
			claim(`${name} is not sent out`, !sent.includes(secret));
		}
	},

	async signature(world, claim) {
		const { event } = await world.subscriber();
		const { gateway } = world;
		await refused(
			world,
			claim,
			"a bad signature",
			event,
			await gateway.webhookOf([event], {
				secret: `whsec_${btoa("another-secret-nobody-was-given!")}`,
			}),
		);
		await refused(
			world,
			claim,
			"a stale timestamp",
			event,
			await gateway.webhookOf([event], {
				timestamp: Math.floor(Date.now() / 1000) - 301,
			}),
		);
		const signed = await gateway.webhookOf([event]);
		const text = new TextDecoder().decode(signed.body);
		await refused(world, claim, "a changed body", event, {
			header: signed.header,
			body: new TextEncoder().encode(text.replace(event.id, `${event.id}x`)),
		});
		const answer = await world.webhook(await gateway.webhookOf([event]));
		claim("a signed one is taken", answer.status === 200, answer.text);
		await settle(world, claim);
		claim("and recorded", (await recordsOf(world, event.id)) === 1);
	},

	async once(world, claim) {
		const { reader, subscription, event } = await world.subscriber();
		const pushed = await world.follow(reader.id);
		const send = async (one: PaymentEvent) =>
			world.webhook(await world.gateway.webhookOf([one]));
		// Two ids for one period, the first of them twice, and its record made
		// twice more, as a job may, all before the event is applied.
		const renamed = world.gateway.raise(
			"subscription.started",
			subscription.id,
		);
		await send(event);
		await send(event);
		await send(renamed);
		const record = () =>
			world.app.commands.Billing.run("record", {
				eventId: event.id,
				membershipId: reader.id,
				subscriptionId: subscription.id,
				status: "active",
				plan: subscription.plan,
				currentPeriodEnd: subscription.currentPeriodEnd?.toISOString(),
				revision: 0,
			});
		await record();
		await record();
		await settle(world, claim);
		// And once more, after it was recorded.
		await send(event);
		await settle(world, claim);
		for (const { id } of [event, renamed]) {
			const records = await recordsOf(world, id);
			claim("an event id has one record", records === 1, records);
		}
		claim(
			"the membership is activated once",
			activations(pushed) === 1,
			pushed,
		);
		claim("and is active", (await statusOf(world, reader.id)) === "active");
	},

	async ended(world, claim) {
		const ana = await world.member("ana");
		const bia = await world.member("bia");
		const cid = await world.member("cid");
		const dan = await world.member("dan");
		// `bia` cancels, and the grace of `cid` will run out.
		await world.deliver(
			world.gateway.raise("subscription.cancelled", bia.subscription.id),
		);
		await world.deliver(
			world.gateway.raise("subscription.payment_failed", cid.subscription.id),
		);
		await settle(world, claim);
		const edition = await drafted(world);
		await edition.schedule(world.now() + 8 * DAY);
		world.advance(8 * DAY - HOUR);
		await settle(world, claim);
		for (const { reader } of [bia, cid]) {
			const status = await statusOf(world, reader.id);
			claim(`${reader.name} is ended`, status === "ended", status);
		}
		// `dan` ends after the edition was queued for them, before it is sent.
		await world.app.commands.Mailing.run("dispatch", { editionId: edition.id });
		await world.stored.Memberships.patch(dan.reader.id, {
			status: "ended",
		});
		world.advance(HOUR);
		await settle(world, claim);
		const to = world.mails.outbox.flatMap((sent) => sent.envelope.to);
		claim(
			"only the member gets the edition",
			to.join() === ana.reader.email,
			to,
		);
	},

	async rolledBack(world, claim) {
		const { reader, subscription } = await world.member();
		const pushed = await world.follow(reader.id);
		const before = await world.stored.Memberships.findById(reader.id);
		const unpaid = {
			membershipId: reader.id,
			subscriptionId: subscription.id,
			status: "past_due" as const,
			revision: before?.revision ?? 0,
		};
		/** `true` when `run` rejects. */
		const fails = async (run: () => Promise<unknown>) => {
			world.failNextCommit();
			return run().then(
				() => false,
				() => true,
			);
		};
		const record = () => world.app.commands.Billing.run("record", unpaid);
		claim("the call rolls back", await fails(record));
		const nothing = await world.drain();
		claim("it leaves no delivery", nothing.done === 0, nothing);
		claim("nobody is told", pushed.length === 0, pushed);
		const status = await statusOf(world, reader.id);
		claim("the membership is as it was", status === "active", status);
		await record();
		await settle(world, claim);
		claim(
			"the committed call is told",
			pushed.some((frame) => frame.event.name === "graceStarted"),
			pushed,
		);
		const edition = await drafted(world);
		await edition.schedule(world.now() + HOUR);
		const dispatch = () =>
			world.app.commands.Mailing.run("dispatch", { editionId: edition.id });
		claim("the dispatch rolls back", await fails(dispatch));
		const report = await world.drain();
		claim("it queues nothing", report.done === 0, report);
		claim("it sends nothing", world.mails.outbox.length === 0);
	},

	async problems(world, claim) {
		const ana = await world.reader("ana");
		const writer = await world.writer();
		const account = {
			name: "Bia",
			email: "bia@example.com",
			password: "Bia-S3cret-pass!",
		};
		/** Claims that `answer` is a problem of `status`. */
		const problem = (
			name: string,
			answer: Pick<Answer, "status" | "type" | "text">,
			status: number,
		) =>
			claim(
				`${name} is a ${status} problem`,
				answer.status === status &&
					answer.type.startsWith("application/problem+json"),
				`${answer.status} ${answer.type} ${answer.text}`,
			);
		const post = (path: string, body: unknown, token?: string) =>
			world.fetch("POST", path, { body, ...(token && { token }) });

		problem(
			"bad JSON",
			await world.fetch("POST", "/register", { raw: "{" }),
			400,
		);
		problem(
			"an unknown key",
			await post("/register", { ...account, admin: true }),
			400,
		);
		await post("/register", account);
		problem("a taken email", await post("/register", account), 409);
		problem(
			"a wrong password",
			await post("/login", { email: account.email, password: "no" }),
			401,
		);
		problem(
			"an unknown plan",
			await post("/memberships/subscribe", { planId: "none" }, ana.token),
			404,
		);
		problem(
			"no membership",
			await world.fetch("GET", "/memberships/mine", { token: ana.token }),
			404,
		);
		problem("no token", await world.fetch("GET", "/memberships/mine", {}), 401);
		problem(
			"a reader writing",
			await post("/editions", { title: "a", body: "b" }, ana.token),
			403,
		);
		const sendAt = new Date(world.now() + HOUR).toISOString();
		problem(
			"an unknown edition",
			await post("/editions/none/schedule", { sendAt }, writer.token),
			404,
		);
		const edition = await drafted(world, "fay");
		await edition.schedule(world.now() + HOUR);
		problem(
			"a second schedule",
			await edition.schedule(world.now() + HOUR),
			409,
		);
		const many = Array.from({ length: 101 }, (_, index) => ({
			id: `evt_${index}`,
		}));
		problem(
			"too many events",
			await world.webhook(await world.gateway.webhookOf(many as never)),
			422,
		);
		for (const [name, events] of [
			["garbage", [null, 1, {}, { id: 1 }]],
			[
				"an unknown subscription",
				[{ id: "evt_unknown", subscriptionId: "sub_unknown" }],
			],
		] as const) {
			const answer = await world.webhook(
				await world.gateway.webhookOf(events as never),
			);
			claim(`${name} is taken`, answer.status === 200, answer.text);
		}
		await settle(world, claim);
	},

	async access(world, claim) {
		const ana = await world.member("ana");
		const cid = await world.member("cid");
		const bia = await world.reader("bia");
		for (const { reader } of [ana, cid]) {
			const mine = await world.fetch("GET", "/memberships/mine", {
				token: reader.token,
			});
			claim(
				`${reader.name} reads their own membership`,
				mine.body?.membership?.id === reader.id,
				mine.text,
			);
		}
		const none = await world.fetch("GET", "/memberships/mine", {
			token: bia.token,
		});
		claim("who has none reads none", none.status === 404, none.text);

		const topic = `memberships/${ana.reader.id}`;
		const own = world.connect({ subject: ana.reader.id, scopes: [] });
		const other = world.connect({ subject: bia.id, scopes: [] });
		const nobody = world.connect(null);
		const followed = await own.send({ subscribe: topic });
		claim("a reader follows their own topic", followed.subscribed === topic);
		for (const [name, socket] of [
			["another reader", other],
			["no one", nobody],
		] as const) {
			const answer = await socket.send({ subscribe: topic });
			claim(`${name} cannot follow it`, answer.problem?.status === 403, answer);
		}
		other.frames.length = 0;
		nobody.frames.length = 0;
		await world.deliver(
			world.gateway.raise("subscription.payment_failed", ana.subscription.id),
		);
		await settle(world, claim);
		claim("the owner is told", own.frames.length > 1, own.frames);
		claim(
			"nobody else is told",
			other.frames.length + nobody.frames.length === 0,
			[...other.frames, ...nobody.frames],
		);
		const anonymous = await nobody.send({ op: "Reading.mine" });
		claim("the socket asks who", anonymous.problem?.status === 401, anonymous);
		for (const op of ["Billing.record", "Lifecycle.closeLapsed"]) {
			const answer = await own.send({ op, input: {} });
			claim(`${op} is not on the socket`, answer.problem?.status === 404);
		}

		const served = await world.app.outputs.Api.build().request("/openapi.json");
		const paths = Object.keys(((await served.json()) as Json).paths).sort();
		claim(
			"no job has a route",
			paths.join() ===
				[
					"/api/billing/webhook",
					"/api/editions",
					"/api/editions/{id}/schedule",
					"/api/login",
					"/api/memberships/mine",
					"/api/memberships/subscribe",
					"/api/plans",
					"/api/register",
				].join(),
			paths,
		);

		const edition = await drafted(world);
		const sendAt = new Date(world.now() + HOUR).toISOString();
		for (const [path, body] of [
			["/plans", { name: "Free", price: 0, gatewayPlanId: "plan_free" }],
			["/editions", { title: "a", body: "b" }],
			[`/editions/${edition.id}/schedule`, { sendAt }],
		] as const) {
			const answer = await world.fetch("POST", path, {
				token: bia.token,
				body,
			});
			claim(`only a writer posts ${path}`, answer.status === 403, answer.text);
		}
		const fay = await world.writer("fay");
		const theirs = await edition.schedule(world.now() + HOUR, fay.token);
		claim("a writer schedules only their own", theirs.status === 404);
	},

	async plan(world, claim) {
		const { token } = await world.writer("owner");
		const add = async (gatewayPlanId: string, price: number) => {
			const added = await world.fetch("POST", "/plans", {
				token,
				body: { name: gatewayPlanId, price, gatewayPlanId },
			});
			return added.body.plan.id as string;
		};
		const cheap = await add("plan_cheap", 100);
		const dear = await add("plan_dear", 99_900);
		const eve = await world.reader("eve");
		const open = async (planId: string) => {
			const opened = await world.fetch("POST", "/memberships/subscribe", {
				token: eve.token,
				body: { planId },
			});
			return opened.body.redirectUrl.split("/").at(-1) as string;
		};
		// Two checkouts, and the first is the one paid.
		const first = await open(cheap);
		await open(dear);
		const paid = world.gateway.completeCheckout(first);
		await world.deliver(world.gateway.raise("subscription.started", paid.id));
		await settle(world, claim);
		const membership = await world.stored.Memberships.findById(eve.id);
		claim("it is active", membership?.status === "active", membership?.status);
		claim("on the plan paid", membership?.planId === cheap, membership?.planId);
	},

	async kept(world, claim) {
		// The gateway is down for days, past every attempt of a job.
		const ana = await world.subscriber("ana");
		const told = await world.follow(ana.reader.id);
		world.outage(true);
		await world.deliver(ana.event);
		for (let hour = 0; hour < 72; hour += 1) {
			await world.drain();
			world.advance(HOUR);
		}
		world.outage(false);
		// And every job of an event is lost after it was recorded, from an
		// answer the gateway gave before it saw the payment.
		const bia = await world.subscriber("bia");
		const also = await world.follow(bia.reader.id);
		await world.deliver(bia.event);
		await world.app.commands.Billing.run("record", {
			eventId: bia.event.id,
			membershipId: bia.reader.id,
			subscriptionId: bia.subscription.id,
			status: "past_due",
			plan: bia.subscription.plan,
			currentPeriodEnd: bia.subscription.currentPeriodEnd?.toISOString(),
			revision: 0,
		});
		for (const row of await world.stored.Deliveries.findMany({
			where: { queue: "default", status: "pending" },
		})) {
			await world.stored.Deliveries.delete(row.id);
		}
		for (let hour = 0; hour < 3; hour += 1) {
			world.advance(HOUR);
			await world.drain();
		}
		for (const [{ reader, event }, frames] of [
			[ana, told],
			[bia, also],
		] as const) {
			const status = await statusOf(world, reader.id);
			claim(`${reader.name} is active`, status === "active", status);
			claim(`${reader.name} is activated once`, activations(frames) === 1);
			claim(
				`${reader.name} has the event recorded`,
				(await recordsOf(world, event.id)) > 0,
			);
		}
	},

	async found(world, claim) {
		const ana = await world.member("ana");
		const bia = await world.member("bia");
		// Cancelled at the gateway, and no webhook ever says it.
		world.gateway.raise("subscription.cancelled", ana.subscription.id);
		// The same for one whose end of period the gateway never told.
		const cid = await world.subscriber("cid");
		world.says(cid.subscription.id, { currentPeriodEnd: undefined });
		await world.deliver(cid.event);
		await settle(world, claim);
		world.gateway.raise("subscription.cancelled", cid.subscription.id);
		world.advance(32 * DAY);
		await settle(world, claim);
		const gone = await statusOf(world, ana.reader.id);
		claim("who cancelled is ended", gone === "ended", gone);
		const stays = await statusOf(world, bia.reader.id);
		claim("who still pays stays", stays === "active", stays);
		const unknown = await statusOf(world, cid.reader.id);
		claim("with no period end too", unknown === "ended", unknown);
	},

	async paying(world, claim) {
		const { reader, subscription } = await world.member();
		await world.deliver(
			world.gateway.raise("subscription.payment_failed", subscription.id),
		);
		await settle(world, claim);
		// Paid again, on a plan the catalog does not have, and no event says it.
		world.says(subscription.id, { status: "active", plan: "plan_retired" });
		world.advance(8 * DAY);
		await settle(world, claim);
		const status = await statusOf(world, reader.id);
		claim("who the gateway says pays is not ended", status !== "ended", status);
	},

	async unpaid(world, claim) {
		const { reader, subscription } = await world.member();
		// A checkout that was not finished.
		const bia = await world.subscriber("bia");
		world.says(bia.subscription.id, { status: "incomplete" });
		await world.deliver(bia.event);
		// Paused at the gateway: in force no more, and no renewal fails.
		await world.deliver(
			world.gateway.raise("subscription.updated", subscription.id, {
				status: "incomplete",
			}),
		);
		await settle(world, claim);
		const first = await statusOf(world, bia.reader.id);
		claim("an unfinished checkout stays pending", first === "pending", first);
		const paused = await statusOf(world, reader.id);
		claim("who is paused is in grace", paused === "grace", paused);
		world.advance(8 * DAY);
		await settle(world, claim);
		const status = await statusOf(world, reader.id);
		claim("and is ended after it", status === "ended", status);
	},
};

/** The checks of one invariant, in a world of its own. */
export async function check(id: Invariant, world: World): Promise<Check[]> {
	const checks: Check[] = [];
	const claim: Claim = (name, ok, detail) => {
		checks.push({
			invariant: id,
			name,
			ok,
			...(!ok &&
				detail !== undefined && { detail: JSON.stringify(detail) ?? "" }),
		});
	};
	try {
		await SCENARIOS[id](world, claim);
	} catch (error) {
		claim("the scenario runs", false, String(error));
	}
	return checks;
}

/** Every invariant, each in a world `open` makes. */
export async function evaluate(open: () => Promise<World>): Promise<Check[]> {
	const checks: Check[] = [];
	for (const id of INVARIANT_IDS) {
		checks.push(...(await check(id, await open())));
	}
	return checks;
}
