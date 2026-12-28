import { describe, expect, test } from "bun:test";
import {
	applicationOf,
	blueprintOf,
	commandOf,
	openapi,
	outputOf,
	useCaseOf,
} from "../../index";

const Item = blueprintOf((ctx) => ({ title: ctx.text }));

const declare = (cache?: string) =>
	class Read extends useCaseOf({
		name: "Read",
		blueprint: Item,
		response: Item,
		route: { method: "get", path: "/read", ...(cache && { cache }) } as never,
	}) {
		override async execute() {
			return { title: this.input.title };
		}
	};

describe("route.cache", () => {
	test('takes "no-store" alone (#657)', () => {
		expect(() => declare("no-store")).not.toThrow();
		expect(() => declare("max-age=60")).toThrow('route.cache to be "no-store"');
	});

	test("is said in the OpenAPI document, on the success (#657)", () => {
		const Read = declare("no-store");
		const Desk = commandOf({ name: "Desk", useCases: { read: Read } });
		const App = applicationOf({
			name: "desk",
			commands: { Desk },
			outputs: {
				Docs: outputOf({
					name: "Docs",
					commands: [Desk],
					pipe: [openapi({ info: { title: "Desk", version: "1" } })],
				}),
			},
		});
		const { paths } = App.outputs.Docs.build() as never as {
			paths: Record<
				string,
				{ get: { responses: Record<string, { headers?: object }> } }
			>;
		};
		const { responses } = (paths["/read"] as (typeof paths)[string]).get;
		expect(Object.keys(responses["200"]?.headers ?? {})).toContain(
			"cache-control",
		);
	});
});
