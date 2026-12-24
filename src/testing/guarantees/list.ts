import { accountGuarantees } from "./accounts";
import { answerGuarantees } from "./answers";
import { callGuarantees } from "./calls";
import { storageGuarantees } from "./storage";
import type { Guarantee } from "./types";

/**
 * What afora states and a provider has a part in, each with the checks that
 * try it: `guaranteesContract` and `runGuarantees` run them, and
 * `docs/guarantees.md` shows how they end on each provider. A guarantee is
 * added to the list of its file: what is stored (`storage.ts`), what runs
 * once or later (`calls.ts`), who comes in (`accounts.ts`), what is answered
 * (`answers.ts`). Queries get a file of their own. Experimental.
 */
export const guarantees: readonly Guarantee[] = Object.freeze([
	...answerGuarantees,
	...storageGuarantees,
	...callGuarantees,
	...accountGuarantees,
]);
