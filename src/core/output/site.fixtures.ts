import { SaxesParser } from "saxes";

/** A document read by a strict XML 1.0 parser, which throws on one that is not well formed. */
export function xmlOf(document: string): {
	root: string;
	names: string[];
	texts: Record<string, string[]>;
} {
	const parser = new SaxesParser();
	const names: string[] = [];
	const texts: Record<string, string[]> = {};
	const open: string[] = [];
	parser.on("error", (error) => {
		throw error;
	});
	parser.on("opentag", ({ name }) => {
		names.push(name);
		open.push(name);
	});
	parser.on("closetag", () => {
		open.pop();
	});
	parser.on("text", (text) => {
		const name = open.at(-1);
		if (name && text.trim() !== "") {
			texts[name] ??= [];
			texts[name].push(text);
		}
	});
	parser.write(document).close();
	return { root: names[0] as string, names, texts };
}

export const locsOf = (document: string): string[] =>
	xmlOf(document).texts.loc ?? [];
