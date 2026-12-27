import {
	encryptedRowCases,
	watched,
} from "../../../tests/support/encrypted-rows";
import { inMemoryProvider } from "../../index";

encryptedRowCases("memory", async () => watched(inMemoryProvider()));
