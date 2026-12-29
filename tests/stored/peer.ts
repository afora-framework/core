/** The process of an earlier version, and the proof that it is one. */
import { existsSync, realpathSync } from "node:fs";
import { join, sep } from "node:path";

export const PEER_VERSION = "27.1.0-rc.4";
export const recorder = join(import.meta.dirname, "recorders", PEER_VERSION);

export interface Hello {
	readonly pid: number;
	readonly version: string;
	readonly path: string;
}

/**
 * Refuses a peer that is not the published package: this process, another
 * version, or anything found outside the `node_modules` of its recorder, the
 * source of the repository included.
 */
export function assertPeer(hello: Hello): void {
	if (hello.pid === process.pid) throw new Error("The peer is this process.");
	if (hello.version !== PEER_VERSION)
		throw new Error(`The peer is ${hello.version}, not ${PEER_VERSION}.`);
	const installed = `${join(realpathSync(recorder), "node_modules")}${sep}`;
	if (!hello.path.startsWith(installed))
		throw new Error(`The peer loads ${hello.path}, not under ${installed}`);
}

/** Starts the peer; `ask` runs one of its operations. */
export function startPeer(env: Record<string, string>) {
	if (!existsSync(join(recorder, "node_modules/@afora/core")))
		throw new Error(
			`The published ${PEER_VERSION} is not installed. Run: bun install --frozen-lockfile --ignore-scripts --cwd ${recorder}`,
		);
	const child = Bun.spawn([process.execPath, "peer.ts"], {
		cwd: recorder,
		env: { ...process.env, ...env },
		stdin: "pipe",
		stdout: "pipe",
		stderr: "inherit",
	});
	const waiting = new Map<number, (answer: Answer) => void>();
	interface Answer {
		readonly id: number;
		readonly value?: unknown;
		readonly error?: { readonly name: string; readonly message: string };
	}
	const reading = (async () => {
		const decoder = new TextDecoder();
		let text = "";
		for await (const chunk of child.stdout) {
			text += decoder.decode(chunk, { stream: true });
			const lines = text.split("\n");
			text = lines.pop() ?? "";
			for (const line of lines) {
				const answer = JSON.parse(line) as Answer;
				waiting.get(answer.id)?.(answer);
				waiting.delete(answer.id);
			}
		}
		for (const [id, answer] of waiting)
			answer({ id, error: { name: "PeerGone", message: "the peer ended" } });
	})();
	let last = 0;
	return {
		// biome-ignore lint/suspicious/noExplicitAny: the JSON of the other version
		ask<Value = any>(op: string, ...args: unknown[]): Promise<Value> {
			const id = ++last;
			return new Promise<Value>((resolve, reject) => {
				waiting.set(id, ({ value, error }) => {
					if (error)
						reject(
							Object.assign(new Error(error.message), { name: error.name }),
						);
					else resolve(value as Value);
				});
				child.stdin.write(`${JSON.stringify({ id, op, args })}\n`);
				child.stdin.flush();
			});
		},
		async stop() {
			child.stdin.end();
			await child.exited;
			await reading;
		},
	};
}
