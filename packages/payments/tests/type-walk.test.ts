import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import ts from "typescript-language-service";

/**
 * The contract (`@afora/payments`) must carry nothing of a provider: no
 * name of a type, a member, a parameter or an export, and no string literal
 * in its types, may name one. The providers known to this repository are
 * Stripe, the central bank whose specification the Pix API adapter follows,
 * and the fictitious providers of the fixtures; the generic adapters live in
 * `@afora/payments/std`, outside the contract.
 */
const FORBIDDEN = ["stripe", "bacen", "fictional", "outsidepix", "apipix"];

const ROOT = join(import.meta.dir, "..");
const SRC = join(ROOT, "src");

/** Every name and string literal reachable from the exports of `entry`, within the package's own types. */
function walk(entry: string): { names: Set<string>; literals: Set<string> } {
	const program = ts.createProgram([entry], {
		target: ts.ScriptTarget.ESNext,
		module: ts.ModuleKind.ESNext,
		moduleResolution: ts.ModuleResolutionKind.Bundler,
		strict: true,
		skipLibCheck: true,
		noEmit: true,
		types: [],
		baseUrl: ROOT,
		paths: {
			"@afora/core": ["../../src/index.ts"],
			"@afora/core/adapters": ["../../src/adapters.ts"],
			"@afora/core/testing": ["../../src/testing/index.ts"],
		},
	});
	const checker = program.getTypeChecker();
	const source = program.getSourceFile(entry);
	if (source === undefined) throw new Error(`no source ${entry}`);
	const module = checker.getSymbolAtLocation(source);
	if (module === undefined) throw new Error("the entry has no module symbol");

	const names = new Set<string>();
	const literals = new Set<string>();
	const seen = new Set<ts.Type>();
	const ours = (symbol: ts.Symbol | undefined) =>
		symbol?.declarations?.some((declaration) =>
			declaration.getSourceFile().fileName.startsWith(SRC),
		) ?? false;

	const visitSignature = (signature: ts.Signature) => {
		for (const parameter of signature.getParameters()) {
			names.add(parameter.getName());
			visit(checker.getTypeOfSymbol(parameter));
		}
		for (const parameter of signature.getTypeParameters() ?? []) {
			names.add(parameter.symbol.getName());
		}
		visit(signature.getReturnType());
	};

	function visit(type: ts.Type): void {
		if (seen.has(type)) return;
		seen.add(type);
		if (type.isStringLiteral()) {
			literals.add(type.value);
			return;
		}
		if (type.isUnionOrIntersection()) {
			for (const member of type.types) visit(member);
			return;
		}
		const symbol = type.aliasSymbol ?? type.getSymbol();
		if (symbol !== undefined) names.add(symbol.getName());
		for (const argument of type.aliasTypeArguments ?? []) visit(argument);
		if (type.flags & ts.TypeFlags.Object) {
			const object = type as ts.ObjectType;
			if (object.objectFlags & ts.ObjectFlags.Reference) {
				for (const argument of checker.getTypeArguments(
					type as ts.TypeReference,
				)) {
					visit(argument);
				}
			}
		}
		// Types declared outside the package (`MoneyValue`, blueprints) are named, not entered.
		const anonymous =
			symbol === undefined || ["__type", "__object"].includes(symbol.getName());
		if (!anonymous && !ours(symbol) && !ours(type.aliasSymbol)) return;
		for (const property of checker.getPropertiesOfType(type)) {
			names.add(property.getName());
			if (ours(property) || property.declarations === undefined) {
				visit(checker.getTypeOfSymbol(property));
			}
		}
		for (const signature of type.getCallSignatures()) visitSignature(signature);
		for (const signature of type.getConstructSignatures())
			visitSignature(signature);
	}

	for (const exported of checker.getExportsOfModule(module)) {
		names.add(exported.getName());
		const symbol =
			exported.flags & ts.SymbolFlags.Alias
				? checker.getAliasedSymbol(exported)
				: exported;
		if (symbol.flags & (ts.SymbolFlags.Interface | ts.SymbolFlags.TypeAlias)) {
			visit(checker.getDeclaredTypeOfSymbol(symbol));
		}
		if (symbol.flags & ts.SymbolFlags.Value) {
			visit(checker.getTypeOfSymbol(symbol));
		}
	}
	return { names, literals };
}

describe("the contract names no provider", () => {
	const { names, literals } = walk(join(SRC, "index.ts"));
	// A program of TypeScript is built per walk: slower than a unit test.
	const slow = { timeout: 60_000 };

	test(
		"the walk reaches the contract: its exports, members and literals (#316)",
		() => {
			for (const name of [
				"PaymentGateway",
				"charge",
				"verifyWebhook",
				"endToEndId",
				"paymentRouterOf",
			]) {
				expect(names.has(name)).toBe(true);
			}
			for (const literal of [
				"card",
				"pix",
				"paid",
				"subscription.cancelled",
				"subscription.started",
				"subscription.payment_failed",
				"past_due",
				"findSubscription",
				"subscriptionCheckout",
				"customerPortal",
				"verifyWebhook",
			]) {
				expect(literals.has(literal)).toBe(true);
			}
		},
		slow,
	);

	test(
		"no name or string literal of the contract contains stripe, bacen or a provider name (#316)",
		() => {
			const offenders = [...names, ...literals].filter((text) =>
				FORBIDDEN.some((word) => text.toLowerCase().includes(word)),
			);
			expect(offenders).toEqual([]);
		},
		slow,
	);

	test(
		"the walk would find a provider name if one leaked (#316)",
		() => {
			const { names: stdNames, literals: stdLiterals } = walk(
				join(SRC, "std.ts"),
			);
			const found = [...stdNames, ...stdLiterals].filter((text) =>
				FORBIDDEN.some((word) => text.toLowerCase().includes(word)),
			);
			expect(found.length).toBeGreaterThan(0);
		},
		slow,
	);
});
