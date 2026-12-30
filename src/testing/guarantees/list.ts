import { accountGuarantees } from "./accounts";
import { answerGuarantees } from "./answers";
import { callGuarantees } from "./calls";
import { credentialGuarantees } from "./credentials";
import { factorGuarantees } from "./factors";
import { queryGuarantees } from "./queries";
import { seatGuarantees } from "./seats";
import { stockGuarantees } from "./stock";
import { storageGuarantees } from "./storage";
import type { Guarantee } from "./types";
import { webhookGuarantees } from "./webhooks";

/**
 * What afora states and a provider has a part in, each with the checks that
 * try it: `guaranteesContract` and `runGuarantees` run them, and
 * `docs/guarantees.md` shows how they end on each provider. A guarantee is
 * added to the list of its file: what is stored (`storage.ts`), what is
 * sold (`stock.ts`), what a
 * query gives (`queries.ts`), what runs
 * once or later (`calls.ts`, `webhooks.ts`), who comes in (`accounts.ts`), who
 * takes a seat (`seats.ts`), what a password and an email hold to
 * (`credentials.ts`), and a second factor (`factors.ts`), what is answered
 * (`answers.ts`). Experimental.
 */
export const guarantees: readonly Guarantee[] = Object.freeze([
	...answerGuarantees,
	...storageGuarantees,
	...stockGuarantees,
	...queryGuarantees,
	...callGuarantees,
	...webhookGuarantees,
	...accountGuarantees,
	...seatGuarantees,
	...credentialGuarantees,
	...factorGuarantees,
]);
