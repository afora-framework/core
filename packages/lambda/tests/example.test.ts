import { afterAll, expect, test } from "bun:test";
import { join } from "node:path";
import type { LambdaEvent } from "../src/index";

// The function of examples/lambda-deploy, the one the deploy template ships.
process.env.STAGE = "test";
const { handler } = await import("../../../examples/lambda-deploy/src/handler");
const { App } = await import("../../../examples/lambda-deploy/src/app");

afterAll(() => App.stop());

const fixture = async (path: string): Promise<LambdaEvent> =>
	Bun.file(join(import.meta.dir, "fixtures", `${path}.json`)).json();

test("the function of the deploy example answers each source (#332)", async () => {
	for (const source of ["apigw-v1", "apigw-v2", "function-url", "alb"]) {
		const where = await handler(await fixture(`${source}/where`), {
			awsRequestId: `id-${source}`,
		});
		expect(JSON.parse(where.body)).toEqual({
			awsRequestId: `id-${source}`,
			source,
			stage: "test",
		});
		const upload = await handler(await fixture(`${source}/upload`), {
			awsRequestId: "id",
		});
		expect(upload.statusCode).toBe(200);
	}
	expect(App.started).toBe(true);
});

test("RECORD_EVENTS=1 logs the event as one line of JSON (#332)", async () => {
	const log = console.log;
	const lines: unknown[] = [];
	console.log = (line: unknown) => lines.push(line);
	process.env.RECORD_EVENTS = "1";
	try {
		const event = await fixture("alb/where");
		await handler(event, { awsRequestId: "id" });
		expect(lines).toHaveLength(1);
		expect(JSON.parse(lines[0] as string)).toEqual(event);
	} finally {
		console.log = log;
		delete process.env.RECORD_EVENTS;
	}
});

test("RECORD_EVENTS=1 redacts credentials and cookies in the log (#332)", async () => {
	const log = console.log;
	const lines: string[] = [];
	console.log = (line: string) => lines.push(line);
	process.env.RECORD_EVENTS = "1";
	try {
		for (const path of ["apigw-v1/me", "function-url/me", "alb/me-multi"]) {
			const event = structuredClone(await fixture(path)) as Record<
				string,
				unknown
			>;
			const headers = event.headers as Record<string, string> | undefined;
			if (headers) headers.Authorization = "Bearer secret-token";
			const multi = event.multiValueHeaders as
				| Record<string, string[]>
				| undefined;
			if (multi) multi.Authorization = ["Bearer secret-token"];
			lines.length = 0;
			await handler(event as LambdaEvent, { awsRequestId: "id" });
			expect(lines).toHaveLength(1);
			const logged = lines[0] as string;
			expect(logged, path).not.toContain("secret-token");
			expect(logged, path).not.toContain("abc123");
			expect(logged, path).toContain("[redacted]");
		}
	} finally {
		console.log = log;
		delete process.env.RECORD_EVENTS;
	}
});
