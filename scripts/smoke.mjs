// Runs the built package on plain Node: `bun run smoke`.
import assert from "node:assert/strict";
import { createServer } from "node:http";
// The application supplies the TypeBox peer used by these schemas and core.
import { Type } from "typebox";
import {
	compileRoutes,
	jwtOf,
	outputValueOf,
	RESERVED_RECORD_KEYS,
	verifyWebhook,
} from "../dist/adapters.js";
import * as client from "../dist/client.js";
import {
	aesGcmCipher,
	sliceOf,
	sliceValue,
	webhookPublisher,
} from "../dist/experimental.js";
import {
	applicationOf,
	blueprintOf,
	commandOf,
	DeletedEntity,
	entityOf,
	Id,
	inMemoryProvider,
	MASK,
	outputOf,
	Password,
	PasswordHasherRequired,
	propertyOf,
	Route,
	recordOf,
	repositoryOf,
	useCaseOf,
} from "../dist/index.js";
import { stepsOf } from "../dist/steps.js";
import { providerContract } from "../dist/testing/index.js";

// property
const Name = propertyOf({
	name: "name",
	schema: Type.String({ minLength: 3 }),
	default: "Demo",
});
assert.equal(new Name("Ana").value, "Ana");
assert.throws(() => new Name("a"));

// blueprint
const Address = blueprintOf((ctx) => ({ street: ctx.string, zip: ctx.string }));
const UserBlueprint = blueprintOf((ctx) => ({
	id: ctx.id,
	email: ctx.email,
	address: Address,
	password: ctx.password,
}));
assert.deepEqual(Object.keys(UserBlueprint.properties).sort(), [
	"address",
	"email",
	"id",
	"password",
]);

// id
const first = Id.generate().value;
const second = Id.generate().value;
assert.match(first, /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-/);
assert.ok(first < second);

// password: native argon2 needs Node >= 24.7
let nativeArgon2 = false;
let hash = Password.demo().value;
try {
	const password = await Password.hash("Str0ng!pass");
	hash = password.value;
	assert.match(hash, /^\$argon2id\$v=19\$m=65536,t=2,p=1\$/);
	assert.equal(await password.verify("Str0ng!pass"), true);
	assert.equal(await password.verify("wrong"), false);
	assert.equal(password.verifySync("Str0ng!pass"), true);
	console.log("password: native argon2 used");
	nativeArgon2 = true;
} catch (error) {
	assert.ok(error instanceof PasswordHasherRequired);
	console.log("password: native argon2 missing, explicit exception thrown");
}

// record with a nested blueprint and masking
class User extends recordOf(UserBlueprint) {}
const user = new User({
	id: first,
	email: "ana@example.com",
	address: { street: "Main St", zip: "01310-100" },
	password: hash,
});
assert.equal(user.address.street, "Main St");
const json = JSON.parse(JSON.stringify(user));
assert.equal(json.password, MASK);
assert.equal(json.email, "ana@example.com");

// entity with identity, as a field of another entity
class Author extends entityOf(
	blueprintOf((ctx) => ({ name: ctx.string })),
	{ change: ["name"] },
) {}
class Post extends entityOf(blueprintOf(() => ({ author: Author }))) {}
const post = new Post({ author: { name: "Ana" } });
assert.match(post.author.id, /^[0-9a-f]{8}-[0-9a-f]{4}-7/);
assert.equal(post.author.updatedAt, undefined);
post.author.change.name("Bia");
assert.equal(typeof post.author.updatedAt, "string");
post.author.destroy();
assert.throws(() => post.author.change.name("Cy"), DeletedEntity);

// experimental entry shares module state with the main one
const Card = sliceOf(UserBlueprint, { email: true, address: { zip: true } });
assert.deepEqual(Object.keys(Card.properties).sort(), ["address", "email"]);
assert.deepEqual(sliceValue(user, { email: true, password: true }), {
	email: "ana@example.com",
	password: MASK,
});
class Slim extends entityOf(blueprintOf((ctx) => ({ title: ctx.string }))) {}
class Wrapper extends recordOf(blueprintOf(() => ({ slim: Slim }))) {}
const wrapped = new Wrapper({ slim: { title: "x" } });
assert.deepEqual(sliceValue(wrapped, { slim: { title: true } }), {
	slim: { title: "x" },
});
const Only = sliceOf(Wrapper.blueprint, { slim: true });
assert.ok(Only.properties.slim === Slim);

// client entry: the same objects as the main one, so blueprints cross over
assert.equal(client.blueprintOf, blueprintOf);
const Tag = client.blueprintOf((ctx) => ({ label: ctx.string }));
const Tagged = client.blueprintOf(() => ({
	user: UserBlueprint,
	tags: client.listOf(Tag),
}));
assert.deepEqual(
	Tagged.safeParse({ user: {}, tags: [{}] }).issues?.length > 0,
	true,
);
class TagRecord extends recordOf(Tag) {}
assert.equal(new TagRecord({ label: "a" }).label, "a");

// adapters entry shares module state with the main one (records mask through it)
assert.equal(outputValueOf({ user }).user.password, MASK);
assert.ok(RESERVED_RECORD_KEYS.includes("toJSON"));

// steps entry: the list of stepsOf runs on the step engine, with the same use case
const Echo = useCaseOf({
	name: "Echo",
	blueprint: Tag,
	response: Tag,
	steps: stepsOf([
		{
			run: "upper",
			fn: (text) => text.toUpperCase(),
			args: ["$input.label"],
			as: "upper",
		},
		{ return: { label: "$upper" } },
	]),
});
assert.deepEqual(await Echo.run({ label: "a" }), { label: "A" });

// testing entry shares module state with the main one (same exception classes)
assert.equal(typeof providerContract, "function");

// @Route called as a function: Node has no decorator syntax, compiled code calls it like this
const Routed = useCaseOf({
	name: "Routed",
	blueprint: blueprintOf((ctx) => ({ slug: ctx.slug })),
	response: blueprintOf((ctx) => ({ slug: ctx.slug })),
});
class RoutedGet extends Routed {
	async execute() {
		return this.input;
	}
}
Route("GET", "/posts/{slug}")(RoutedGet, { kind: "class" });
assert.deepEqual(RoutedGet.route, { method: "get", path: "/posts/{slug}" });
assert.equal(Routed.route, undefined);

// JSON Web Tokens run on the Web Crypto of Node, with no Buffer and no node:crypto
const jwt = jwtOf({ secret: "a-secret-of-at-least-thirty-two-characters" });
const signed = await jwt.sign({ subject: "u1", scopes: ["posts:write"] });
assert.deepEqual(await jwt.verify(signed), {
	subject: "u1",
	scopes: ["posts:write"],
});
await assert.rejects(jwt.verify(`${signed}x`));

// Uploads: a file property and a multipart body, read with the FormData of Node
class Upload extends useCaseOf({
	name: "Upload",
	blueprint: blueprintOf((ctx) => ({
		file: ctx.fileOf({ types: ["image/*"], maxBytes: 16 }),
		count: ctx.integer,
	})),
	response: blueprintOf((ctx) => ({ name: ctx.string, count: ctx.integer })),
}) {
	async execute() {
		return { name: this.input.file.name, count: this.input.count };
	}
}
const Media = outputOf({
	name: "Media",
	commands: [commandOf({ name: "Media", useCases: { upload: Upload } })],
});
const [uploadRoute] = compileRoutes(
	Media.operations,
	{},
	{ output: { name: "Media", statuses: Media.statuses } },
	{ source: "smoke" },
).routes;
const multipart = (file) => {
	const form = new FormData();
	form.append("file", file);
	form.append("count", "2");
	const request = new Request("http://smoke.test/", {
		method: "POST",
		body: form,
	});
	return {
		param: () => undefined,
		query: () => ({}),
		header: (name) => request.headers.get(name) ?? undefined,
		text: () => request.text(),
		form: () => request.formData(),
	};
};
const uploaded = await uploadRoute.handle(
	multipart(
		new File(
			[new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])],
			"a.png",
			{ type: "image/png" },
		),
	),
);
assert.equal(uploaded.status, 200);
assert.deepEqual(JSON.parse(uploaded.body), { name: "a.png", count: 2 });
const refused = await uploadRoute.handle(
	multipart(new File(["text"], "a.txt", { type: "text/plain" })),
);
assert.equal(refused.status, 400);
assert.deepEqual(JSON.parse(refused.body).issues[0].path, ["file"]);
const disguised = await uploadRoute.handle(
	multipart(new File(["<svg/>"], "a.png", { type: "image/png" })),
);
assert.equal(JSON.parse(disguised.body).title, "InvalidFileContent");

// the afora binary of @afora/cli (built by `bun run smoke`), on this Node
{
	const { execFileSync, spawnSync } = await import("node:child_process");
	const { mkdtempSync, rmSync, writeFileSync } = await import("node:fs");
	const { tmpdir } = await import("node:os");
	const { join } = await import("node:path");
	const { fileURLToPath } = await import("node:url");
	const bin = fileURLToPath(
		new URL("../packages/cli/dist/bin.js", import.meta.url),
	);
	const help = execFileSync(process.execPath, [bin, "--help"], {
		encoding: "utf8",
	});
	assert.match(help, /afora check \[afora\.json\]/);
	const project = mkdtempSync(join(tmpdir(), "afora-smoke-"));
	try {
		writeFileSync(
			join(project, "afora.json"),
			JSON.stringify({
				version: 1,
				entities: { Note: { fields: { title: "text" } } },
			}),
		);
		const check = spawnSync(process.execPath, [bin, "check"], {
			cwd: project,
			encoding: "utf8",
		});
		assert.equal(check.status, 0, check.stderr);
		assert.match(check.stdout, /afora\.json is valid\./);
		writeFileSync(
			join(project, "afora.json"),
			JSON.stringify({
				version: 1,
				entities: { X: { fields: { a: "nope" } } },
			}),
		);
		const bad = spawnSync(process.execPath, [bin, "check"], {
			cwd: project,
			encoding: "utf8",
		});
		assert.equal(bad.status, 1);
		assert.match(bad.stderr, /\[unknown_type\]/);
		const misuse = spawnSync(process.execPath, [bin, "check", "--bogus"], {
			encoding: "utf8",
		});
		assert.equal(misuse.status, 2);
		// --json: one document on standard output, the plain output inside it.
		const json = spawnSync(process.execPath, [bin, "check", "--json"], {
			cwd: project,
			encoding: "utf8",
		});
		assert.equal(json.status, 1);
		const document = JSON.parse(json.stdout);
		assert.equal(document.exitCode, 1);
		assert.equal(document.issues[0].code, "unknown_type");
		// new package: its usage, and a package written from the templates on Node.
		const newHelp = execFileSync(
			process.execPath,
			[bin, "new", "package", "--help"],
			{
				encoding: "utf8",
			},
		);
		assert.match(newHelp, /afora new package <name> --kind/);
		const devHelp = execFileSync(process.execPath, [bin, "dev", "--help"], {
			encoding: "utf8",
		});
		assert.match(devHelp, /afora dev \[afora\.json\]/);
		const made = spawnSync(
			process.execPath,
			[bin, "new", "package", "afora-provider-smoke", "--kind", "provider"],
			{ cwd: project, encoding: "utf8" },
		);
		assert.equal(made.status, 0, made.stderr);
		assert.match(made.stdout, /wrote afora-provider-smoke\/src\/index\.ts/);
		const again = spawnSync(
			process.execPath,
			[bin, "new", "package", "afora-provider-smoke", "--kind", "provider"],
			{ cwd: project, encoding: "utf8" },
		);
		assert.equal(again.status, 1);
	} finally {
		rmSync(project, { recursive: true, force: true });
	}
	// @afora/cli/ui loads on Node without React, and paints the banner.
	const ui = await import("../packages/cli/dist/ui/index.js");
	const banner = ui
		.bannerLines(ui.painter(3), { version: "1.0.0", columns: 80 })
		.map(ui.strip)
		.join("\n");
	assert.match(banner, /Simple to write\. Built to hold\./);
	assert.match(banner, /\u283f/);
	console.log(
		"afora: --help, check, --json, new package, dev --help and the ui entry ran on node",
	);
}

// the create-afora binary (built by `bun run smoke`), on this Node: it makes a
// project from a template, and refuses a name and a target that is not empty
{
	const { spawnSync } = await import("node:child_process");
	const { existsSync, mkdtempSync, readFileSync, rmSync } = await import(
		"node:fs"
	);
	const { tmpdir } = await import("node:os");
	const { join } = await import("node:path");
	const { fileURLToPath } = await import("node:url");
	const bin = fileURLToPath(
		new URL("../packages/create-afora/dist/bin.js", import.meta.url),
	);
	const cwd = mkdtempSync(join(tmpdir(), "create-afora-smoke-"));
	const create = (...args) =>
		spawnSync(process.execPath, [bin, ...args], { cwd, encoding: "utf8" });
	try {
		const made = create("my-app", "--template", "drizzle");
		assert.equal(made.status, 0, made.stderr);
		assert.match(made.stdout, /^Created my-app from the template drizzle: /);
		const manifest = JSON.parse(
			readFileSync(join(cwd, "my-app", "package.json"), "utf8"),
		);
		assert.equal(manifest.name, "my-app");
		assert.ok(existsSync(join(cwd, "my-app", ".gitignore")));
		assert.ok(existsSync(join(cwd, "my-app", "src", "domain", "schema.ts")));
		assert.equal(create("my-app", "--yes").status, 1);
		assert.equal(create("My App", "--yes").status, 1);
		assert.equal(create("other").status, 2);
	} finally {
		rmSync(cwd, { recursive: true, force: true });
	}
	console.log(
		"create-afora: a template, a refused target, name and prompt ran on node",
	);
}

// @afora/lambda: an API Gateway event through the built handler, on Node,
// with a binary body in and out (base64 with atob and btoa, no Buffer).
{
	const { lambdaHandler, lambdaOf } = await import(
		"../packages/lambda/dist/index.js"
	);
	let starts = 0;
	const handler = lambdaHandler(
		{
			fetch: async (request, bindings) =>
				new Response(new Uint8Array(await request.arrayBuffer()), {
					headers: {
						"content-type": "application/octet-stream",
						"x-url": request.url,
						"x-id": lambdaOf(bindings).context.awsRequestId,
					},
				}),
		},
		{ start: { start: async () => void starts++ } },
	);
	const event = {
		version: "2.0",
		rawPath: "/echo",
		rawQueryString: "a=1",
		headers: { "x-forwarded-host": "evil.example" },
		body: btoa(String.fromCharCode(0xff, 0x00, 0x89)),
		isBase64Encoded: true,
		requestContext: {
			domainName: "abc.execute-api.us-east-1.amazonaws.com",
			http: { method: "POST" },
		},
	};
	const result = await handler(event, { awsRequestId: "smoke-1" });
	await handler(event, { awsRequestId: "smoke-2" });
	assert.equal(result.isBase64Encoded, true);
	assert.equal(result.body, event.body);
	assert.equal(
		result.headers["x-url"],
		"https://abc.execute-api.us-east-1.amazonaws.com/echo?a=1",
	);
	assert.equal(result.headers["x-id"], "smoke-1");
	assert.equal(starts, 1);
	console.log(
		"lambda: an HTTP API event, base64 both ways, started once on node",
	);
}

// @afora/lambda/queue (#680): resolved by its name from the packed package, as a
// project that installs it does.
{
	const { execFileSync } = await import("node:child_process");
	const { existsSync, mkdirSync, mkdtempSync, rmSync } = await import(
		"node:fs"
	);
	const { tmpdir } = await import("node:os");
	const { join } = await import("node:path");
	const { fileURLToPath } = await import("node:url");
	const project = mkdtempSync(join(tmpdir(), "afora-lambda-"));
	try {
		const installed = join(project, "node_modules", "@afora", "lambda");
		mkdirSync(installed, { recursive: true });
		const tarball = join(project, "lambda.tgz");
		execFileSync("bun", ["pm", "pack", "--filename", tarball], {
			cwd: fileURLToPath(new URL("../packages/lambda", import.meta.url)),
			stdio: "ignore",
		});
		execFileSync("tar", [
			"-xzf",
			tarball,
			"-C",
			installed,
			"--strip-components=1",
		]);
		assert.ok(existsSync(join(installed, "dist", "queue.d.ts")));
		execFileSync(
			process.execPath,
			[
				"--input-type=module",
				"--eval",
				'const { lambdaQueueHandler } = await import("@afora/lambda/queue"); if (typeof lambdaQueueHandler !== "function") process.exit(1);',
			],
			{ cwd: project },
		);
	} finally {
		rmSync(project, { recursive: true, force: true });
	}
	console.log("lambda: the queue entry of the packed package resolves on node");
}

// @afora/workers: the built handler on Node, started once, with the bindings
// of the request read back.
{
	const { workerBindingsOf, workerOf } = await import(
		"../packages/workers/dist/index.js"
	);
	let starts = 0;
	const env = { NAME: "smoke" };
	const worker = workerOf(
		{
			fetch: (request) => new Response(workerBindingsOf(request).env.NAME),
		},
		{ start: { start: async () => void starts++ } },
	);
	const ctx = { waitUntil: () => {} };
	for (const path of ["/one", "/two"]) {
		const response = await worker.fetch(
			new Request(`https://example.com${path}`),
			env,
			ctx,
		);
		assert.equal(await response.text(), "smoke");
	}
	assert.equal(starts, 1);
	console.log("workers: the bindings of a request, started once on node");
}

// Webhooks: a Stripe-style signature, verified with the Web Crypto of Node
// (no node:crypto, no Buffer), on its own and through a compiled route.
const webhookSecret = "whsec_smoke_secret";
const stripeSignature = async (payload, secret, t) => {
	const encoder = new TextEncoder();
	const key = await crypto.subtle.importKey(
		"raw",
		encoder.encode(secret),
		{ name: "HMAC", hash: "SHA-256" },
		false,
		["sign"],
	);
	const signature = new Uint8Array(
		await crypto.subtle.sign("HMAC", key, encoder.encode(`${t}.${payload}`)),
	);
	const hex = [...signature]
		.map((byte) => byte.toString(16).padStart(2, "0"))
		.join("");
	return `t=${t},v1=${hex}`;
};
const event = JSON.stringify({ id: "evt_1", type: "paid", amount: 1200 });
const nowSeconds = Math.floor(Date.now() / 1000);
const stripeOptions = { scheme: "stripe", secret: { env: "SMOKE_STRIPE" } };
const stripeRequest = (signature, payload = event) => ({
	header: (name) => (name === "stripe-signature" ? signature : undefined),
	body: new TextEncoder().encode(payload),
});
assert.equal(
	await verifyWebhook(
		stripeOptions,
		[webhookSecret],
		stripeRequest(await stripeSignature(event, webhookSecret, nowSeconds)),
	),
	undefined,
);
assert.equal(
	await verifyWebhook(
		stripeOptions,
		[webhookSecret],
		stripeRequest(
			await stripeSignature(event, webhookSecret, nowSeconds),
			event.replace("1200", "9999"),
		),
	),
	"mismatch",
);
assert.equal(
	await verifyWebhook(
		stripeOptions,
		[webhookSecret],
		stripeRequest(
			await stripeSignature(event, webhookSecret, nowSeconds - 3600),
		),
	),
	"expired",
);
class Paid extends useCaseOf({
	name: "Paid",
	blueprint: blueprintOf((ctx) => ({ type: ctx.string, amount: ctx.integer })),
	response: blueprintOf((ctx) => ({ type: ctx.string, amount: ctx.integer })),
}) {
	async execute() {
		return { type: this.input.type, amount: this.input.amount };
	}
}
const Hooks = outputOf({
	name: "Hooks",
	commands: [commandOf({ name: "Hooks", useCases: { paid: Paid } })],
});
process.env.SMOKE_STRIPE = webhookSecret;
const [paidRoute] = compileRoutes(
	Hooks.operations,
	{
		webhooks: {
			"Hooks.paid": { ...stripeOptions, unknownKeys: "strip" },
		},
	},
	{ output: { name: "Hooks", statuses: Hooks.statuses } },
	{ source: "smoke", bytes: true },
).routes;
const webhookCall = (signature) => ({
	param: () => undefined,
	query: () => ({}),
	header: (name) =>
		({ "content-type": "application/json", "stripe-signature": signature })[
			name
		],
	text: () => assert.fail("a webhook route reads the bytes, not the text"),
	bytes: () => new TextEncoder().encode(event),
});
const paid = await paidRoute.handle(
	webhookCall(await stripeSignature(event, webhookSecret, nowSeconds)),
);
assert.equal(paid.status, 200);
assert.deepEqual(JSON.parse(paid.body), { type: "paid", amount: 1200 });
const forged = await paidRoute.handle(
	webhookCall(await stripeSignature(event, "whsec_forged", nowSeconds)),
);
assert.equal(forged.status, 401);
assert.equal(JSON.parse(forged.body).title, "InvalidWebhookSignature");
delete process.env.SMOKE_STRIPE;

// an outgoing webhook, over HTTP, that `verifyWebhook` accepts
const outgoingSecret = `whsec_${btoa("a secret for the smoke test, 32b")}`;
process.env.SMOKE_WEBHOOK = outgoingSecret;
const received = [];
const receiver = createServer(async (request, response) => {
	const chunks = [];
	for await (const chunk of request) chunks.push(chunk);
	received.push({ headers: request.headers, body: Buffer.concat(chunks) });
	response.statusCode = request.url === "/moved" ? 302 : 204;
	if (request.url === "/moved") response.setHeader("location", "/hooks");
	response.end();
});
await new Promise((resolve) => receiver.listen(0, "127.0.0.1", resolve));
const sendTo = (path) =>
	webhookPublisher({
		endpoints: {
			"orders/*": `http://127.0.0.1:${receiver.address().port}${path}`,
		},
		secret: { env: "SMOKE_WEBHOOK" },
		allowPrivate: true,
	}).publish("orders/1", {
		name: "placed",
		command: "Shop",
		operation: "place",
		entity: { id: "1" },
	});
await sendTo("/hooks");
assert.equal(
	await verifyWebhook(
		{ scheme: "standard-webhooks", secret: { env: "SMOKE_WEBHOOK" } },
		[outgoingSecret],
		{
			header: (name) => received[0].headers[name],
			body: received[0].body,
		},
	),
	undefined,
);
await assert.rejects(sendTo("/moved"), { name: "WebhookDeliveryFailed" });
assert.equal(received.length, 2);
receiver.close();
delete process.env.SMOKE_WEBHOOK;

// an encrypted key: sealed in the store and opened by Web Crypto
const Patient = entityOf(
	blueprintOf((ctx) => ({ document: ctx.string })),
	{ name: "Patient", encrypted: ["document"] },
);
const store = inMemoryProvider();
const inserted = [];
const clinic = applicationOf({
	name: "clinic",
	provider: {
		...store,
		insert: (context, data) => {
			inserted.push(data);
			return store.insert(context, data);
		},
	},
	entities: { Patient },
	repositories: {
		Patients: repositoryOf({
			entity: Patient,
			actions: ["create", "findById"],
		}),
	},
	runtime: {
		cipher: aesGcmCipher({
			keys: { a: Buffer.alloc(32, 1).toString("base64") },
			current: "a",
		}),
	},
});
await clinic.start();
const patient = await clinic.repositories.Patients.create({ document: "111" });
assert.match(inserted[0].document, /^afora:enc:1:a:/);
const kept = await clinic.repositories.Patients.findById(patient.id);
assert.equal(kept.document, "111");
assert.equal(kept.toJSON().document, MASK);
await clinic.stop();

console.log(`smoke ok on node ${process.version}`);

// What ran, for the runtime table of docs/support.md (scripts/gen-support.ts).
// Every check above threw if it failed.
if (process.env.AFORA_SUPPORT_DIR) {
	const { writeFileSync } = await import("node:fs");
	const { join } = await import("node:path");
	const checked = [
		"records",
		...(nativeArgon2 ? ["passwords"] : []),
		"steps",
		"client",
		"routes",
		"jwt",
		"uploads",
		"webhooks",
		"encryption",
		"cli",
	];
	writeFileSync(
		join(process.env.AFORA_SUPPORT_DIR, "node.json"),
		JSON.stringify({ version: process.versions.node, checked }),
	);
}
