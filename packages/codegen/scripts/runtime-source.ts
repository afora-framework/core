/**
 * Writes src/validators/runtime-source.ts: the text of src/validators/runtime.ts,
 * which `generateValidators` copies next to the validators it writes. Run by
 * `build`; `tests/validators/generation.test.ts` fails when it is stale.
 */
import { runtimeSourceModule } from "../src/validators/runtime-source-module";

const runtime = await Bun.file(
	new URL("../src/validators/runtime.ts", import.meta.url),
).text();
await Bun.write(
	new URL("../src/validators/runtime-source.ts", import.meta.url),
	runtimeSourceModule(runtime),
);
