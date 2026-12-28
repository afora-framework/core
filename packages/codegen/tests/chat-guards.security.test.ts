import { describe, expect, test } from "bun:test";
import { formulas } from "../../ai/src/chat";
import { validateSpec } from "../src";

/** A chat, with `conversation` listed as `entry` and the threads served as `resource`. */
const spec = (entry: unknown, resource: object) => ({
	version: 1,
	name: "chat",
	provider: "inMemory",
	services: { model: { import: "../model.ts#model" } },
	entities: {
		Thread: { fields: {}, formulas: [entry] },
		Message: {
			fields: { thread: "Thread" },
			formulas: [{ use: "message", model: "fast" }],
		},
	},
	repositories: {
		Threads: {
			entity: "Thread",
			actions: [
				"findById",
				"findMany",
				"findCursor",
				"create",
				"delete",
				"patchMany",
				"deleteMany",
			],
		},
		Messages: {
			entity: "Message",
			actions: ["findMany", "findCursor", "create", "deleteMany"],
			relations: ["Threads"],
		},
	},
	commands: {
		Chat: { resources: { Messages: { path: "/threads", actions: [] } } },
		Rooms: { resources: { Threads: resource } },
	},
});

const messagesOf = (given: object) =>
	JSON.stringify(validateSpec(given as never, {}, { formulas }));

describe("a chat in afora.json", () => {
	test("a served delete of a thread says to serve threadDelete (#676)", () => {
		const told = messagesOf(
			spec("conversation", { path: "/t", actions: ["delete"] }),
		);
		expect(told).toContain("threadDelete");
		expect(told).not.toContain("has no option");
	});

	test("conversation without delete is refused (#676)", () => {
		const told = messagesOf(
			spec(
				{ use: "conversation", without: ["delete"] },
				{ path: "/t", actions: ["delete"] },
			),
		);
		expect(told).toContain("cannot leave out");
	});
});
