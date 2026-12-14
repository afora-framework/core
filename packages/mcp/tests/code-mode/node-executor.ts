/**
 * An executor written for the tests, over Node: each execution is a Node
 * process (`node-sandbox.mjs`) started with the permission model (no file
 * read but its own script, no child process, no worker), no code from
 * strings, and a heap of `memoryBytes`; the code runs in a `vm` context
 * holding only the allowed globals. The second implementation the kit
 * `executorContract` runs against, and the only one that shows the busy
 * loop and memory cases locally.
 */
import { join } from "node:path";
import {
	type BindingOutcome,
	CODE_MODE_GLOBALS,
	type Executor,
	type ExecutorOutcome,
} from "../../src/code-mode";

const SANDBOX = join(import.meta.dir, "node-sandbox.mjs");

const problem = (
	kind: "time" | "memory" | "calls" | "result" | "error",
	message: string,
): ExecutorOutcome => ({ ok: false, problem: { kind, message } });

export function nodeExecutor(): Executor {
	const node = Bun.which("node");
	if (!node)
		throw new Error("The Node executor of the tests needs node on PATH.");
	return {
		async run({ code, bindings, limits, signal }) {
			const child = Bun.spawn(
				[
					node,
					"--permission",
					`--allow-fs-read=${SANDBOX}`,
					"--disallow-code-generation-from-strings",
					`--max-old-space-size=${Math.max(16, Math.ceil(limits.memoryBytes / 1024 / 1024))}`,
					SANDBOX,
				],
				{ stdin: "pipe", stdout: "pipe", stderr: "pipe" },
			);
			let settled = false;
			let calls = 0;
			let exceeded = false;
			const send = (message: unknown) => {
				if (settled) return;
				child.stdin.write(`${JSON.stringify(message)}\n`);
				child.stdin.flush();
			};
			const answer = async (
				name: string,
				input: string | undefined,
			): Promise<BindingOutcome> => {
				calls += 1;
				if (calls > limits.calls) {
					exceeded = true;
					return {
						ok: false,
						problem: { title: "CallLimitExceeded", status: 429 },
					};
				}
				const binding = Object.hasOwn(bindings, name)
					? bindings[name]
					: undefined;
				if (!binding || input === undefined) {
					return { ok: false, problem: { title: "NotFound", status: 404 } };
				}
				return binding(JSON.parse(input));
			};
			const done = (async (): Promise<ExecutorOutcome> => {
				const decoder = new TextDecoder();
				let buffer = "";
				for await (const chunk of child.stdout) {
					buffer += decoder.decode(chunk, { stream: true });
					let index = buffer.indexOf("\n");
					while (index >= 0) {
						const line = buffer.slice(0, index);
						buffer = buffer.slice(index + 1);
						index = buffer.indexOf("\n");
						const message = JSON.parse(line);
						if (message.type === "done") return message.outcome;
						if (message.type === "call" && !settled) {
							answer(message.name, message.input).then((outcome) =>
								send({ id: message.id, outcome }),
							);
						}
					}
				}
				await child.exited;
				const stderr = await new Response(child.stderr).text();
				if (/heap out of memory|allocation failed/i.test(stderr)) {
					return problem(
						"memory",
						`The code used more than ${limits.memoryBytes} bytes.`,
					);
				}
				return problem("error", "The sandbox ended without a result.");
			})();
			let timer: ReturnType<typeof setTimeout> | undefined;
			const stop = new Promise<ExecutorOutcome>((resolve) => {
				timer = setTimeout(
					() =>
						resolve(
							problem(
								"time",
								`The code ran for more than ${limits.timeMs} ms.`,
							),
						),
					limits.timeMs,
				);
				signal.addEventListener(
					"abort",
					() => resolve(problem("error", "The execution was ended.")),
					{ once: true },
				);
			});
			send({
				code,
				names: Object.keys(bindings),
				allowed: CODE_MODE_GLOBALS,
				resultBytes: limits.resultBytes,
			});
			try {
				const outcome = await Promise.race([done, stop]);
				return exceeded
					? problem(
							"calls",
							`The code made more than ${limits.calls} tool calls.`,
						)
					: outcome;
			} finally {
				settled = true;
				clearTimeout(timer);
				child.kill("SIGKILL");
			}
		},
	};
}
