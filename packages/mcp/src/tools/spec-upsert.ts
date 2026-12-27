import { InvalidPatch, patchSpec, type Spec } from "@afora/codegen";
import { ToolError } from "../extract";
import { type Project, targetSpec } from "../spec-file";
import { collisionsOf, compileInProject, lostBy } from "./from-contract";
import {
	checkGenerate,
	GENERATE_INPUT,
	saveIfValid,
	withGeneration,
} from "./save";
import {
	COLLECTION_OF,
	currentSpec,
	type Json,
	KINDS,
	type Kind,
	kindOf,
	nameOf,
	SPEC_PATH_DESCRIPTION,
	type ToolDefinition,
} from "./shared";

/** One declaration to add or replace. */
interface Upsert {
	readonly kind: Kind;
	readonly name: string;
	readonly declaration: Json;
}

const isObject = (value: unknown): value is Json =>
	typeof value === "object" && value !== null && !Array.isArray(value);

/** `{ kind, name, declaration }`, checked. */
function upsertOf(value: Json): Upsert {
	const kind = kindOf(value.kind);
	const name = nameOf(value.name);
	if (!isObject(value.declaration)) {
		throw new ToolError("`declaration` must be a JSON object.");
	}
	return { kind, name, declaration: value.declaration };
}

/** The `upserts` that go with a draft. */
function upsertsOf(value: unknown): readonly Upsert[] {
	if (value === undefined) return [];
	if (!Array.isArray(value) || !value.every(isObject)) {
		throw new ToolError(
			"`upserts` must be a list of { kind, name, declaration }.",
		);
	}
	return value.map(upsertOf);
}

/** The `answers` to the questions of a draft. */
function answersOf(value: unknown): Readonly<Record<string, string>> {
	if (value === undefined) return {};
	if (
		!isObject(value) ||
		!Object.values(value).every((answer) => typeof answer === "string")
	) {
		throw new ToolError(
			'`answers` must give the letter of an option for each question, as in { "q1": "a" }.',
		);
	}
	return value as Record<string, string>;
}

/** The names in `replace`: the declarations of the project a draft may replace. */
function namesOf(value: unknown): readonly string[] {
	if (value === undefined) return [];
	if (
		!Array.isArray(value) ||
		!value.every((name) => typeof name === "string")
	) {
		throw new ToolError(
			'`replace` must list the names of the declarations a draft may replace, as in ["Book"].',
		);
	}
	return value;
}

/** The declarations of a collection of `spec`. */
const collectionIn = (spec: Json, key: string): Json =>
	isObject(spec[key]) ? (spec[key] as Json) : {};

/** `spec` with `upserts` in place. */
function withUpserts(spec: Json, upserts: readonly Upsert[]): Json {
	let next = spec;
	for (const { kind, name, declaration } of upserts) {
		const key = COLLECTION_OF[kind];
		next = {
			...next,
			[key]: { ...collectionIn(next, key), [name]: declaration },
		};
	}
	return next;
}

const FROM_APP = {
	note: "There was no afora.json: started from the spec extracted from the application.",
};

/** Writes a draft of afora_from_contract, with the answers it needs, into the spec of the project. */
async function writeDraft(args: Json, project: Project): Promise<unknown> {
	const { draft: id } = args;
	for (const key of ["kind", "name", "declaration"]) {
		if (args[key] !== undefined) {
			throw new ToolError(
				`With \`draft\`, a declaration goes in \`upserts\`, not in \`${key}\`.`,
			);
		}
	}
	const draft = typeof id === "string" ? project.drafts?.get(id) : undefined;
	if (draft === undefined) {
		throw new ToolError(
			"This server has no such draft: it keeps the last 8, in memory, until it stops. Call afora_from_contract with the contract again.",
		);
	}
	const answers = answersOf(args.answers);
	const upserts = upsertsOf(args.upserts);
	const file = await targetSpec(project, args.spec);
	const { spec, source } = await currentSpec(project, file);
	const replace = namesOf(args.replace);
	const { compiled } = await compileInProject(
		project,
		spec,
		draft.contract,
		answers,
		draft.options,
	);
	const { questions, unanswered, unknown, resend, left } = compiled;
	if (compiled.spec === undefined) {
		return {
			written: false,
			...(unanswered.length > 0
				? { questions: questions.filter((q) => unanswered.includes(q.id)) }
				: {}),
			...(unknown.length > 0 ? { unknown } : {}),
			...(left.length > 0 ? { left } : {}),
			hint: [
				"Nothing was written.",
				...(unanswered.length > 0
					? [
							"Give an answer to each of `questions`: no one is assumed, as each decides a guarantee.",
						]
					: []),
				...(unknown.length > 0
					? ["`unknown` are answers to no question, or with no such option."]
					: []),
				...(resend.length > 0
					? [`Call afora_from_contract again with ${resend.join("; ")}.`]
					: []),
				...(unanswered.length + unknown.length + resend.length === 0
					? [
							"No route compiled: say what `left` asks in the contract, or write the declarations with `kind`, `name` and `declaration`.",
						]
					: []),
			].join(" "),
		};
	}

	const before = spec as unknown as Json;
	// A declaration of the project is replaced only when the call names it.
	// The upserts follow the same rule as the draft they go over.
	const replacing: Record<string, string[]> = {
		...collisionsOf(before, compiled.spec),
	};
	for (const { kind, name, declaration } of upserts) {
		const held = collectionIn(before, COLLECTION_OF[kind]);
		if (Object.hasOwn(held, name)) {
			replacing[name] = lostBy(held[name], declaration);
		}
	}
	const collisions = Object.fromEntries(
		Object.entries(replacing).filter(([name]) => !replace.includes(name)),
	);
	if (Object.keys(collisions).length > 0) {
		return {
			written: false,
			collisions,
			hint: `Nothing was written: the draft replaces declarations of the project, and each would lose what \`collisions\` lists. Name in \`replace\` those it may replace, as in "replace": ${JSON.stringify(Object.keys(collisions))}; to keep one, rename it in the contract or write it in \`upserts\`.`,
		};
	}
	let next: Json = { ...before };
	const assumptions = compiled.assumptions.filter(
		(line) => !draft.told.has(line),
	);
	if (before.provider === undefined) {
		next.provider = "inMemory";
		assumptions.push(
			"`provider` is inMemory, as the spec had none: what it keeps is gone when the process stops.",
		);
	}
	// What the project had and the call replaces, by the draft or by an upsert.
	const replaced = Object.keys(replacing);
	for (const [key, declarations] of Object.entries(compiled.spec)) {
		next[key] = { ...collectionIn(before, key), ...declarations };
	}
	// An output the project has keeps how it serves; only the access is added.
	const api = collectionIn(before, "outputs").Api;
	if (isObject(api)) {
		const access = isObject(api.access) ? api.access : {};
		next.outputs = {
			...collectionIn(before, "outputs"),
			Api: { ...api, access: { ...access, required: true } },
		};
		assumptions.push(
			"The output Api was there: it keeps its pipe, with its base path and its auth, and now requires an access.",
		);
	}
	next = withUpserts(next, upserts);
	const saved = await saveIfValid(
		project,
		file,
		next as unknown as Spec,
		{
			action: "added",
			...(replaced.length > 0 ? { replaced } : {}),
			...(assumptions.length > 0 ? { assumptions } : {}),
			...(left.length > 0 ? { left } : {}),
			...(source === "app" ? FROM_APP : {}),
		},
		{ before: spec, dry: args.dry === true },
	);
	return withGeneration(project, file, saved, args.generate);
}

/** The lines in `accept`. */
function acceptOf(value: unknown): readonly string[] {
	if (value === undefined) return [];
	if (
		!Array.isArray(value) ||
		!value.every((line) => typeof line === "string")
	) {
		throw new ToolError(
			"`accept` must list the lines of `guarantees.lost` that the change may drop.",
		);
	}
	return value;
}

/** The patch: some clients send a value with no type in the schema as its JSON. */
function opsOf(value: unknown): unknown {
	if (typeof value !== "string") return value;
	try {
		return JSON.parse(value);
	} catch {
		return value;
	}
}

/** Writes the spec after a patch, unless it drops a guarantee the call does not name. */
async function writePatch(args: Json, project: Project): Promise<unknown> {
	for (const key of ["kind", "name", "declaration", "draft"]) {
		if (args[key] !== undefined) {
			throw new ToolError(`\`ops\` goes without \`${key}\`.`);
		}
	}
	const accept = acceptOf(args.accept);
	const file = await targetSpec(project, args.spec);
	const { spec, source } = await currentSpec(project, file);
	let next: Spec;
	try {
		next = patchSpec(spec, opsOf(args.ops));
	} catch (error) {
		if (error instanceof InvalidPatch) throw new ToolError(error.message);
		throw error;
	}
	const saved = await saveIfValid(
		project,
		file,
		next,
		{ action: "patched", ...(source === "app" ? FROM_APP : {}) },
		{ before: spec, accept, dry: args.dry === true },
	);
	return withGeneration(project, file, saved, args.generate);
}

export const aforaSpecUpsertTool: ToolDefinition = {
	name: "afora_spec_upsert",
	description:
		"Changes afora.json with `ops`, adds or replaces ONE declaration (creating the file if needed), or writes the `draft` of afora_from_contract, only if the whole spec is valid, else returns the issues. Declare what a declaration references first. The shape of `declaration`: afora_schema.",
	inputSchema: {
		type: "object",
		properties: {
			kind: {
				type: "string",
				enum: [...KINDS],
				description: "Which collection the declaration belongs to.",
			},
			name: {
				type: "string",
				pattern: "^[A-Z][A-Za-z0-9]*$",
				description: "PascalCase name, unique across all kinds.",
			},
			declaration: {
				description:
					"The declaration, as JSON. Its shape: afora_schema with this `kind`.",
				type: "object",
			},
			ops: {
				description: "A JSON Patch ([{ op, path, value }]) or a merge patch.",
			},
			accept: {
				type: "array",
				items: { type: "string" },
				description: "With `ops`: the lines of `guarantees.lost` meant.",
			},
			draft: {
				type: "string",
				description: "Its id, in place of the three above.",
			},
			answers: {
				type: "object",
				description: '{ "q1": "a" }',
			},
			replace: {
				type: "array",
				items: { type: "string" },
				description: "Of the draft: what it may replace.",
			},
			upserts: {
				type: "array",
				items: { type: "object" },
				description: "Over the draft: { kind, name, declaration }.",
			},
			spec: { type: "string", description: SPEC_PATH_DESCRIPTION },
			dry: { type: "boolean", description: "Answer only, write nothing." },
			generate: GENERATE_INPUT,
		},
		additionalProperties: false,
	},
	readOnly: false,
	async handle(args, project) {
		checkGenerate(args.generate);
		if (args.dry !== undefined && typeof args.dry !== "boolean") {
			throw new ToolError("`dry` must be a boolean.");
		}
		if (args.draft === undefined) {
			for (const key of ["answers", "upserts", "replace"]) {
				if (args[key] !== undefined) {
					throw new ToolError(`\`${key}\` goes with a \`draft\`.`);
				}
			}
		}
		if (args.ops !== undefined) return writePatch(args, project);
		if (args.accept !== undefined) {
			throw new ToolError("`accept` goes with `ops`.");
		}
		if (args.draft !== undefined) return writeDraft(args, project);
		const upsert = upsertOf(args);
		const { kind, name } = upsert;
		const file = await targetSpec(project, args.spec);
		const { spec, source } = await currentSpec(project, file);
		const existing = collectionIn(spec as unknown as Json, COLLECTION_OF[kind]);
		const next = withUpserts(spec as unknown as Json, [upsert]);
		const saved = await saveIfValid(
			project,
			file,
			next as unknown as Spec,
			{
				action: Object.hasOwn(existing, name) ? "replaced" : "added",
				kind,
				name,
				...(source === "app" ? FROM_APP : {}),
			},
			{ before: spec, dry: args.dry === true },
		);
		return withGeneration(project, file, saved, args.generate);
	},
};
