import { optionalOf } from "../../core/blueprint/optional";
import type { BlueprintField } from "../../core/blueprint/types/blueprint.interface";
import { hasPlugin } from "../../core/record/plugin";
import { inspectRepository } from "../../core/repository/state";
import type { AnyRepository } from "../../core/repository/types/repository.interface";
import { isPlain } from "../../core/use-case/steps/references";
import type { UseCaseTargetInfo } from "../../core/use-case/types/plugin.interface";
import { StringProperty } from "../properties/primitives";
import type { Options } from "./shared";

/** `context.<key>`, naming the context key that holds a text of the request. */
const CONTEXT = /^context\.([A-Za-z_][A-Za-z0-9_]*)$/;
/** How long each text may be, in characters: the rest is left out. */
const LONGEST: Readonly<Record<string, number>> = { label: 200, address: 64 };

/** What the option `device` adds to a use case that opens a session. */
export interface SessionDevice {
	/** The context keys it reads, none of them required. */
	readonly context: Readonly<Record<string, BlueprintField>>;
	/** What the session keeps of the call. */
	readonly keep: (context: unknown) => Readonly<Record<string, string>>;
}

const NONE: SessionDevice = { context: {}, keep: () => ({}) };

/**
 * A text of the request as the session keeps it: anyone may send anything in
 * a header, so it has no control or invisible character and a limited length.
 */
function shortened(given: unknown, longest: number): string | undefined {
	if (typeof given !== "string") return undefined;
	const text = given
		.slice(0, longest * 8)
		.replace(/[\p{C}\u2028\u2029]+/gu, "")
		.trim();
	return [...text].slice(0, longest).join("").trim() || undefined;
}

/** The option `device: { label, address }`, checked. */
export function deviceOf(
	target: UseCaseTargetInfo,
	options: Options,
	sessions: AnyRepository | undefined,
): SessionDevice {
	const { device } = options;
	if (device === undefined) return NONE;
	const entries = isPlain(device) ? Object.entries(device) : [];
	const keys = entries.map(
		([key, path]) => [key, CONTEXT.exec(String(path))?.[1]] as const,
	);
	if (
		keys.length === 0 ||
		keys.some(([key, name]) => !Object.hasOwn(LONGEST, key) || !name)
	) {
		return target.unavailable(
			'the option device must be { label?, address? }, each "context.<key>": the context key that holds the user agent, or the address, of the caller',
		);
	}
	if (sessions === undefined) {
		return target.unavailable(
			"the option device is kept in the session: it needs the option sessions",
		);
	}
	const entity = inspectRepository(sessions)?.entity;
	if (!entity || !hasPlugin(entity, "sessionDevice")) {
		return target.unavailable(
			"the option device needs an entity of the sessions with the sessionDevice plugin (plugins: (ctx) => [ctx.session, ctx.sessionDevice]), which adds label and address",
		);
	}
	const tenant = target.scope?.context;
	if (keys.some(([, name]) => name === tenant)) {
		return target.unavailable(
			`the option device names "context.${tenant}", the tenant of the repository`,
		);
	}
	return {
		context: Object.fromEntries(
			keys.map(([, name]) => [name, optionalOf(StringProperty)]),
		),
		keep: (context) => {
			const given = (context ?? {}) as Readonly<Record<string, unknown>>;
			return Object.fromEntries(
				keys.flatMap(([key, name]) => {
					const text = shortened(given[name as string], LONGEST[key] as number);
					return text === undefined ? [] : [[key, text]];
				}),
			);
		},
	};
}
