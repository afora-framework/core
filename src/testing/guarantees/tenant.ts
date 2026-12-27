import { useCaseOf } from "../../core/use-case/use-case";
import { blueprintOf } from "../../std/blueprint";

/** Runs work over a repository in a call of a tenant. */
export type Within<Repository> = <Result>(
	tenantId: string,
	work: (repository: Repository) => Promise<Result>,
) => Promise<Result>;

/** The calls of a use case that depends on a `repository` with a scope. */
export function callsIn<Repository>(
	repository: Repository,
): Within<Repository> {
	const Nothing = blueprintOf(() => ({}));
	return async <Result>(
		tenantId: string,
		work: (repository: Repository) => Promise<Result>,
	) => {
		let result: Result | undefined;
		class Call extends useCaseOf({
			name: "GuaranteeTenantCall",
			blueprint: Nothing,
			context: blueprintOf((ctx) => ({ tenantId: ctx.string })),
			response: Nothing,
			dependencies: { repository: repository as never },
		}) {
			override async execute() {
				const { repository } = this.dependencies as {
					repository: Repository;
				};
				result = await work(repository);
				return {};
			}
		}
		await Call.run({}, { context: { tenantId } });
		return result as Result;
	};
}
