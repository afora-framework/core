import { describe, expect, test } from "bun:test";
import {
	blueprintOf,
	commandOf,
	entityOf,
	inMemoryProvider,
	outputOf,
	repositoryOf,
} from "@afora/core";
import { type SpecData, Validator } from "@seriousme/openapi-schema-validator";
import type { Hono } from "hono";
import { type McpTools, mcpTools } from "../../mcp/src/index";
import { hono } from "../src/index";

class Profile extends entityOf(
	blueprintOf((ctx) => ({
		name: ctx.text,
		bio: ctx.optional.text,
		level: ctx.optional.integer,
	})),
	{ name: "Profile", change: ["name", "bio", "level"] },
) {}

function parts() {
	const Profiles = repositoryOf({
		entity: Profile,
		provider: inMemoryProvider(),
		actions: ["create", "findById", "update"],
	});
	const Work = commandOf({
		name: "Profiles",
		useCases: (ctx) => ({
			update: ctx.update(Profiles, {
				route: { method: "patch", path: "/profiles/{id}" },
			}),
		}),
	});
	return { Profiles, Work };
}

const full = { name: "Ana", bio: "Hello", level: 3 };

describe("the standard update over a transport", () => {
	test("PATCH with null clears an optional key, {} keeps it, and null for a required one is refused at that key (#418)", async () => {
		const { Profiles, Work } = parts();
		const app = outputOf({
			name: "Api",
			commands: [Work],
			pipe: [
				hono({
					docs: {
						path: "/openapi.json",
						info: { title: "Api", version: "1.0.0" },
					},
				}),
			],
		}).build() as Hono;
		const { id } = await Profiles.create(full);
		const patch = (body: object) =>
			app.request(`/profiles/${id}`, {
				method: "PATCH",
				body: JSON.stringify(body),
				headers: { "content-type": "application/json" },
			});

		expect((await patch({})).status).toBe(200);
		expect((await Profiles.findById(id))?.bio).toBe("Hello");

		const refused = await patch({ name: null });
		// The status of every invalid input.
		expect(refused.status).toBe(400);
		expect(await refused.json()).toMatchObject({
			issues: [{ path: ["name"] }],
		});

		const cleared = await patch({ bio: null });
		expect(cleared.status).toBe(200);
		expect(await cleared.json()).not.toHaveProperty("item.bio");
		const stored = await Profiles.findById(id);
		expect(stored?.bio).toBeUndefined();
		expect(stored?.level).toBe(3);

		const document = await (await app.request("/openapi.json")).json();
		const { valid, errors } = await new Validator().validate(
			document as SpecData,
		);
		expect({ valid, errors }).toEqual({ valid: true, errors: undefined });
	});

	test("the same through a tool of an MCP server (#418)", async () => {
		const { Profiles, Work } = parts();
		const mcp = outputOf({
			name: "Tools",
			commands: [Work],
			pipe: [mcpTools({ name: "profiles", version: "1.0.0" })],
		}).build() as McpTools;
		const { id } = await Profiles.create(full);
		const [tool] = mcp.tools;
		expect(tool?.inputSchema.properties).toMatchObject({
			name: { type: "string" },
			bio: { type: ["string", "null"] },
		});
		const kept = await mcp.call("profiles_update", { id });
		expect(kept.isError).toBeUndefined();
		expect((await Profiles.findById(id))?.bio).toBe("Hello");
		const refused = await mcp.call("profiles_update", { id, name: null });
		expect(refused.isError).toBe(true);
		expect(refused.content[0]?.text).toContain("name");
		const cleared = await mcp.call("profiles_update", { id, bio: null });
		expect(cleared.isError).toBeUndefined();
		expect((await Profiles.findById(id))?.bio).toBeUndefined();
	});
});
