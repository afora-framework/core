import type { TraceAttributes } from "../../tracing/tracing";
import type { Step } from "./actions";
import { isStepOf } from "./kind";
import type { StepPosition } from "./list";

const KINDS = [
	"patch",
	"patchMany",
	"incrementMany",
	"deleteMany",
	"find",
	"ensure",
	"build",
	"change",
	"invoke",
	"create",
	"update",
	"delete",
	"restore",
	"increment",
	"call",
	"service",
	"enqueue",
	"run",
	"cases",
	"each",
	"try",
	"return",
];

/** What a step that binds no name is known by: what it names in its declaration, never a value. */
function targetOf(step: Step, kind: string): string {
	const target = step[kind];
	switch (kind) {
		case "ensure":
			return (step.error as { readonly name: string }).name;
		case "build":
			return (target as { readonly name: string }).name;
		case "change":
			return `${String(target)}.${Array.isArray(step.keys) ? step.keys.join(",") : String(step.key)}`;
		case "invoke":
			return `${String(target)}.${String(step.method)}`;
		default:
			return String(target);
	}
}

/** The name and the attributes of the span of the step at `position`: only what the use case declares. */
export function spanOfStep(
	step: Step,
	position: StepPosition,
	useCaseName: string,
): readonly [name: string, attributes: TraceAttributes] {
	const kind = KINDS.find((name) => isStepOf(step, name)) ?? "step";
	const label =
		typeof step.as === "string"
			? step.as
			: kind === "return" || kind === "try"
				? undefined
				: targetOf(step, kind);
	return [
		label === undefined ? `step ${kind}` : `step ${label} (${kind})`,
		{
			...(label === undefined ? {} : { "afora.step": label }),
			"afora.step.kind": kind,
			"afora.step.position": position.join("/"),
			"afora.use_case": useCaseName,
		},
	];
}
