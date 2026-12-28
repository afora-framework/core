import * as core from "@afora/core";
import {
	type FormulaEntry,
	localizedPluginOf,
	opaqueFormulaKey,
} from "@afora/core/experimental";
import { Type } from "typebox";
import { stdProperty } from "../catalog";
import { maskedKeysOf } from "../encrypted";
import { installedFormulas } from "../formula-installed";
import { fieldsOfDecl } from "../graph";
import type { Field } from "../model";
import { canonicalDerive } from "../record-derive";
import type { Decl, Scope } from "../scope";
import type { Step } from "./runtime";

/** Any value a declaration is built into: a property class, a blueprint or a record class. */
type Built = unknown;

/** The steps a property made by a factory runs, by its class (`fileOf`, `moneyOf`). */
export type FactorySteps = WeakMap<
	object,
	{ readonly pre?: Step; readonly post?: Step }
>;

/** What a declaration of the spec cannot be built into, and why. */
export class Unbuildable extends Error {
	constructor(
		readonly code: string,
		message: string,
	) {
		super(message);
	}
}

const coreExports = core as unknown as Record<string, unknown>;

type AnyProperty = {
	with(options: unknown): AnyProperty;
	readonly type: { readonly name: string };
};

const optional = (field: unknown): unknown =>
	(core.optionalOf as (field: unknown) => unknown)(field);
const list = (field: unknown, bounds?: object): unknown =>
	(core.listOf as (field: unknown, bounds?: object) => unknown)(field, bounds);

/**
 * Builds the declarations of a spec as `@afora/core` objects, exactly as the
 * code `generate` writes would declare them: each property class, blueprint
 * and record or entity class (its events, its upgrade steps and the class
 * written by hand aside, which a value does not depend on). The validators
 * are planned from what these parse, so that they parse as they do.
 */
export class DeclarationBuilder {
	private readonly built = new Map<string, Built>();
	private readonly building = new Set<string>();
	/** The placeholder of each opaque property, by its class. */
	readonly opaque = new WeakMap<object, string>();
	/** What each clearable field takes besides `null`. */
	readonly clearable = new WeakMap<object, unknown>();
	readonly steps: FactorySteps = new WeakMap();

	constructor(
		private readonly scope: Scope,
		/** The entity to declare for one of the scope, and its formulas: by default itself, its plugins being those of its formulas too. */
		private readonly entityOf: (spec: Record<string, unknown>) => {
			readonly spec: Record<string, unknown>;
			readonly formulas?: readonly FormulaEntry[];
		} = (spec) => ({ spec }),
	) {}

	/** The declaration `name` built; throws `Unbuildable`. */
	declaration(name: string): Built {
		const known = this.built.get(name);
		if (known !== undefined) return known;
		const decl = this.scope.decls.get(name);
		if (!decl) {
			throw new Unbuildable("unknown_type", `"${name}" is not declared.`);
		}
		if (this.building.has(name)) {
			throw new Unbuildable(
				"cycle",
				`"${name}" refers to itself, which a blueprint cannot hold.`,
			);
		}
		this.building.add(name);
		try {
			const value = this.make(decl);
			this.built.set(name, value);
			return value;
		} finally {
			this.building.delete(name);
		}
	}

	private make(decl: Decl): Built {
		const { spec, formulas = [] } =
			decl.kind === "entity" ? this.entityOf(decl.spec) : { spec: decl.spec };
		switch (decl.kind) {
			case "property":
				return this.property(decl);
			case "blueprint":
				return this.blueprint(fieldsOfDecl(decl) ?? {});
			case "record":
			case "entity": {
				const blueprint = this.blueprint(fieldsOfDecl(decl) ?? {});
				const options: Record<string, unknown> = { name: decl.name };
				for (const key of ["unique", "change"] as const) {
					if (Array.isArray(spec[key]) && spec[key].length > 0) {
						options[key] = [...(spec[key] as string[])];
					}
				}
				const masked = maskedKeysOf(spec);
				if (masked.length > 0) options.sensitive = masked;
				options.derive = canonicalDerive(spec).derive;
				const plugins = spec.plugins;
				if (Array.isArray(plugins) && plugins.length > 0) {
					options.plugins = (ctx: Record<string, unknown>) =>
						plugins.map(
							(plugin) =>
								ctx[plugin as string] ??
								installedFormulas().recordPlugins.get(plugin as string)?.plugin,
						);
				}
				if (formulas.length > 0) options.formulas = formulas;
				if (decl.kind === "record") {
					return (core.recordOf as (...args: unknown[]) => unknown)(
						blueprint,
						options,
					);
				}
				if (spec.id === "uuid") options.id = core.Uuid;
				if (spec.id === "key") options.id = core.Key;
				if (spec.id === "serial") options.id = core.Serial;
				if (spec.versioned === true) options.versioned = true;
				if (spec.expires !== undefined) options.expires = spec.expires;
				return (core.entityOf as (...args: unknown[]) => unknown)(
					blueprint,
					options,
				);
			}
			default:
				throw new Unbuildable(
					"not_a_type",
					`${decl.kind} "${decl.name}" is not a type a field can hold.`,
				);
		}
	}

	private property(decl: Decl): Built {
		const { spec } = decl;
		if (spec.opaque === true) {
			const Opaque = core.propertyOf({
				name: decl.name,
				schema: Type.Unknown(),
			});
			this.opaque.set(Opaque, decl.name);
			opaqueFormulaKey(Opaque);
			return Opaque;
		}
		let Property: AnyProperty;
		if (Array.isArray(spec.enum)) {
			Property = this.enumOf(spec);
		} else if (typeof spec.file === "object" && spec.file !== null) {
			Property = this.fileOf(spec.file as Record<string, unknown>);
		} else if (typeof spec.money === "object" && spec.money !== null) {
			Property = this.moneyOf(spec.money as Record<string, unknown>);
		} else {
			Property = this.typeOf(spec.base as string, spec.with);
		}
		return spec.optional === true ? this.derived(Property, optional) : Property;
	}

	/** `make(Base)`, which keeps the steps of `Base`. */
	private derived(
		Base: AnyProperty,
		make: (Base: AnyProperty) => unknown,
	): AnyProperty {
		const Derived = make(Base) as AnyProperty;
		const steps = this.steps.get(Base);
		if (steps) this.steps.set(Derived, steps);
		const opaque = this.opaque.get(Base);
		if (opaque !== undefined) {
			this.opaque.set(Derived, opaque);
			opaqueFormulaKey(Derived);
		}
		return Derived;
	}

	/** A Std property or a declared one, by name, given `with` when it has options. */
	private typeOf(type: string, options: unknown): AnyProperty {
		let Base: AnyProperty;
		if (/^[a-z]/.test(type)) {
			const info = stdProperty(type);
			if (!info) {
				throw new Unbuildable(
					"unknown_type",
					`"${type}" is not a Std property.`,
				);
			}
			Base = coreExports[info.export] as AnyProperty;
		} else {
			Base = this.declaration(type) as AnyProperty;
		}
		const given =
			typeof options === "object" && options !== null
				? (options as Record<string, unknown>)
				: {};
		if (Object.keys(given).length === 0) return Base;
		if (this.opaque.has(Base)) return Base;
		return this.derived(Base, (Base) => Base.with(given));
	}

	private enumOf(spec: Record<string, unknown>): AnyProperty {
		return (core.enumOf as (...args: unknown[]) => AnyProperty)(
			[...(spec.enum as unknown[])],
			{
				...(spec.name === undefined ? {} : { name: spec.name }),
				...(spec.default === undefined ? {} : { default: spec.default }),
			},
		);
	}

	private fileOf(options: Record<string, unknown>): AnyProperty {
		const File = (core.fileOf as (options: unknown) => AnyProperty)({
			...options,
		});
		this.steps.set(File, {
			pre: {
				step: "file",
				...(Array.isArray(options.types)
					? { types: [...(options.types as string[])] }
					: {}),
				...(typeof options.maxBytes === "number"
					? { maxBytes: options.maxBytes }
					: {}),
			},
		});
		return File;
	}

	private moneyOf(options: Record<string, unknown>): AnyProperty {
		const Money = (core.moneyOf as (options: unknown) => AnyProperty)({
			...options,
		});
		this.steps.set(Money, { post: "money" });
		return Money;
	}

	/** The field a field of the spec declares, as `fieldDoc` writes it. */
	field(field: Field): unknown {
		let built = this.item(field);
		if (field.list) {
			built =
				Object.keys(field.list).length > 0
					? list(built, { ...field.list })
					: list(built);
		}
		if (!field.optional) return built;
		const optional = this.optionalField(built);
		if (!field.clearable) return optional;
		const clearable = (core.clearableOf as (field: unknown) => object)(
			optional,
		);
		this.clearable.set(clearable, optional);
		return clearable;
	}

	private optionalField(built: unknown): unknown {
		return typeof built === "function" && "type" in built
			? this.derived(built as unknown as AnyProperty, optional)
			: optional(built);
	}

	/** The property, blueprint or record a field names, without optional or list. */
	private item(field: Field): unknown {
		switch (field.kind) {
			case "enum": {
				const Enum = this.enumOf({
					enum: field.values,
					name: field.name,
					default: field.default,
				});
				const evolution = evolutionOf(field);
				return evolution ? Enum.with(evolution) : Enum;
			}
			case "file":
				return this.fileOf(field);
			case "money": {
				const {
					kind: _kind,
					optional: _optional,
					list: _list,
					...money
				} = field;
				return this.moneyOf(money);
			}
			case "sequence":
				return (core.sequenceOf as (options: unknown) => AnyProperty)(
					field.per === undefined ? {} : { per: field.per },
				);
			case "inline":
				return this.blueprint(field.fields);
			case "variant": {
				const variants: Record<string, unknown> = {};
				for (const [tag, target] of Object.entries(field.variants)) {
					variants[tag] =
						"type" in target
							? this.declaration(target.type)
							: this.blueprint(target.fields);
				}
				return (core.variantOf as (...args: unknown[]) => unknown)(
					field.key,
					variants,
				);
			}
			// With its languages, so that a formula reads them.
			case "localized":
				return this.localized(this.item(field.of));
			case "type":
				return this.typeOf(field.type, {
					...field.with,
					...(evolutionOf(field) ?? {}),
				});
		}
	}

	private localized(of: unknown): unknown {
		const { languages } = this.scope;
		if (!languages) {
			throw new Unbuildable(
				"invalid_localized",
				'A localized field needs the top-level "languages".',
			);
		}
		const builder = core.blueprintBuilderOf(localizedPluginOf(languages));
		const field = builder((ctx) => ({
			value: (
				ctx as unknown as { localizedOf(of: unknown): never }
			).localizedOf(of),
		}));
		return (field.properties as Record<string, unknown>).value;
	}

	/** A blueprint of `fields`. */
	blueprint(fields: Readonly<Record<string, Field>>): unknown {
		const properties: Record<string, unknown> = {};
		for (const [key, field] of Object.entries(fields)) {
			properties[key] = this.field(field);
		}
		return core.blueprintOf(() => properties as never);
	}
}

/** `fill` and `renamedFrom` of a field, as options of `with`; `undefined` without them. */
function evolutionOf(field: {
	readonly fill?: unknown;
	readonly renamedFrom?: string;
}): Record<string, unknown> | undefined {
	if (field.fill === undefined && field.renamedFrom === undefined) {
		return undefined;
	}
	return {
		...(field.fill === undefined ? {} : { fill: field.fill }),
		...(field.renamedFrom === undefined
			? {}
			: { renamedFrom: field.renamedFrom }),
	};
}
