/** A process with no Transformers.js, for `runtime.test.ts`. */
import { localEmbedder } from "@afora/embed-local";
import { fakeHub, REVISION } from "./hub";

fakeHub();
const [cacheDir] = process.argv.slice(2) as [string];
const embedder = localEmbedder({
	model: "acme/tiny",
	revision: REVISION,
	cacheDir,
	offline: false,
});
try {
	await embedder.embed(["a"]);
} catch (error) {
	const { name, message } = error as Error;
	console.log(`${name}: ${message}`);
}
