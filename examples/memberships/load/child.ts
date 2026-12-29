/** The parent's end of `target.ts`: starting it, asking it and ending it. */
import type { Asked } from "./target.ts";
import type { Variant } from "./variants.ts";

export interface Secrets {
	readonly JWT_SECRET: string;
	readonly PAYMENTS_WEBHOOK_SECRET: string;
}

/** Secrets made for one run, given to the child alone. */
export const secretsOfRun = (): Secrets => {
	const random = () =>
		Buffer.from(crypto.getRandomValues(new Uint8Array(48))).toString("base64");
	return {
		JWT_SECRET: random(),
		PAYMENTS_WEBHOOK_SECRET: `whsec_${random()}`,
	};
};

export type Mail = [to: string, subject: string, at: number];

export async function start(
	database: string,
	secrets: Secrets,
	{
		variant,
		cost,
		limit = 30_000,
	}: {
		variant?: Variant;
		cost?: boolean;
		/** How long each question has to be answered, in ms. */
		limit?: number;
	} = {},
	script = "target.ts",
) {
	let ready: (url: string) => void;
	const url = new Promise<string>((resolve) => {
		ready = resolve;
	});
	const waiting = new Map<
		number,
		{ resolve(value: unknown): void; reject(error: Error): void }
	>();
	const last: Mail[] = [];
	const child = Bun.spawn(
		[
			process.execPath,
			`${import.meta.dir}/${script}`,
			...(variant ? ["--variant", variant] : []),
			...(cost ? ["--cost"] : []),
		],
		{
			cwd: `${import.meta.dir}/..`,
			env: {
				...process.env,
				...secrets,
				MEMBERSHIPS_DB: database,
				// Mail is counted, never sent.
				SMTP_HOST: undefined,
			},
			stdout: "inherit",
			stderr: "inherit",
			ipc(message: {
				url?: string;
				id?: number;
				result?: unknown;
				error?: string;
				last?: Mail[];
			}) {
				if (message.url) ready(message.url);
				if (message.last) last.push(...message.last);
				const asked = waiting.get(message.id as number);
				if (!asked) return;
				waiting.delete(message.id as number);
				if (message.error) asked.reject(new Error(message.error));
				else asked.resolve(message.result);
			},
		},
	);
	const died = child.exited.then((code) => {
		for (const { reject } of waiting.values()) {
			reject(new Error(`The application ended with ${code}.`));
		}
		return code;
	});
	let next = 0;
	return {
		url: await within(
			30_000,
			"the start",
			Promise.race([
				url,
				died.then((code) => {
					throw new Error(`The application ended with ${code} at start.`);
				}),
			]),
		).catch((error) => {
			child.kill("SIGKILL");
			throw error;
		}),
		ask<Op extends keyof Asked>(
			op: Op,
			input?: Parameters<Asked[Op]>[0],
		): Promise<Awaited<ReturnType<Asked[Op]>>> {
			next += 1;
			const id = next;
			const answered = new Promise<Awaited<ReturnType<Asked[Op]>>>(
				(resolve, reject) => {
					waiting.set(id, {
						resolve: resolve as (value: unknown) => void,
						reject,
					});
					child.send({ id, op, input });
				},
			);
			// A live application that never answers would hold the run for ever.
			return within(limit, `the answer to "${op}"`, answered);
		},
		/** Sends SIGTERM and gives how long the exit took and the mails left. */
		async terminate() {
			const from = performance.now();
			child.kill("SIGTERM");
			const code = await within(30_000, "the stop", died);
			return { ms: performance.now() - from, code, mails: last };
		},
		/** Ends the child, whatever state it is in. */
		async kill() {
			child.kill("SIGKILL");
			await died;
		},
	};
}

export type Child = Awaited<ReturnType<typeof start>>;

/** `work`, or an error that names it when it takes longer than `ms`. */
export async function within<T>(
	ms: number,
	what: string,
	work: Promise<T>,
): Promise<T> {
	let timer: Timer | undefined;
	try {
		return await Promise.race([
			work,
			new Promise<never>((_, reject) => {
				timer = setTimeout(
					() => reject(new Error(`Hung: ${what} took over ${ms} ms.`)),
					ms,
				);
			}),
		]);
	} finally {
		clearTimeout(timer);
	}
}
