import {
	type Graph,
	type GraphNode,
	type SpecNode,
	specGraphOf,
} from "@afora/codegen";
import type { ShippedCard } from "./docs";
import { wordsOf } from "./rank";

/**
 * The spec, the cards of the docs and the catalog as one graph: a spec node
 * and a card refer to the entries of the catalog they take, and an entry to
 * the cards that use it. No model and no Node API.
 */

type Json = Readonly<Record<string, unknown>>;

/** An entry of the catalog: `catalog:properties.email`. */
export interface CatalogNode extends GraphNode {
	readonly kind: "catalog";
	readonly section: string;
	readonly name: string;
	readonly entry: unknown;
}

/** A card of the docs: `card:owner-check`. */
export interface CardNode extends GraphNode {
	readonly kind: "card";
	readonly card: ShippedCard;
}

export type AnyNode = CatalogNode | CardNode | SpecNode;

/** The sections that only say which names are taken: nothing to read one by one. */
export const TAKEN: ReadonlySet<string> = new Set([
	"reservedRecordKeys",
	"reservedEntityKeys",
	"reservedDeclarationNames",
	"identityKeys",
]);

const catalogId = (use: string): string => `catalog:${use}`;

/** The name an entry of the catalog goes by: the string itself, else its `name`, `action` or `kind`. */
export function entryName(entry: unknown): string | undefined {
	if (typeof entry === "string") return entry;
	if (typeof entry !== "object" || entry === null) return undefined;
	const { name, action, kind } = entry as Json;
	const named = name ?? action ?? kind;
	return typeof named === "string" ? named : undefined;
}

/** The ids of the catalog entries the fragment of `card` takes. */
export const cardReferences = ({
	fragment,
}: Pick<ShippedCard, "fragment">): string[] => [
	...new Set(
		[...specGraphOf(fragment).values()].flatMap(({ uses }) =>
			uses.map(catalogId),
		),
	),
];

/** The sections a rule names an entry of by its name alone: `create` is the use case, not the action. */
const SAID: readonly string[] = [
	"properties",
	"recordPlugins",
	"formulas",
	"useCases",
	"policies",
	"coreExceptions",
];

/** The ids the rule of `card` may name in a code span. */
const saidIn = ({ rule }: ShippedCard): string[] =>
	[...rule.matchAll(/`([^`]+)`/g)].flatMap(([, name]) =>
		SAID.map((section) => catalogId(`${section}.${name}`)),
	);

/**
 * How closely a card is about an entry: 2 when its id or a keyword says the
 * name of it, plus more the fewer entries it takes.
 */
function closeness(
	{ card, references }: CardNode,
	{ name }: CatalogNode,
): number {
	const words = wordsOf(name);
	const said = [card.id, ...card.keywords].some((text) => {
		const held = wordsOf(text);
		return words.length > 0 && words.every((word) => held.includes(word));
	});
	return (said ? 2 : 0) + 1 / (1 + references.length);
}

/**
 * The graph of `sections` (the catalog, by section), `cards` and the nodes of
 * a spec. A card refers to what its fragment takes and its rule names; an edge to what is not there (a stage of a package the project does
 * not have) is left out. The cards of an entry come the closest first.
 */
export function graphOf(
	sections: Json,
	cards: readonly ShippedCard[],
	spec: Graph<SpecNode> = new Map(),
): Graph<AnyNode> {
	const entries = new Map<string, Omit<CatalogNode, "references">>();
	for (const [section, list] of Object.entries(sections)) {
		if (!Array.isArray(list) || TAKEN.has(section)) continue;
		for (const entry of list) {
			const name = entryName(entry);
			if (name === undefined) continue;
			const id = catalogId(`${section}.${name}`);
			entries.set(id, { id, kind: "catalog", section, name, entry });
		}
	}
	const cardNodes = cards.map(
		(card): CardNode => ({
			id: `card:${card.id}`,
			kind: "card",
			card,
			references: [
				...new Set([...cardReferences(card), ...saidIn(card)]),
			].filter((id) => entries.has(id)),
		}),
	);
	const nodes = new Map<string, AnyNode>();
	for (const [id, entry] of entries) {
		const node: CatalogNode = { ...entry, references: [] };
		nodes.set(id, {
			...node,
			references: cardNodes
				.filter(({ references }) => references.includes(id))
				.sort((a, b) => closeness(b, node) - closeness(a, node))
				.map((card) => card.id),
		});
	}
	for (const card of cardNodes) nodes.set(card.id, card);
	for (const [id, node] of spec) {
		nodes.set(id, {
			...node,
			references: [
				...node.references,
				...node.uses.map(catalogId).filter((use) => entries.has(use)),
			],
		});
	}
	return nodes;
}
