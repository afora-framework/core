/**
 * `@afora/mvc/testing`: `memoryViewHost`, the reference view host, which
 * records every state it is shown, and `viewHostContract`, the contract test
 * every view host should pass.
 */

export {
	type MemoryViewHost,
	memoryViewHost,
	type ShownState,
} from "./memory-view-host";
export {
	type ViewHostContractOptions,
	type ViewHostContractRunner,
	viewHostContract,
} from "./view-host-contract";
