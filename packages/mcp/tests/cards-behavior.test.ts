import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { generate, specWarnings, validateSpec } from "@afora/codegen";
import { jwtOf } from "@afora/core/adapters";
import { CATALOG, pagesWithCards, ROOT, specOf } from "./cards-support";

/**
 * What an agent does with a card: copy it, and read nothing else. Each card
 * is merged over the base spec, generated, served through the `hono` sink
 * with a token for the caller, and the behavior its rule claims is checked,
 * the anonymous caller included.
 */
const cards = Object.fromEntries(
	pagesWithCards().map(({ card }) => [card.id, card.fragment]),
);
const frag = (...ids: string[]) =>
	ids.map((id) => {
		const fragment = cards[id];
		if (!fragment) throw new Error(`No card ${id}.`);
		return fragment;
	});

const SECRET = "s".repeat(40);
const U1 = "01890a5d-ac96-774b-bcce-b302099a8057";
const U2 = "01890a5d-ac96-774b-bcce-b302099a8058";
const T1 = "01890a5d-ac96-774b-bcce-b302099a9001";
const T2 = "01890a5d-ac96-774b-bcce-b302099a9002";
const jwt = jwtOf({ secret: SECRET } as never);
const token = (subject: string, extra: Record<string, unknown> = {}) =>
	jwt.sign({ subject, scopes: [], ...extra } as never);

const dir = mkdtempSync(join(tmpdir(), "afora-cards-"));
process.env.JWT_SECRET = SECRET;
beforeAll(() => {
	const paths = (map: Record<string, string>) =>
		Object.fromEntries(
			Object.entries(map).map(([k, v]) => [k, [join(ROOT, v)]]),
		);
	writeFileSync(
		join(dir, "tsconfig.json"),
		JSON.stringify({
			compilerOptions: {
				module: "Preserve",
				moduleResolution: "bundler",
				allowImportingTsExtensions: true,
				paths: paths({
					"@afora/core": "src/index.ts",
					"@afora/core/adapters": "src/adapters.ts",
					"@afora/core/client": "src/client.ts",
					"@afora/core/experimental": "src/experimental.ts",
					"@afora/hono": "packages/hono/src/index.ts",
					"@afora/drizzle": "packages/drizzle/src/index.ts",
				}),
			},
		}),
	);
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

type Call = (
	method: string,
	path: string,
	body?: unknown,
	as?: string,
	headers?: Record<string, string>,
) => Promise<{ status: number; body: Record<string, any> }>;

/** An output of the sink; without `commands` it serves the derived ones, as an agent leaves it. */
const sinkOf = (
	commands?: string[],
	statuses: Record<string, number> = {},
) => ({
	outputs: {
		Api: {
			...(commands ? { commands } : {}),
			statuses,
			pipe: [
				{
					sink: "hono",
					options: { auth: { jwt: { secret: { env: "JWT_SECRET" } } } },
				},
			],
		},
	},
});
const commandOf = (useCases: Record<string, string>) => ({
	commands: { C: { useCases } },
});
let scenarios = 0;
/** Generates the spec made of `over` on the base into its own directory and serves it. */
async function serve(
	over: unknown[],
	files: Record<string, string> = {},
): Promise<Call> {
	const name = `s${scenarios++}`;
	const spec = specOf(over);
	expect(validateSpec(spec, {}, CATALOG)).toEqual([]);
	const root = join(dir, name);
	for (const file of generate(spec, {}, CATALOG)) {
		mkdirSync(dirname(join(root, file.path)), { recursive: true });
		writeFileSync(join(root, file.path), file.contents);
	}
	for (const [path, contents] of Object.entries(files)) {
		mkdirSync(dirname(join(root, path)), { recursive: true });
		writeFileSync(join(root, path), contents);
	}
	const { App } = await import(join(root, "src/domain/application.ts"));
	const handler = App.outputs.Api.build();
	return async (method, path, body, as, headers) => {
		const response = await handler.request(path, {
			method,
			headers: {
				...(body === undefined ? {} : { "content-type": "application/json" }),
				...(as ? { authorization: `Bearer ${as}` } : {}),
				...headers,
			},
			body: body === undefined ? undefined : JSON.stringify(body),
		});
		const text = await response.text();
		let parsed: Record<string, any> = {};
		try {
			parsed = JSON.parse(text);
		} catch {}
		return { status: response.status, body: parsed };
	};
}

describe("a card, copied and served, does what its rule says (#465)", () => {
	test("owner-check: the caller owns what they create; another's is a 404; anonymous is a 401 (#465)", async () => {
		const call = await serve([...frag("owner-check"), sinkOf()]);
		const t1 = await token(U1);
		const t2 = await token(U2);
		const made = await call(
			"POST",
			"/event-commands/create-event",
			{ title: "x", capacity: 3 },
			t1,
		);
		expect(made.status).toBe(200);
		expect(made.body.event.organizerId).toBe(U1);
		const id = made.body.event.id;
		expect(
			(
				await call("POST", "/event-commands/create-event", {
					title: "x",
					capacity: 3,
				})
			).status,
		).toBe(401);
		expect(
			(await call("POST", "/event-commands/get-event", { id }, t1)).status,
		).toBe(200);
		expect(
			(await call("POST", "/event-commands/get-event", { id }, t2)).status,
		).toBe(404);
		expect(
			(await call("POST", "/event-commands/get-event", { id })).status,
		).toBe(401);
	});

	test("create-fixed-values: the status is the card's, not the caller's; anonymous is a 401 (#465)", async () => {
		const call = await serve([
			...frag("create-fixed-values"),
			commandOf({ create: "CreatePost" }),
			sinkOf(["C"]),
		]);
		const t1 = await token(U1);
		const body = { title: "x", slug: "s" };
		expect((await call("POST", "/c/create", body)).status).toBe(401);
		const made = await call(
			"POST",
			"/c/create",
			{ ...body, status: "published" },
			t1,
		);
		if (made.status === 200) expect(made.body.post.status).toBe("draft");
		else expect(made.status).toBe(400);
		const plain = await call("POST", "/c/create", { ...body, slug: "t" }, t1);
		expect(plain.status).toBe(200);
		expect(plain.body.post).toMatchObject({ status: "draft", authorId: U1 });
	});

	test("owner-check-in-steps: another caller's is the 404 the card maps; anonymous is a 401 (#465)", async () => {
		const call = await serve([
			...frag("owner-check", "owner-check-in-steps"),
			sinkOf(),
		]);
		const t1 = await token(U1);
		const t2 = await token(U2);
		const made = await call(
			"POST",
			"/event-commands/create-event",
			{ title: "x", capacity: 3 },
			t1,
		);
		const id = made.body.event.id;
		expect(
			(await call("POST", "/event-commands/get-owned-event", { id }, t1))
				.status,
		).toBe(200);
		expect(
			(await call("POST", "/event-commands/get-owned-event", { id }, t2))
				.status,
		).toBe(404);
		expect(
			(await call("POST", "/event-commands/get-owned-event", { id })).status,
		).toBe(401);
		expect(
			(await call("POST", "/event-commands/get-owned-event", { id: U1 }, t1))
				.status,
		).toBe(404);
	});

	test("count-guard: four buyers of two seats get two, at once; the rest is the mapped error (#465)", async () => {
		const buy = async (map: Record<string, number>) => {
			const call = await serve([
				...frag("owner-check", "count-guard"),
				sinkOf(undefined, map),
			]);
			const t1 = await token(U1);
			const event = await call(
				"POST",
				"/event-commands/create-event",
				{ title: "x", capacity: 2 },
				t1,
			);
			const results = await Promise.all(
				[1, 2, 3, 4].map((n) =>
					call("POST", "/ticket-commands/buy-ticket", {
						eventId: event.body.event.id,
						holder: `h${n}`,
					}),
				),
			);
			return results.map((result) => result.status).sort();
		};
		expect(await buy({ EventNotFound: 404, EventSoldOut: 409 })).toEqual([
			200, 200, 409, 409,
		]);
		// not mapped, a declared error is a 422
		expect(await buy({})).toEqual([200, 200, 422, 422]);
	});

	test("count-guard: the card needs no warning about a read then a write (#465)", () => {
		const warnings = specWarnings(specOf([...frag("count-guard"), sinkOf()]));
		expect(warnings.map((warning) => warning.code)).not.toContain(
			"read_then_write_without_transaction",
		);
	});

	test("access-levels: public is open, scopes ask for the token's (#465)", async () => {
		const call = await serve([
			...frag("access-levels"),
			commandOf({ list: "ListPosts", del: "DeletePost" }),
			sinkOf(["C"]),
		]);
		const plain = await token(U1);
		const scoped = await token(U1, { scopes: ["posts:write"] });
		expect((await call("POST", "/c/list", {})).status).toBe(200);
		expect((await call("POST", "/c/del", { id: U1 })).status).toBe(401);
		expect((await call("POST", "/c/del", { id: U1 }, plain)).status).toBe(403);
		expect((await call("POST", "/c/del", { id: U1 }, scoped)).status).toBe(404);
	});

	test("jwt-auth-on-sink: a route with an access refuses no token and a bad one (#465)", async () => {
		const call = await serve([
			...frag("jwt-auth-on-sink"),
			{ useCases: { ListPosts: { access: {} } } },
		]);
		const t1 = await token(U1);
		expect(
			(await call("POST", "/api/post-commands/list-posts", {})).status,
		).toBe(401);
		expect(
			(await call("POST", "/api/post-commands/list-posts", {}, "nope")).status,
		).toBe(401);
		expect(
			(await call("POST", "/api/post-commands/list-posts", {}, t1)).status,
		).toBe(200);
	});

	test("register-login-token and change-password: weak is a 400, taken a 409, wrong a 401, only the owner changes it (#465)", async () => {
		const call = await serve([
			...frag("register-login-token", "change-password"),
			commandOf({
				register: "Register",
				login: "Login",
				change: "ChangePassword",
			}),
			sinkOf(["C"]),
		]);
		const person = { name: "a", email: "a@a.co", password: "Secret@123" };
		expect(
			(await call("POST", "/users", { ...person, password: "weak" })).status,
		).toBe(400);
		const made = await call("POST", "/users", person);
		expect(made.status).toBe(201);
		expect(JSON.stringify(made.body)).not.toContain("argon2");
		expect((await call("POST", "/users", person)).status).toBe(409);
		expect(
			(
				await call("POST", "/sessions", {
					email: "a@a.co",
					password: "Wrong@123",
				})
			).status,
		).toBe(401);
		const login = await call("POST", "/sessions", {
			email: "a@a.co",
			password: "Secret@123",
		});
		expect(login.status).toBe(200);
		const id = made.body.user.id;
		const path = `/users/${id}/password`;
		const change = { currentPassword: "Secret@123", password: "Secret@124" };
		expect((await call("POST", path, change)).status).toBe(401);
		expect((await call("POST", path, change, await token(U2))).status).toBe(
			404,
		);
		expect(
			(
				await call(
					"POST",
					path,
					{ ...change, currentPassword: "Bad@1234" },
					login.body.token,
				)
			).status,
		).toBe(401);
		expect((await call("POST", path, change, login.body.token)).status).toBe(
			200,
		);
	});

	test("declare-business-error: the error answers its status, and a 422 without one (#465, #466)", async () => {
		const [card] = frag("declare-business-error") as [
			{ exceptions: { PostNotFound: { status?: number } } },
		];
		const mapped = await serve([
			card,
			commandOf({ get: "GetPost" }),
			sinkOf(["C"]),
		]);
		const t1 = await token(U1);
		expect((await mapped("POST", "/c/get", { id: U1 }, t1)).status).toBe(404);
		const bare = structuredClone(card);
		delete bare.exceptions.PostNotFound.status;
		const unmapped = await serve([
			bare,
			{
				useCases: {
					GetPost: { options: { errors: { notFound: "PostNotFound" } } },
				},
			},
			commandOf({ get: "GetPost" }),
			sinkOf(["C"]),
		]);
		expect((await unmapped("POST", "/c/get", { id: U1 }, t1)).status).toBe(422);
	});

	test("route-path-status, update-change-keys and soft-delete: each write is the caller's own (#465)", async () => {
		const call = await serve([
			...frag("route-path-status", "update-change-keys", "soft-delete"),
			sinkOf(),
		]);
		const t1 = await token(U1);
		const t2 = await token(U2);
		const body = { title: "x", slug: "s" };
		expect((await call("POST", "/posts", body)).status).toBe(401);
		const made = await call("POST", "/posts", body, t1);
		expect(made.status).toBe(201);
		const path = `/posts/${made.body.item.id}`;
		expect((await call("GET", path)).status).toBe(401);
		expect((await call("GET", path, undefined, t2)).status).toBe(404);
		expect((await call("PATCH", path, { title: "y" })).status).toBe(401);
		expect((await call("PATCH", path, { title: "y" }, t2)).status).toBe(404);
		expect((await call("PATCH", path, { title: "y" }, t1)).status).toBe(200);
		expect((await call("DELETE", path, undefined, t2)).status).toBe(404);
		expect((await call("DELETE", path)).status).toBe(401);
		expect((await call("DELETE", path, undefined, t1)).status).toBe(204);
		expect((await call("GET", path, undefined, t1)).status).toBe(404);
		expect((await call("POST", `${path}/restore`)).status).toBe(401);
		expect((await call("POST", `${path}/restore`, undefined, t2)).status).toBe(
			404,
		);
		expect((await call("GET", path, undefined, t1)).status).toBe(404);
		expect((await call("POST", `${path}/restore`, undefined, t1)).status).toBe(
			200,
		);
		expect((await call("GET", path, undefined, t1)).status).toBe(200);
	});

	test("list-by-key: a limit above maxLimit is a 400 (#465)", async () => {
		const call = await serve([
			...frag("list-by-key"),
			commandOf({ list: "ListAuthorPosts" }),
			sinkOf(["C"]),
		]);
		expect((await call("GET", `/authors/${U1}/posts?limit=51`)).status).toBe(
			400,
		);
		const page = await call("GET", `/authors/${U1}/posts?limit=50`);
		expect(page.status).toBe(200);
		expect(page.body).toMatchObject({ items: [], total: 0, limit: 50 });
	});

	test("sensitive-keys and password-field: masked as ********, a weak password is a 400 (#465)", async () => {
		const call = await serve([
			...frag("sensitive-keys", "password-field"),
			{
				repositories: {
					Devices: { entity: "Device", actions: ["create"] },
					Clients: { entity: "ApiClient", actions: ["create"] },
				},
				useCases: {
					MkDevice: { generic: "create", repository: "Devices" },
					MkClient: { generic: "create", repository: "Clients" },
				},
			},
			commandOf({ device: "MkDevice", client: "MkClient" }),
			sinkOf(["C"]),
		]);
		const device = await call("POST", "/c/device", {
			label: "a",
			apiToken: "tok",
		});
		expect(device.body.item.apiToken).toBe("********");
		expect(JSON.stringify(device.body)).not.toContain('tok"');
		expect(
			(await call("POST", "/c/client", { label: "a", secret: "weak" })).status,
		).toBe(400);
		const client = await call("POST", "/c/client", {
			label: "a",
			secret: "Secret@123",
		});
		expect(client.status).toBe(200);
		expect(client.body.item.secret).toBe("********");
	});

	test("unique-keys, relations, enum-field and bounded-property refuse what they say (#465)", async () => {
		const call = await serve([
			...frag("unique-keys", "relations", "enum-field", "bounded-property"),
			{
				useCases: {
					MkAuthor: { generic: "create", repository: "Authors" },
					MkPost: {
						generic: "create",
						repository: "Posts",
						options: { values: { authorId: U1 } },
					},
					MkComment: { generic: "create", repository: "Comments" },
					MkEvent: {
						generic: "create",
						repository: "Events",
						options: { values: { organizerId: U1 } },
					},
				},
			},
			commandOf({
				author: "MkAuthor",
				post: "MkPost",
				comment: "MkComment",
				event: "MkEvent",
			}),
			sinkOf(["C"]),
		]);
		expect((await call("POST", "/c/author", { handle: "a" })).status).toBe(200);
		expect((await call("POST", "/c/author", { handle: "a" })).status).toBe(409);
		const post = await call("POST", "/c/post", {
			title: "x",
			slug: "s",
			status: "draft",
		});
		expect(post.status).toBe(200);
		expect(
			(await call("POST", "/c/post", { title: "x", slug: "t", status: "nope" }))
				.status,
		).toBe(400);
		expect(
			(
				await call("POST", "/c/comment", {
					body: "b",
					postId: post.body.item.id,
				})
			).status,
		).toBe(200);
		expect(
			(await call("POST", "/c/comment", { body: "b", postId: U2 })).status,
		).toBe(404);
		expect(
			(await call("POST", "/c/event", { title: "x", capacity: 0 })).status,
		).toBe(400);
		expect(
			(await call("POST", "/c/event", { title: "x", capacity: 1 })).status,
		).toBe(200);
	});

	test("hono-sink-options: the path of a derived command, the document outside basePath (#465, #466)", async () => {
		const call = await serve([...frag("hono-sink-options")]);
		const list = "/post-commands/list-posts";
		expect((await call("POST", `/api${list}`, {})).status).toBe(200);
		expect((await call("GET", "/openapi.json")).status).toBe(200);
		expect((await call("POST", list, {})).status).toBe(404);
	});

	test("owner-check-in-steps and statuses-default: the status of an exception is what it answers (#466)", async () => {
		const call = await serve([
			...frag("statuses-default", "count-guard"),
			sinkOf(),
		]);
		const body = { eventId: U1, holder: "h" };
		expect(
			(await call("POST", "/ticket-commands/buy-ticket", body)).status,
		).toBe(404);
	});

	test("cursor-pagination: each page goes on from the one before, to the last (#466)", async () => {
		const call = await serve([
			...frag("cursor-pagination"),
			{
				useCases: {
					MkPost: {
						generic: "create",
						repository: "Posts",
						options: { values: { authorId: U1 } },
					},
				},
			},
			sinkOf(),
		]);
		for (let at = 0; at < 21; at++) {
			const post = { title: `t${String(at).padStart(2, "0")}`, slug: `s${at}` };
			expect((await call("POST", "/post-commands/mk-post", post)).status).toBe(
				200,
			);
		}
		const path = "/post-commands/page-posts";
		const first = await call("POST", path, {});
		expect(first.status).toBe(200);
		expect(first.body.items).toHaveLength(20);
		const last = await call("POST", path, { after: first.body.next });
		expect(
			last.body.items.map((post: { title: string }) => post.title),
		).toEqual(["t20"]);
		expect(last.body).not.toHaveProperty("next");
	});

	test("unique-keys: the step of the card reads by the unique key (#466)", async () => {
		const call = await serve([
			...frag("unique-keys"),
			{ useCases: { MkAuthor: { generic: "create", repository: "Authors" } } },
			sinkOf(),
		]);
		await call("POST", "/author-commands/mk-author", { handle: "ana" });
		const path = "/author-commands/get-author-by-handle";
		const found = await call("POST", path, { handle: "ana" });
		expect(found.body.author.handle).toBe("ana");
		expect((await call("POST", path, { handle: "bia" })).status).toBe(404);
	});

	test("domain-events: a create publishes one event, and an anonymous create none (#465)", async () => {
		const published: string[] = [];
		(globalThis as { __cardBus?: string[] }).__cardBus = published;
		const call = await serve([...frag("domain-events"), sinkOf(["Blog"])], {
			"src/bus.ts":
				"export const bus = { publish(topic: string) { (globalThis as { __cardBus?: string[] }).__cardBus?.push(topic); } };",
		});
		expect(
			(await call("POST", "/blog/create", { title: "x", slug: "s" })).status,
		).toBe(401);
		expect(published).toEqual([]);
		const made = await call(
			"POST",
			"/blog/create",
			{ title: "x", slug: "s" },
			await token(U1),
		);
		expect(made.status).toBe(200);
		expect(published).toHaveLength(1);
		expect(published[0]).toContain("Blog");
	});

	test("tenant-uniqueness: a slug is unique per tenant, and a tenant never reaches the pages of another (#465) (#352)", async () => {
		const call = await serve([
			...frag("tenant-uniqueness"),
			commandOf({ create: "CreatePage", get: "GetPage" }),
			sinkOf(["C"]),
		]);
		const a = await token(U1, { claims: { tenantId: T1 } });
		const b = await token(U2, { claims: { tenantId: T2 } });
		const page = { slug: "home" };
		expect((await call("POST", "/c/create", page)).status).toBe(401);
		const made = await call("POST", "/c/create", page, a);
		expect(made.status).toBe(200);
		expect((await call("POST", "/c/create", page, a)).status).toBe(409);
		expect((await call("POST", "/c/create", page, b)).status).toBe(200);
		const forged = await call(
			"POST",
			"/c/create",
			{ slug: "other", tenantId: T2 },
			a,
		);
		expect(forged.status).toBe(400);
		const { id } = made.body.item;
		expect((await call("POST", "/c/get", { id }, a)).status).toBe(200);
		expect((await call("POST", "/c/get", { id }, b)).status).toBe(404);
		// A token that says no tenant reads nothing.
		const none = await call("POST", "/c/get", { id }, await token(U1));
		expect(none.status).toBe(400);
	});

	test("tenant-access: the same caller writes in one tenant and only reads in another (#363)", async () => {
		const sink = sinkOf(["C"]);
		Object.assign(sink.outputs.Api.pipe[0]?.options as object, {
			context: { headers: { projectId: "x-project" } },
			auth: { jwt: { secret: { env: "JWT_SECRET" }, tenants: "projects" } },
		});
		const over = [
			...frag("tenant-access"),
			commandOf({ create: "CreateEntry", list: "ListEntries" }),
			sink,
		];
		// The header names the tenant, and the access checks the caller in it.
		expect(specWarnings(specOf(over), {}, CATALOG)).toEqual([]);
		const call = await serve(over);
		const ana = await token(U1, {
			claims: {
				projects: {
					news: ["entries:read", "entries:write"],
					docs: ["entries:read"],
				},
			},
		});
		const create = async (project?: string, as?: string) =>
			(
				await call("POST", "/c/create", { title: "Hi" }, as, {
					...(project === undefined ? {} : { "x-project": project }),
				})
			).status;
		const list = (project: string) =>
			call("POST", "/c/list", {}, ana, { "x-project": project });
		expect(await create("news")).toBe(401);
		expect(await create("news", ana)).toBe(200);
		expect(await create("docs", ana)).toBe(403);
		expect(await create(undefined, ana)).toBe(403);
		expect((await list("news")).body.total).toBe(1);
		expect((await list("docs")).body.total).toBe(0);
		expect((await list("other")).status).toBe(403);
		// Held everywhere, the scope counts in any tenant.
		const root = await token(U2, { scopes: ["entries:write"] });
		expect(await create("other", root)).toBe(200);
	});

	test("team-members: who is in a team acts by their role, and an owner stays (#643)", async () => {
		const over = [
			...frag("team-members"),
			{
				useCases: {
					Join: {
						generic: "register",
						repository: "Users",
						access: { public: true },
					},
					RemoveMember: {
						generic: "teamRemove",
						repository: "Workspaces",
						options: { team: "Crew" },
						access: { context: { userId: "subject" } },
					},
					ListMembers: {
						generic: "list",
						repository: "TeamMembers",
						access: {
							scopes: ["entries:read"],
							tenant: { context: "workspaceId" },
						},
					},
				},
				repositories: {
					TeamMembers: {
						entity: "Member",
						scope: { key: "teamId", context: "workspaceId" },
					},
				},
			},
			{
				commands: {
					C: {
						transaction: true,
						useCases: {
							join: "Join",
							open: "CreateWorkspace",
							role: "GiveRole",
							remove: "RemoveMember",
							list: "ListMembers",
						},
					},
				},
			},
			{ outputs: { Api: { commands: ["C"] } } },
		];
		expect(specWarnings(specOf(over), {}, CATALOG)).toEqual([]);
		const call = await serve(over);
		const join = async (email: string) => {
			const { body } = await call("POST", "/c/join", {
				name: "One",
				email,
				password: "Str0ng-enough!",
			});
			return body.item.id as string;
		};
		const [ana, bia] = [await join("ana@x.dev"), await join("bia@x.dev")];
		const asAna = await token(ana);
		const opened = await call("POST", "/c/open", { title: "Docs" }, asAna);
		expect(opened.status).toBe(200);
		const at = { "x-workspace": opened.body.item.id as string };
		const role = async (memberId: string, to: string, as?: string) =>
			(await call("POST", "/c/role", { memberId, role: to }, as, at)).status;
		expect(await role(ana, "reader")).toBe(401);
		expect(await role(ana, "reader", await token(bia))).toBe(403);
		expect(await role(ana, "reader", asAna)).toBe(409);
		expect(await role(bia, "reader", asAna)).toBe(404);
		const list = async (as?: string) => call("POST", "/c/list", {}, as, at);
		expect((await list()).status).toBe(401);
		expect((await list(await token(bia))).status).toBe(403);
		const listed = await list(asAna);
		expect(listed.status).toBe(200);
		expect(listed.body.items).toHaveLength(1);
		const leave = await call("POST", "/c/remove", { memberId: ana }, asAna, at);
		expect(leave.status).toBe(409);
	});

	test("team-invitations: the link lets in the account of its email, once (#643)", async () => {
		const sink = sinkOf(["C"]);
		Object.assign(sink.outputs.Api.pipe[0]?.options as object, {
			context: { headers: { workspaceId: "x-workspace" } },
			auth: { jwt: { secret: { env: "JWT_SECRET" } } },
		});
		const over = [
			...frag("team-members", "team-invitations"),
			{
				useCases: {
					SignUp: {
						generic: "register",
						repository: "Users",
						access: { public: true },
					},
				},
				commands: {
					C: {
						transaction: true,
						useCases: {
							up: "SignUp",
							open: "CreateWorkspace",
							invite: "Invite",
							join: "Join",
						},
					},
				},
			},
			sink,
		];
		expect(specWarnings(specOf(over), {}, CATALOG)).toEqual([]);
		const at = `s${scenarios}`;
		const call = await serve(over, {
			"src/domain/mail.ts": `export const outbox: { text: string }[] = [];
export const mail = () => ({
	send: async (message: { text: string }) => {
		outbox.push(message);
	},
});
`,
		});
		const signUp = async (email: string) => {
			const { body } = await call("POST", "/c/up", {
				name: "One",
				email,
				password: "Str0ng-enough!",
			});
			return token(body.item.id as string);
		};
		const [ana, bia, eve] = [
			await signUp("ana@x.dev"),
			await signUp("bia@x.dev"),
			await signUp("eve@x.dev"),
		];
		const opened = await call("POST", "/c/open", { title: "Docs" }, ana);
		const headers = { "x-workspace": opened.body.item.id as string };
		const invite = (as: string) =>
			call(
				"POST",
				"/c/invite",
				{ email: "bia@x.dev", role: "reader" },
				as,
				headers,
			);
		expect((await invite(eve)).status).toBe(403);
		const invited = await invite(ana);
		expect(invited.status).toBe(200);
		expect(invited.body.item).not.toHaveProperty("digest");
		const { App } = await import(join(dir, at, "src/domain/application.ts"));
		await App.deliveries.drain();
		const { outbox } = await import(join(dir, at, "src/domain/mail.ts"));
		const link = outbox[0].text.match(/#token=(\S+)/)[1];
		const accept = async (as?: string) =>
			(await call("POST", "/c/join", { token: link }, as)).status;
		expect(await accept()).toBe(401);
		expect(await accept(eve)).toBe(404);
		expect(await accept(bia)).toBe(200);
		expect(await accept(bia)).toBe(404);
	});
});
