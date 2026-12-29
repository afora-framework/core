/**
 * `afora models check`: reads the public list of models of OpenRouter and says
 * which ids a spec declares do not exist, and which lack tools or structured
 * output when the spec uses them. It runs on demand only, and sends no key.
 */
import { resolve } from "node:path";
import { loadSpec } from "@afora/codegen";
import { symbols } from "./ui/screens";
import { print, type Session } from "./ui/session";
import { safeText } from "./ui/theme";

const LIST = "https://openrouter.ai/api/v1/models";
const TIMEOUT_MS = 30_000;
/** The suffixes that change the routing of a model, and are not in the list. */
const ROUTING = /(:(nitro|floor|exacto|online))+$/;

type Problem = "unknown_model" | "no_tools" | "no_structured_output";

/** What is wrong with one declared id. */
interface Found {
	readonly service: string;
	readonly alias: string;
	readonly model: string;
	readonly problem: Problem;
}

const SAYS: Readonly<Record<Problem, string>> = {
	unknown_model: "does not exist",
	no_tools: "does not take tools",
	no_structured_output: "does not take structured output",
};

const isObject = (value: unknown): value is Record<string, unknown> =>
	typeof value === "object" && value !== null && !Array.isArray(value);

/** Every object within `value`, itself included. */
function* objectsOf(value: unknown): Generator<Record<string, unknown>> {
	if (typeof value !== "object" || value === null) return;
	if (isObject(value)) yield value;
	for (const item of Object.values(value)) yield* objectsOf(item);
}

/** One declared id, and what the specs ask of it. */
interface Declared {
	readonly service: string;
	readonly alias: string;
	readonly model: string;
	readonly tools: boolean;
	readonly structured: boolean;
}

/** The ids the `openRouterModel` services of `specs` declare. */
function declaredOf(specs: readonly unknown[]): Declared[] {
	const objects = [...specs.flatMap((spec) => [...objectsOf(spec)])];
	// The tools of an output go to a model the spec does not name.
	const sink = objects.some((object) => object.sink === "modelTools");
	// The formula "message" asks its alias of the service "model", with the
	// tools its option lists.
	const chatted = new Set(
		objects
			.filter(
				(object) =>
					object.use === "message" &&
					Array.isArray(object.tools) &&
					object.tools.length > 0,
			)
			.map((object) => object.model),
	);
	return specs.flatMap((spec) =>
		Object.entries((isObject(spec) && spec.services) || {}).flatMap(
			([service, given]) => {
				if (given?.use !== "openRouterModel") return [];
				/** Whether a step asks `alias` of this service for `key`. */
				const asks = (alias: string, key: "tools" | "output") =>
					objects.some((object) => {
						const [call] = Array.isArray(object.args) ? object.args : [];
						return (
							(object.service === `${service}.generate` ||
								object.service === `${service}.stream`) &&
							call?.model === alias &&
							call[key] !== undefined
						);
					});
				return Object.entries(given.options?.models ?? {}).flatMap(
					([alias, entry]) => {
						const { id, fallback } = (entry ?? {}) as Record<string, unknown>;
						return [id, ...(Array.isArray(fallback) ? fallback : [])]
							.filter((model) => typeof model === "string")
							.map((model) => ({
								service,
								alias,
								model,
								tools:
									sink ||
									(service === "model" && chatted.has(alias)) ||
									asks(alias, "tools"),
								structured: asks(alias, "output"),
							}));
					},
				);
			},
		),
	);
}

/** One model of the list, as far as it is read. */
interface Listed {
	readonly id: string;
	readonly canonical_slug?: unknown;
	readonly supported_parameters?: readonly string[];
}

const isListed = (value: unknown): value is Listed =>
	isObject(value) &&
	typeof value.id === "string" &&
	(value.supported_parameters == null ||
		Array.isArray(value.supported_parameters));

/**
 * The parameters each listed model takes, by its id and its canonical slug. A
 * variant such as `:free` shares the slug of its base, and does not take it.
 */
async function listOf(): Promise<Map<string, readonly string[]>> {
	const response = await fetch(LIST, {
		signal: AbortSignal.timeout(TIMEOUT_MS),
	});
	if (!response.ok) throw new Error(`status ${response.status}`);
	const body: unknown = await response.json();
	const data = isObject(body) ? body.data : undefined;
	if (!Array.isArray(data) || !data.every(isListed)) {
		throw new Error("the answer is not a list of models");
	}
	const models = new Map(
		data.map((model) => [model.id, model.supported_parameters ?? []]),
	);
	for (const { id, canonical_slug, supported_parameters } of data) {
		if (
			typeof canonical_slug === "string" &&
			!id.includes(":") &&
			!models.has(canonical_slug)
		) {
			models.set(canonical_slug, supported_parameters ?? []);
		}
	}
	return models;
}

function problemsOf(
	{ service, alias, model, tools, structured }: Declared,
	models: ReadonlyMap<string, readonly string[]>,
): Found[] {
	const takes = models.get(model) ?? models.get(model.replace(ROUTING, ""));
	const found = (problem: Problem) => ({ service, alias, model, problem });
	if (!takes) return [found("unknown_model")];
	return [
		...(tools && !takes.includes("tools") ? [found("no_tools")] : []),
		...(structured && !takes.includes("structured_outputs")
			? [found("no_structured_output")]
			: []),
	];
}

/**
 * Runs `afora models check` with `forward` (`models check [file]`, as `parse`
 * gives it) in the session `s`; gives the exit code: `0` when every declared id
 * is fit, `1` on a problem, or when the spec or the list could not be read.
 */
export async function modelsCheck(
	s: Session,
	forward: readonly string[],
): Promise<number> {
	const { mode } = s.display;
	const file = forward[2] ?? "afora.json";
	const report = (
		code: number,
		fields: Record<string, unknown>,
		lines: readonly string[],
	): number => {
		if (mode === "json") {
			s.io.out(
				`${JSON.stringify({ command: "models", ok: code === 0, exitCode: code, ...fields }, null, 2)}\n`,
			);
		} else if (mode === "plain") {
			(code === 0 ? s.io.out : s.io.err)(
				`${lines.map((line) => safeText(line)).join("\n")}\n`,
			);
		} else {
			const paint = code === 0 ? s.paint : s.errPaint;
			const mark = symbols(paint)[code === 0 ? "ok" : "bad"];
			print(
				s,
				lines.map((line) => `${mark} ${paint.role("ink", safeText(line))}`),
				code === 0 ? "out" : "err",
			);
		}
		return code;
	};
	const stop = (error: string) => report(1, { file, error }, [error]);
	const reason = (error: unknown) =>
		error instanceof Error ? error.message : String(error);

	let declared: Declared[];
	try {
		const { spec, extended } = await loadSpec(resolve(s.io.cwd, file));
		declared = declaredOf([spec, ...Object.values(extended)]);
	} catch (error) {
		return stop(reason(error));
	}
	if (declared.length === 0) {
		return report(0, { file, checked: 0, problems: [] }, [
			`${file} declares no model of openRouterModel: nothing to check.`,
		]);
	}
	let models: ReadonlyMap<string, readonly string[]>;
	try {
		models = await listOf();
	} catch (error) {
		return stop(`Could not read the list of models: ${reason(error)}.`);
	}
	const problems = declared.flatMap((entry) => problemsOf(entry, models));
	const checked = new Set(declared.map(({ model }) => model)).size;
	return report(
		problems.length === 0 ? 0 : 1,
		{ file, checked, problems },
		problems.length === 0
			? [`${checked} model ids of ${file} are listed and fit.`]
			: problems.map(
					({ service, alias, model, problem }) =>
						`services.${service}: the model "${model}" of "${alias}" ${SAYS[problem]}.`,
				),
	);
}
