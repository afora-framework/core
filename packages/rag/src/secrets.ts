/** Which keys are sensitive or encrypted, and which declarations they hold. */
import {
	entriesOf,
	type Json,
	list,
	nameOfId,
	record,
	text,
	texts,
} from "./read";
import { refsOfField } from "./refs";

export interface Secrets {
	/** Whether the key `name` of a field holds what must not be said. */
	readonly field: (name: string, field: unknown) => boolean;
	/** Whether the property of this name is sensitive, or a sensitive key uses it. */
	readonly property: (name: string) => boolean;
	/** Whether a sensitive key holds the blueprint, entity or record of this name. */
	readonly declaration: (name: unknown) => boolean;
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
 * A key is secret when its property is sensitive or extends one that is, or
 * when an entity or record lists its name as sensitive or encrypted, wherever
 * that name appears: a use case takes the keys of an entity under their own
 * names. What such a key holds is secret too, at any depth.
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
	const blueprints = record(description.blueprints);
	const entities = record(description.entities);
	const records = record(description.records);
	const stored = [...entriesOf(entities), ...entriesOf(records)].map(
		([, value]) => record(value),
	);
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

	/** A property and those it extends, by name or in place, each once. */
	function chain(property: unknown): { names: string[]; own: Json[] } {
		const found: { names: string[]; own: Json[] } = { names: [], own: [] };
		const seen = new Set<unknown>();
		let next = record(property);
		for (;;) {
			const ref = text(next.ref);
			if (ref !== undefined) {
				if (seen.has(ref)) break;
				seen.add(ref);
				found.names.push(ref);
				found.own.push(next);
				next = record(properties[ref]);
			}
			found.own.push(next);
			const base = record(next.lineage).base;
			if (base === undefined || seen.has(base)) break;
			seen.add(base);
			next = record(base);
		}
		return found;
	}
	const sensitive = (property: unknown): boolean =>
		chain(property).own.some((own) => own.sensitive === true);
	const field = (name: string, value: unknown): boolean => {
		let own = record(value);
		while (own.kind === "list") own = record(own.item);
		return names.has(name) || sensitive(own);
	};

	const held = new Set<string>();
	const used = new Set<string>();
	const queue: string[] = [];
	const hold = (value: unknown): void => {
		for (const id of refsOfField(value)) {
			const kind = id.slice(0, id.indexOf(":"));
			const name = nameOfId(id);
			if (kind === "property") {
				for (const own of [name, ...chain(properties[name]).names]) {
					used.add(own);
				}
			} else if (!held.has(name)) {
				held.add(name);
				queue.push(name);
			}
		}
	};
	const fieldSets = [
		...[...entriesOf(blueprints), ...stored.map((own) => ["", own])].map(
			([, value]) => record(value).fields,
		),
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
			if (field(name, value)) hold(value);
		}
	}
	// the queue grows as it is walked
	for (const name of queue) {
		for (const declarations of [blueprints, entities, records]) {
			const fields = record(record(declarations[name]).fields);
			for (const value of Object.values(fields)) hold(value);
		}
	}

	return {
		field,
		property: (name) => used.has(name) || sensitive({ ref: name }),
		declaration: (name) => held.has(text(name) ?? ""),
	};
}
