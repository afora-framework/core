/** What the contract kits share. */

/** A failure of a kit, with a message that says what the port promises. */
class ContractFailure extends Error {
	override readonly name = "RagContractFailure";
}

export function ensure(condition: boolean, message: string): void {
	if (!condition) throw new ContractFailure(message);
}

/** Awaits `run` and checks that it throws, an error named `name` if given. */
export async function rejects(
	run: () => unknown,
	message: string,
	name?: string,
): Promise<void> {
	try {
		await run();
	} catch (error) {
		ensure(
			name === undefined || (error instanceof Error && error.name === name),
			`${message}: it threw ${error instanceof Error ? error.name : "a value"}, not ${name}.`,
		);
		return;
	}
	ensure(false, `${message}: it did not throw.`);
}
