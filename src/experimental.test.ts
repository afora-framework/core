import { describe, expect, test } from "bun:test";
import * as adapters from "./adapters";
import { eventPolicyCatalogOf } from "./core/event-policy/event-policy";
import { stageDescriptionOf } from "./core/output/stage";
import { propertyLineageOf } from "./core/property/lineage";
import { providerDescriptionOf } from "./core/repository/provider";
import * as experimental from "./experimental";

const source = await Bun.file(`${import.meta.dir}/experimental.ts`).text();

/** Each `export` of the entry, with the comment lines right above it. */
function exportsWithComments(): { line: string; comment: string[] }[] {
	const lines = source.split("\n");
	const found: { line: string; comment: string[] }[] = [];
	lines.forEach((line, index) => {
		if (!line.startsWith("export")) return;
		const comment: string[] = [];
		for (let above = index - 1; above >= 0; above--) {
			const text = (lines[above] as string).trim();
			if (!text.startsWith("//")) break;
			comment.unshift(text);
		}
		found.push({ line, comment });
	});
	return found;
}

describe("@afora/core/experimental", () => {
	test("every export has a promote when: comment right above it (#305)", () => {
		const exports = exportsWithComments();
		expect(exports.length).toBe(118);
		const missing = exports
			.filter(
				({ comment }) =>
					!comment.some((text) => /\/\/ promote when: \S/.test(text)),
			)
			.map(({ line }) => line);
		expect(missing).toEqual([]);
	});

	test("the deprecated re-exports and the two unused #59 types are gone (#305)", () => {
		for (const name of [
			"jwtOf",
			"InvalidJwtOptions",
			"selectRows",
			"matchesQuery",
			"sameValue",
			"prepareQuery",
		]) {
			expect(Object.hasOwn(experimental, name)).toBe(false);
		}
		for (const name of [
			"Jwt",
			"JwtOptions",
			"DescribedJwtOptions",
			"JwtAlgorithm",
			"JwtSubject",
			"JwtTokenOptions",
			"AbstractPropertyConstructor",
			"IPropertyCollection",
		]) {
			expect(source).not.toMatch(new RegExp(`\\b${name}\\b`));
		}
	});

	test("the promoted helpers come from @afora/core/adapters, not from here (#305)", () => {
		expect(adapters.stageDescriptionOf).toBe(stageDescriptionOf);
		expect(adapters.providerDescriptionOf).toBe(providerDescriptionOf);
		expect(adapters.eventPolicyCatalogOf).toBe(eventPolicyCatalogOf);
		expect(adapters.propertyLineageOf).toBe(propertyLineageOf);
		for (const name of [
			"stageDescriptionOf",
			"providerDescriptionOf",
			"eventPolicyCatalogOf",
			"propertyLineageOf",
		]) {
			expect(Object.hasOwn(experimental, name)).toBe(false);
		}
		expect(source).not.toMatch(/\bPropertyLineage\b/);
	});

	test("it holds the slicing, the introspection, the deliveries and the types cut before 27.0 (#305)", () => {
		expect(Object.keys(experimental).sort()).toEqual([
			"AccountEmailNotSent",
			"AuditEntry",
			"AuditIndexes",
			"AuditLogAppendOnly",
			"AuditLogRequired",
			"CipherFailed",
			"CurrentDelivery",
			"Delivery",
			"DeliveryIndexes",
			"DeliveryRejected",
			"EVENT_STREAM_MEDIA_TYPE",
			"EmailLinkNotSent",
			"EmailNotVerified",
			"EncryptedValueUnreadable",
			"EncryptionKeyRequired",
			"FlagUnavailable",
			"FormulaConflict",
			"FormulaRequirementMissing",
			"FormulaSensitiveKey",
			"IdempotencyContractOrder",
			"IdempotencyKey",
			"IdempotencyKeyInUse",
			"IdempotencyKeyReused",
			"IdentityProviderFailed",
			"InvalidDeliveryRequest",
			"InvalidEncryptedKey",
			"InvalidEncryptionKeys",
			"InvalidFlagDeclaration",
			"InvalidFlagRules",
			"InvalidFormula",
			"InvalidFormulaOption",
			"InvalidIdempotencyKey",
			"InvalidLanguages",
			"InvalidTeamDeclaration",
			"InvalidWebhookEndpoint",
			"InvalidWebhookPublisher",
			"OpaqueFormulaKey",
			"SecondFactorRequired",
			"StdFormulas",
			"TRANSFER_TAKES",
			"TeamInviteNotSent",
			"TeamNeedsOwner",
			"TeamSeatsTaken",
			"TenantAuditIndexes",
			"TracedDelivery",
			"ValueNotEncrypted",
			"WebhookDeliveryFailed",
			"WebhookEndpoint",
			"accessChangesOf",
			"aesGcmCipher",
			"apiKeysOf",
			"auditContract",
			"auditContractEntities",
			"auditEntriesOf",
			"auditedAs",
			"checkRepositoryRequirements",
			"checkedUseCase",
			"declareAs",
			"declaredPresentationOf",
			"deliveriesOf",
			"deliveryContract",
			"entityClassesOf",
			"eventPolicyDescriptionOf",
			"eventStreamComment",
			"eventStreamFrame",
			"feed",
			"flagOf",
			"formulaCatalogOf",
			"formulaChangesOf",
			"formulaEntriesOf",
			"formulaOf",
			"formulaOfDescriptor",
			"formulaOption",
			"formulaPlanOf",
			"formulasOf",
			"idempotencyContract",
			"idempotencyKeysOf",
			"inLanguage",
			"inMemoryFlags",
			"jobOf",
			"joinedFormulaOptions",
			"joinedPresentedKeys",
			"keepsFormulaOptions",
			"limitCounterContract",
			"limitsTeam",
			"liveTopicsOf",
			"localizedFieldsOf",
			"localizedPluginOf",
			"mapLocalized",
			"memoryCounter",
			"memoryQueue",
			"messages",
			"opaqueFormulaKey",
			"operationNamesOf",
			"operationToolsOf",
			"outboxEvents",
			"placeFormulas",
			"presentationIssuesOf",
			"presentationOf",
			"presented",
			"presentedKeysOf",
			"queueBackendOf",
			"queueContract",
			"recentTracer",
			"repositoryFlags",
			"ruleSetOf",
			"scheduleProblemOf",
			"sensitivePathOf",
			"serviceWithMethodsOf",
			"sitemap",
			"sliceOf",
			"sliceValue",
			"stdFormulaEntriesOf",
			"teamOf",
			"tracedDeliveriesOf",
			"uncountedCallOf",
			"useCaseOriginOf",
			"useCaseTargetOf",
			"webhookEndpointOf",
			"webhookEndpointsOf",
			"webhookPublisher",
			"withFormulaIndexes",
		]);
	});
});
