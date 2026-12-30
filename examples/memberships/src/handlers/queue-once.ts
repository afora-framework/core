import type { CloseLapsedBase } from "../domain/close-lapsed.use-case";

/**
 * Queues a job under `key`, so that one that waits or is being retried is not
 * queued again. A key is also held by a job that is done or dead: such a job
 * is deleted here and a new one takes its place.
 */
export async function queueOnce<Input>(
	deliveries: CloseLapsedBase["dependencies"]["deliveries"],
	job: {
		enqueue(
			input: Input,
			options: { key: string },
		): Promise<{ readonly id: string; readonly stored: boolean }>;
	},
	input: Input,
	key: string,
): Promise<void> {
	const queued = await job.enqueue(input, { key });
	if (queued.stored) return;
	const held = await deliveries.findById(queued.id);
	if (held?.status !== "done" && held?.status !== "dead") return;
	await deliveries.delete(held.id);
	await job.enqueue(input, { key });
}
