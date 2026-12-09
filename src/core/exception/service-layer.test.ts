import { describe, expect, expectTypeOf, test } from "bun:test";
import {
	applicationOf,
	blueprintOf,
	ExceptionLayers,
	exceptionOf,
	inMemoryProvider,
	useCaseOf,
} from "../../index";
import { problemOf } from "../output/problem";
import { statusOf } from "../output/status";

/** `ExceptionLayers.Service`, read so that the file runs before the member exists. */
const Service = (ExceptionLayers as Record<string, string>)
	.Service as ExceptionLayers;

const SourceSkipped = exceptionOf({
	layer: Service,
	name: "SourceSkipped",
	message: "The source does not cover this query.",
});

const Empty = blueprintOf(() => ({}));

class Lookup extends useCaseOf({
	name: "Lookup",
	blueprint: Empty,
	response: Empty,
	errors: [SourceSkipped],
}) {
	override async execute(): Promise<Record<string, never>> {
		throw new SourceSkipped({ source: "geocoder" });
	}
}

describe("ExceptionLayers.Service (#187)", () => {
	test("is a layer of its own, valued service (#187)", () => {
		expect((ExceptionLayers as Record<string, string>).Service).toBe("service");
	});

	test("the set of layers stays closed: only afora's own, with Service added (#187)", () => {
		expect(Object.values<string>(ExceptionLayers).sort()).toEqual(
			[
				"schema",
				"property",
				"blueprint",
				"record",
				"entity",
				"use-case",
				"repository",
				"environment",
				"event",
				"command",
				"application",
				"output",
				"interface",
				"service",
			].sort(),
		);
	});

	test("an exception of the layer keeps it, and is not told apart as another layer (#187)", () => {
		expect(Service as string).toBe("service");
		const error = new SourceSkipped({ source: "geocoder" });
		expect(error.layer).toBe(Service);
		expect(error.passedThrough(ExceptionLayers.UseCase)).toBe(false);
		expect(error.passedThrough(ExceptionLayers.Output)).toBe(false);
	});

	test("passes through the use case layer after propagate, and keeps both layers (#187)", () => {
		expect(Service as string).toBe("service");
		const error = new SourceSkipped({ source: "geocoder" }).propagate({
			layer: ExceptionLayers.UseCase,
			source: "Lookup",
		});
		expect(error.passedThrough(Service)).toBe(true);
		expect(error.passedThrough(ExceptionLayers.UseCase)).toBe(true);
	});

	test("passes through a real use case run, still told apart from the use case (#187)", async () => {
		expect(Service as string).toBe("service");
		const app = applicationOf({
			name: "geo",
			useCases: { Lookup },
			exceptions: { SourceSkipped },
			provider: inMemoryProvider(),
		});
		const error = (await app.run(Lookup, {}).catch((caught) => caught)) as {
			passedThrough(layer: ExceptionLayers): boolean;
			name: string;
		};
		expect(error.name).toBe("SourceSkipped");
		expect(error.passedThrough(Service)).toBe(true);
		expect(error.passedThrough(ExceptionLayers.UseCase)).toBe(true);
	});

	test("statusOf answers 500, the statuses mapping, or 422 when declared in errors (#187)", () => {
		expect(Service as string).toBe("service");
		const error = new SourceSkipped({ source: "geocoder" });
		expect(statusOf(error)).toBe(500);
		expect(statusOf(error, undefined, { SourceSkipped: 502 })).toBe(502);
		expect(statusOf(error, { errors: [SourceSkipped] })).toBe(422);
	});

	test("problemOf carries layer: service (#187)", () => {
		const problem = problemOf(new SourceSkipped({ source: "geocoder" }), {
			status: 500,
		}) as { layer?: string };
		expect(problem.layer).toBe("service");
	});

	test("the type of a layer is closed: a string a package makes up is not one (#187)", () => {
		expectTypeOf<keyof typeof ExceptionLayers>().toEqualTypeOf<
			| "Schema"
			| "Property"
			| "Blueprint"
			| "Record"
			| "Entity"
			| "UseCase"
			| "Repository"
			| "Environment"
			| "Event"
			| "Command"
			| "Application"
			| "Output"
			| "Interface"
			| "Service"
		>();
		() => {
			exceptionOf({
				// @ts-expect-error a package cannot declare a layer of its own
				layer: "acme:payments",
				name: "Closed",
				message: "closed",
			});
		};
	});
});

describe("ExceptionLayers members as types (#187)", () => {
	test("a member is still a type of its own, as with the enum of 27.0 (#187)", () => {
		const layer: ExceptionLayers.Service = ExceptionLayers.Service;
		const held: { layer: ExceptionLayers.UseCase } = {
			layer: ExceptionLayers.UseCase,
		};
		expect([layer, held.layer] as string[]).toEqual(["service", "use-case"]);
	});
});
