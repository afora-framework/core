/**
 * `@afora/storage/testing`: the in-memory storage and image processor, and
 * the contract test kits every backend and processor runs.
 */
export {
	type StorageContractSettings,
	storageContract,
	UNSAFE_KEYS,
} from "./contract";
export {
	type ImageProcessorContractSettings,
	imageProcessorContract,
} from "./images/contract";
export { memoryImageProcessor } from "./images/memory";
export { type MemoryStorage, memoryStorage } from "./memory";
