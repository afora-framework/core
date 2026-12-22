import { probeProject } from "../probe";
import type { ToolDefinition } from "./shared";

/** The most findings told in one answer. */
const TOLD = 20;

export const aforaProbeTool: ToolDefinition = {
	name: "afora_probe",
	description:
		"Runs the application of afora.json in memory and calls each HTTP operation: access, owners, input, 409s, masked values, limits under concurrency. Returns only what fails, and what it could not check.",
	inputSchema: { type: "object", properties: {}, additionalProperties: false },
	// It changes nothing, but it runs code: a client asks before it does.
	readOnly: false,
	handle: async (_, project) => {
		const { failed, ran, skipped } = await probeProject(project);
		return {
			// What was not checked is not said to hold.
			...(failed.length === 0 && skipped.length > 0
				? { partial: true }
				: { ok: failed.length === 0 }),
			checks: Object.values(ran).reduce((sum, count) => sum + count, 0),
			...(failed.length > 0 ? { failed: failed.slice(0, TOLD) } : {}),
			...(failed.length > TOLD ? { more: failed.length - TOLD } : {}),
			...(skipped.length > 0 ? { skipped } : {}),
		};
	},
};
