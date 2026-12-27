import { sensitivePathOf } from "../record/sensitive";
import { liveDeclarationOf } from "./live";
import type { LiveDeclaration } from "./types/live.interface";

/**
 * `liveDeclarationOf` for what a server runs, which also refuses a sensitive
 * input. Apart from it, so that a client that declares a contract does not
 * load what tells a sensitive key. @internal
 */
export function liveInputOf(
	live: unknown,
	useCase: Parameters<typeof liveDeclarationOf>[1],
): LiveDeclaration | string {
	const declared = liveDeclarationOf(live, useCase);
	if (typeof declared === "string") return declared;
	const secret = Object.keys(useCase.blueprint.properties).find(
		(key) => sensitivePathOf(useCase.blueprint, [key]) !== undefined,
	);
	return secret === undefined
		? declared
		: `live sends the input in the URL of a stream, and "${secret}" is sensitive.`;
}
