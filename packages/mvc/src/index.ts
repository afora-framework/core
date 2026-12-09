/**
 * `@afora/mvc`: binds use-case contracts to views. `controllerOf` holds the
 * typed state of each binding and calls it through a client made by
 * `clientOf` (`@afora/core/client`); a view host shows it. The view host
 * interface is in `@afora/mvc/experimental`, and the reference host and its
 * contract test in `@afora/mvc/testing`.
 */

export { controllerOf } from "./controller";
export { InvalidControllerDeclaration } from "./exceptions";
export type {
	AnyBindings,
	Binding,
	BindingCallArgs,
	BindingError,
	BindingHandle,
	BindingListener,
	BindingResponse,
	BindingState,
	ClientOfBindings,
	ContractOfBinding,
	Controller,
	ControllerSettings,
	RoutedContract,
	ViewOfBindings,
} from "./types";
