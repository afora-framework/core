import { InvalidRepositoryDeclaration } from "@afora/core";

/**
 * How long what a transaction asks of the provider it was opened with waits
 * while the transaction does nothing, in milliseconds: what SQLite drivers wait
 * for a lock by default.
 */
const PATIENCE = 5000;

/** The whole of a transaction, savepoints included, as what waits for its end sees it. */
export interface Activity {
	/** How many operations its work asked for: one that goes on from one that waits. */
	count: number;
	/** Whether its work still runs. After it, what waits only waits for others. */
	open: boolean;
}

const waitsForItself = () =>
	new InvalidRepositoryDeclaration({
		source: "drizzle",
		details: {
			reason: `The provider was called inside its own transaction, which holds the only connection of this SQLite driver, and the transaction did nothing for ${PATIENCE / 1000} seconds: each waits for the other. Use the provider the transaction gives (in a use case, the repositories and use cases of this.dependencies), or make the call after the transaction.`,
		},
	});

/**
 * Runs `wait`, which waits for the end of a transaction whose own work asks for
 * it. That is right when the work goes on without the answer, and has no end
 * when it awaits it, which nothing tells apart but time: it is refused once the
 * transaction did nothing for a while. `wait` calls `begin` when its turn comes,
 * which throws when that is too late.
 */
export async function ownWait<Result>(
	activity: Activity,
	wait: (begin: () => void) => Promise<Result>,
): Promise<Result> {
	let timer: ReturnType<typeof setTimeout> | undefined;
	let refused: Error | undefined;
	const refusal = new Promise<never>((_, reject) => {
		const watch = () => {
			const { count } = activity;
			timer = setTimeout(() => {
				if (!activity.open) return;
				if (activity.count !== count) return watch();
				refused = waitsForItself();
				reject(refused);
			}, PATIENCE);
		};
		watch();
	});
	const begin = () => {
		clearTimeout(timer);
		if (refused) throw refused;
	};
	try {
		return await Promise.race([wait(begin), refusal]);
	} finally {
		clearTimeout(timer);
	}
}
