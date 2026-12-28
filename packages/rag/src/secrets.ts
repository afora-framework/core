/** Which keys are sensitive or encrypted, and which properties they use. */
import { entriesOf, list, record, text, texts } from "./read";
import { refsOfField } from "./refs";

export interface Secrets {
	/** Whether the key `name` of a field holds what must not be said. */
	readonly field: (name: string, field: unknown) => boolean;
	/** Whether the property of this name is sensitive, or a sensitive key uses it. */
	readonly property: (name: string) => boolean;
}

/** The fields of every declaration that has some, at any depth, by key. */
function* everyField(value: unknown): Generator<[string, unknown]> {
	for (const [name, field] of entriesOf(value)) {
		yield [name, field];
		let own = record(field);
		while (own.kind === "list") own = record(own.item);
		yield* everyField(own.fields);
		yield* everyField(own.variants);
	}
}

/**
 * A key is secret when its property is sensitive, or when an entity or record
 * lists its name as sensitive or encrypted, wherever that name appears: a use
 * case takes the keys of an entity under their own names.
 */
export function secretsOf(description: {
	readonly properties?: unknown;
	readonly blueprints?: unknown;
	readonly entities?: unknown;
	readonly records?: unknown;
	readonly useCases?: unknown;
	readonly commands?: unknown;
}): Secrets {
	const properties = record(description.properties);
	const stored = [
		...entriesOf(description.entities),
		...entriesOf(description.records),
	].map(([, value]) => record(value));
	const names = new Set(
		stored.flatMap((own) =>
			[
				...texts(record(own.options).sensitive),
				...texts(own.encrypted),
				...list(own.plugins).flatMap((plugin) =>
					texts(record(plugin).sensitive),
				),
			].map((path) => path.slice(path.lastIndexOf(".") + 1)),
		),
	);
	const sensitive = (name: unknown): boolean =>
		record(properties[text(name) ?? ""]).sensitive === true;
	const field = (name: string, value: unknown): boolean => {
		let own = record(value);
		while (own.kind === "list") own = record(own.item);
		return (
			names.has(name) ||
			own.sensitive === true ||
			sensitive(own.ref) ||
			sensitive(record(record(own.lineage).base).ref)
		);
	};

	const used = new Set<string>();
	const fieldSets = [
		...[
			...entriesOf(description.blueprints),
			...stored.map((v) => ["", v]),
		].map(([, value]) => record(value).fields),
		...entriesOf(description.useCases).flatMap(([, value]) => {
			const own = record(value);
			return [own.input, own.response, own.context];
		}),
		...entriesOf(description.commands).map(
			([, value]) => record(value).context,
		),
	];
	for (const fields of fieldSets) {
		for (const [name, value] of everyField(fields)) {
			if (!field(name, value)) continue;
			for (const ref of refsOfField(value)) {
				const [kind, target] = ref.split(":");
				if (kind === "property" && target) used.add(target);
			}
		}
	}

	return {
		field,
		property: (name) => used.has(name) || sensitive(name),
	};
}
