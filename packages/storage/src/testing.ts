/**
 * `@afora/storage/testing`: the in-memory storage and the contract test kit
 * every backend runs.
 */
export {
	type StorageContractSettings,
	storageContract,
	UNSAFE_KEYS,
} from "./contract";
export { type MemoryStorage, memoryStorage } from "./memory";
