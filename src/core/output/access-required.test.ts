import { describe, expect, test } from "bun:test";
import {
	applicationOf,
	blueprintOf,
	commandOf,
	InvalidOutputStage,
	outputOf,
	useCaseOf,
} from "../../index";
import { servedOutputOf } from "./output";
import { sinkOf, transformOf } from "./stage";

const Input = blueprintOf((ctx) => ({ note: ctx.string }));
const make = (name: string, access?: object) =>
	class extends useCaseOf({
		name,
		blueprint: Input,
		response: Input,
		...(access === undefined ? {} : { access }),
	} as never) {
		override async execute() {
			return { note: "x" };
		}
	};

const Notes = commandOf({
	name: "Notes",
	useCases: {
		open: make("Open"),
		anyone: make("Anyone", { public: true }),
		scoped: make("Scoped", { scopes: ["notes:read"] }),
		other: make("Other"),
	},
} as never);
const Declared = commandOf({
	name: "Declared",
	useCases: {
		anyone: make("Anyone2", { public: true }),
		scoped: make("Scoped2", { scopes: ["notes:read"] }),
	},
} as never);
const required = { required: true } as const;
const dropOpen = transformOf({
	name: "dropOpen",
	apply: (operation) => (operation.access === undefined ? null : operation),
});
const addOpen = transformOf({
	name: "addOpen",
	apply: (operation) => {
		const { access: _, ...open } = operation;
		return open as typeof operation;
	},
});
const idsSink = sinkOf({
	name: "ids",
	build: (ops) => ops.map((op) => op.id),
});

describe("access.required (#270)", () => {
	test("throws naming every undeclared operation, and says public means anyone", () => {
		let error: InstanceType<typeof InvalidOutputStage> | undefined;
		try {
			outputOf({ name: "Api", commands: [Notes], access: required });
		} catch (caught) {
			error = caught as InstanceType<typeof InvalidOutputStage>;
		}
		expect(error).toBeInstanceOf(InvalidOutputStage);
		const reason = JSON.stringify(error?.details);
		expect(reason).toContain("Notes.open");
		expect(reason).toContain("Notes.other");
		expect(reason).not.toContain("Notes.anyone");
		expect(reason).not.toContain("Notes.scoped");
		expect(reason).toContain("public: true");
	});

	test("public and scoped operations pass, and the setting shows on the output (#270)", () => {
		const api = outputOf({
			name: "Api",
			commands: [Declared],
			access: required,
		});
		expect(api.access).toEqual({ required: true });
		expect(api.operations).toHaveLength(2);
	});

	test("the default does not change (#270)", () => {
		const api = outputOf({ name: "Api", commands: [Notes] });
		expect(api.access).toBeUndefined();
		expect(
			outputOf({ name: "Api", commands: [Notes], access: { required: false } })
				.access,
		).toBeUndefined();
	});

	test("an operation a transform removes does not count (#270)", () => {
		const api = outputOf({
			name: "Api",
			commands: [Notes],
			access: required,
			pipe: [dropOpen()],
		});
		expect(api.operations.map(({ id }) => id)).toEqual([
			"Notes.anyone",
			"Notes.scoped",
		]);
	});

	test("an operation a transform leaves or adds without access counts (#270)", () => {
		expect(() =>
			outputOf({
				name: "Api",
				commands: [Declared],
				access: required,
				pipe: [addOpen()],
			}),
		).toThrow(InvalidOutputStage);
	});

	test("pipe on a declared output keeps the requirement, with or without a sink (#270)", () => {
		const api = outputOf({
			name: "Api",
			commands: [Declared],
			access: required,
		});
		expect(() => api.pipe(addOpen())).toThrow(InvalidOutputStage);
		expect(() => api.pipe(addOpen(), idsSink())).toThrow(InvalidOutputStage);
		const next = api.pipe(dropOpen());
		expect(next.access).toEqual({ required: true });
		expect(api.pipe(idsSink())).toEqual(["Declared.anyone", "Declared.scoped"]);
	});

	test("an output served again by an application keeps it (#270)", () => {
		const api = outputOf({
			name: "Api",
			commands: [Declared],
			access: required,
		});
		expect(servedOutputOf(api, {}).access).toEqual({ required: true });
	});

	test("rejects a setting that is not a boolean (#270)", () => {
		expect(() =>
			outputOf({
				name: "Api",
				commands: [Declared],
				access: { required: "yes" as never },
			}),
		).toThrow(InvalidOutputStage);
	});

	test("an application that serves it shows it in describe() (#270)", () => {
		const api = outputOf({
			name: "Api",
			commands: [Declared],
			access: required,
		});
		const app = applicationOf({
			name: "app",
			commands: { Declared },
			outputs: { Api: api },
		} as never);
		expect(
			(
				app as unknown as { describe(): { outputs: Record<string, unknown> } }
			).describe().outputs.Api,
		).toMatchObject({ access: { required: true } });
	});
});
