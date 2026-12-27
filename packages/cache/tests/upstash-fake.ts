/**
 * A local server of the REST shape of Upstash Redis: a command as a JSON
 * array in the body of a POST, a bearer token, `{ result }` or `{ error }`
 * back. It was written for these tests, not recorded from Upstash.
 */
export function upstashFake(
	token: string,
	run: (command: string[]) => unknown,
) {
	const commands: string[][] = [];
	const server = Bun.serve({
		port: 0,
		hostname: "127.0.0.1",
		async fetch(request) {
			if (request.headers.get("authorization") !== `Bearer ${token}`) {
				return Response.json({ error: "Unauthorized" }, { status: 401 });
			}
			const command = (await request.json()) as string[];
			commands.push(command);
			try {
				return Response.json({ result: await run(command) });
			} catch (error) {
				return Response.json(
					{ error: (error as Error).message },
					{ status: 400 },
				);
			}
		},
	});
	return { url: server.url.href, commands, stop: () => server.stop(true) };
}
