/**
 * `@afora/core/client`: what a client needs to declare blueprints, parse
 * values and call use cases through their contracts (`contractOf`), without
 * the modules only a server runs (records, entities, repositories, the
 * execution of use cases, outputs, logging, tracing). The same objects as
 * `@afora/core`: a blueprint made from either entry is accepted by the other.
 * Part of the compatibility policy in `VERSIONING.md`, like the main entry.
 * See `docs/api-tiers.md`.
 */

export { clearableOf } from "./core/blueprint/clearable";
export { InvalidBlueprintValue } from "./core/blueprint/exceptions";
export { listOf } from "./core/blueprint/list";
export { optionalOf } from "./core/blueprint/optional";
export type { AnyParsable } from "./core/blueprint/types/blueprint.interface";
export { variantOf } from "./core/blueprint/variant";
export { clientOf } from "./core/client/client";
export {
	ContractCallFailed,
	InvalidClientDeclaration,
} from "./core/client/exceptions";
export { fetchTransport, handlerTransport } from "./core/client/transports";
export type {
	ClientCallOptions,
	ClientOf,
	ContractProblem,
	FetchTransportOptions,
	HandlerTransportOptions,
	Transport,
	TransportRequest,
} from "./core/client/types/client.interface";
export { contractOf, isContract } from "./core/contract/contract";
export { InvalidContractDeclaration } from "./core/contract/exceptions";
export type {
	AnyContract,
	ContractInput,
	ContractMethod,
	ContractPath,
	ContractResponse,
	ContractRouteOf,
	ContractSettings,
	UseCaseContract,
} from "./core/contract/types/contract.interface";
export { ExceptionLayers } from "./core/exception/enums/exception-layers";
export { exceptionOf } from "./core/exception/exception";
export type {
	Issue,
	IssueCode,
	ParseResult,
} from "./core/parse/types/parse.interface";
export { propertyOf } from "./core/property/property";
export { InvalidRecordJson } from "./core/record/exceptions";
export { recordJsonOf } from "./core/record/json-blueprint";
export type { RecordJsonBlueprint } from "./core/record/types/json-blueprint.interface";
export type { StandardSchemaV1 } from "./core/standard/standard-schema";
export type {
	ResponseOf,
	ResponseValue,
	UseCaseOutput,
} from "./core/use-case/response";
export type {
	RouteDeclaration,
	RouteMethod,
	RouteSuccessStatus,
} from "./core/use-case/types/route.interface";
export { blueprintOf } from "./std/blueprint";
export { enumOf } from "./std/properties/enum";
