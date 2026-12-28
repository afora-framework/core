/**
 * The documentation of this version as chunks, one per heading with what is
 * written under it, for the retrieval of `@afora/rag`.
 */
import type { Chunk } from "@afora/rag/experimental";
import type { DocPage, Library } from "./docs";
import { isCardMarker, sectionsOf } from "./sections";

/** Every release mentions every subject: left out of a search, as `afora_docs` does. */
const NOT_SEARCHED = "CHANGELOG.md";

function chunksOfPage(page: DocPage, markdown: string): Chunk[] {
	const lines = markdown.split("\n");
	const sections = sectionsOf(lines);
	return sections.flatMap((section, at) => {
		const [heading, ...body] = lines
			.slice(section.start, sections[at + 1]?.start ?? lines.length)
			.filter((line) => !isCardMarker(line));
		const written = body.join("\n").trim();
		if (written === "") return [];
		const name = `${page.name}#${section.anchor}`;
		return [
			{
				id: `doc:${name}`,
				kind: "doc",
				name,
				text: `page: ${page.title}\n${heading}\n\n${written}`,
				refs: [],
				source: { file: page.name },
				metadata: { scope: "docs" },
			},
		];
	});
}

const made = new WeakMap<Library, readonly Chunk[]>();

/** The chunks of the pages of `library`, made on the first call and kept. */
export function docChunksOf(library: Library): readonly Chunk[] {
	let chunks = made.get(library);
	if (!chunks) {
		chunks = library.pages
			.filter((page) => page.source !== NOT_SEARCHED)
			.flatMap((page) => chunksOfPage(page, library.read(page)));
		made.set(library, chunks);
	}
	return chunks;
}
