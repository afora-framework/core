import { describe, expect, test } from "bun:test";
import {
	applicationOf,
	blueprintOf,
	commandOf,
	type ITracer,
	memoryTracer,
	type ServiceScope,
	serviceOf,
	useCaseOf,
} from "../../index";

const Probe = serviceOf<() => Promise<void>>("probe");
const Empty = blueprintOf((ctx) => ({ n: ctx.number }));

function run(
	trace: ITracer | undefined,
	work: (scope: ServiceScope) => void,
	how: "ok" | "throw" = "ok",
) {
	const seen: ServiceScope[] = [];
	class Inner extends useCaseOf({
		name: "Inner",
		blueprint: Empty,
		response: Empty,
		dependencies: { probe: Probe },
	}) {
		override async execute() {
			await this.dependencies.probe();
			return this.input;
		}
	}
	class Outer extends useCaseOf({
		name: "Outer",
		blueprint: Empty,
		response: Empty,
		dependencies: { probe: Probe, inner: Inner },
	}) {
		override async execute() {
			await this.dependencies.inner(this.input);
			await this.dependencies.probe();
			if (how === "throw") throw new Error("MARKED-SECRET");
			return this.input;
		}
	}
	const Calls = commandOf({ name: "Calls", useCases: { outer: Outer } });
	const app = applicationOf({
		name: "calls",
		useCases: { Outer, Inner },
		commands: { Calls },
		...(trace ? { trace } : {}),
		services: {
			probe: (scope) => {
				seen.push(scope);
				return async () => work(scope);
			},
		},
	});
	return { done: app.commands.Calls.run("outer", { n: 1 }), seen };
}

describe("startSpan of a service (#370)", () => {
	test("is absent when nothing traces (#370)", async () => {
		const { done, seen } = run(undefined, () => {});
		await done;
		expect(seen[0]?.startSpan).toBeUndefined();
	});

	test("makes a child of the span of the call, ended once, with scalars only (#370)", async () => {
		const trace = memoryTracer();
		const { done } = run(trace, (scope) => {
			const span = scope.startSpan?.("work", {
				kept: "a",
				list: ["b"],
				object: { c: 1 },
				nothing: undefined,
			} as never);
			span?.end({ count: 2, ok: true, dropped: [1] } as never);
			span?.end({ count: 3 });
			span?.fail(new Error("late"));
		});
		await done;
		const spans = trace.spans.filter((span) => span.name === "work");
		expect(spans).toHaveLength(2);
		// The value of a service is made once per call: its spans are children of
		// the use case that asked for it first.
		expect(spans.map((span) => span.parent?.name)).toEqual([
			"use-case Outer",
			"use-case Outer",
		]);
		expect(spans[0]?.status).toBe("ok");
		expect(spans[0]?.attributes).toEqual({
			kept: "a",
			count: 2,
			ok: true,
			"afora.outcome": "ok",
		});
	});

	test.each(["ok", "throw"] as const)(
		"a span left open ends with the outermost use case (%s) (#370)",
		async (how) => {
			const trace = memoryTracer();
			const statuses: unknown[] = [];
			const { done } = run(
				trace,
				(scope) => {
					statuses.push(
						trace.spans.find((span) => span.name === "forgotten")?.status,
					);
					scope.startSpan?.("forgotten");
				},
				how,
			);
			await done.catch(() => {});
			const spans = trace.spans.filter((span) => span.name === "forgotten");
			// The one of the inner use case is still open when the outer one goes on.
			expect(statuses).toEqual([undefined, undefined]);
			expect(spans.map((span) => span.status)).toEqual(["ok", "ok"]);
		},
	);

	test("fail keeps the name of the error, never its message (#370)", async () => {
		const trace = memoryTracer();
		const { done } = run(trace, (scope) => {
			scope.startSpan?.("work").fail(new Error("MARKED-SECRET"));
		});
		await done;
		const span = trace.spans.find((one) => one.name === "work");
		expect(span?.status).toBe("error");
		expect(span?.attributes["afora.exception.name"]).toBe("UnexpectedError");
		expect(JSON.stringify(span?.attributes)).not.toContain("MARKED-SECRET");
	});

	test("never throws into the service (#370)", async () => {
		const broken: ITracer = {
			startSpan: (name) => {
				if (name === "no-start") throw new Error("down");
				return {
					end: () => {
						throw new Error("down");
					},
				};
			},
		};
		let reached = 0;
		const { done } = run(broken, (scope) => {
			scope.startSpan?.("no-start").end();
			scope.startSpan?.("no-end").fail(new Error("x"));
			scope.startSpan?.("forgotten", {
				get bad(): string {
					throw new Error("getter");
				},
			});
			reached++;
		});
		await done;
		expect(reached).toBe(2);
	});
});
