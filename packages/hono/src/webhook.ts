// Verification of incoming webhooks lives in the core, for every HTTP sink.
export {
	signatureHeadersOf,
	verifyWebhook,
	WEBHOOK_SCHEMES,
	type WebhookFailure,
	type WebhookOptions,
	type WebhookRequest,
	type WebhookScheme,
} from "@afora/core/adapters";
