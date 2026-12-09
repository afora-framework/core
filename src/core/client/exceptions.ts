import { ExceptionLayers } from "../exception/enums/exception-layers";
import { exceptionOf } from "../exception/exception";
import type { ContractProblem } from "./types/client.interface";

/**
 * A call made by `clientOf` did not give the response of its contract: the
 * transport failed (`status` absent, the error as `cause`), the server
 * answered with a status the route does not declare, or with a problem whose
 * exception the contract does not list in `errors`. `problem` is the
 * problem document the server sent, when it sent one. `source` is the name of
 * the contract.
 */
export const ContractCallFailed = exceptionOf({
	layer: ExceptionLayers.Interface,
	name: "ContractCallFailed",
	message: (
		{
			status,
			problem,
		}: {
			readonly status?: number;
			readonly problem?: ContractProblem;
		},
		source,
	) =>
		status === undefined
			? `The call of ${source} did not reach the server.`
			: `The call of ${source} failed with ${status}${problem?.detail ? `: ${problem.detail}` : "."}`,
});

/**
 * `clientOf` was given what it cannot call: contracts that are not an object
 * of contracts, a contract without a `route` and its `path`, or options
 * without a transport; `reason` says what.
 */
export const InvalidClientDeclaration = exceptionOf({
	layer: ExceptionLayers.Interface,
	name: "InvalidClientDeclaration",
	message: ({ reason }: { readonly reason: string }) => reason,
});
