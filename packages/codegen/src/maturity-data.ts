// Written by `bun run docs:maturity` from packages/maturity.json.
type Level = "experimental" | "stable" | "proven";

export const MATURITY_ENTRIES: Readonly<
	Record<
		string,
		{
			readonly level: Level;
			readonly catalog?: Readonly<Record<string, Level>>;
			readonly next: number | null;
		}
	>
> = {
	"@afora/core": {
		level: "stable",
		next: null,
	},
	"@afora/core/client": {
		level: "stable",
		next: null,
	},
	"@afora/core/adapters": {
		level: "stable",
		next: null,
	},
	"@afora/core/experimental": {
		level: "experimental",
		next: null,
	},
	"@afora/core/steps": {
		level: "experimental",
		next: null,
	},
	"@afora/core/testing": {
		level: "stable",
		next: null,
	},
	"@afora/ai": {
		level: "experimental",
		next: null,
	},
	"@afora/ai/testing": {
		level: "experimental",
		next: null,
	},
	"@afora/ai/anthropic": {
		level: "experimental",
		next: null,
	},
	"@afora/ai/openrouter": {
		level: "experimental",
		next: null,
	},
	"@afora/ai/chat": {
		level: "experimental",
		next: null,
	},
	"@afora/cache": {
		level: "experimental",
		next: null,
	},
	"@afora/cache/testing": {
		level: "experimental",
		next: null,
	},
	"@afora/cache/std": {
		level: "experimental",
		next: null,
	},
	"@afora/cli": {
		level: "stable",
		next: null,
	},
	"@afora/cli/ui": {
		level: "stable",
		next: null,
	},
	"@afora/codegen": {
		level: "stable",
		next: null,
	},
	"@afora/codegen/cli": {
		level: "stable",
		next: null,
	},
	"@afora/codegen/chunks": {
		level: "experimental",
		next: null,
	},
	"@afora/content": {
		level: "experimental",
		next: null,
	},
	"create-afora": {
		level: "stable",
		next: null,
	},
	"@afora/drizzle": {
		level: "stable",
		next: null,
	},
	"@afora/dynamodb": {
		level: "stable",
		next: null,
	},
	"@afora/elysia": {
		level: "stable",
		next: null,
	},
	"@afora/embed-local": {
		level: "experimental",
		next: null,
	},
	"@afora/embed-local/ollama": {
		level: "experimental",
		next: null,
	},
	"@afora/embed-local/std": {
		level: "experimental",
		next: null,
	},
	"@afora/express": {
		level: "stable",
		next: null,
	},
	"@afora/fastify": {
		level: "stable",
		next: null,
	},
	"@afora/hono": {
		level: "stable",
		next: null,
	},
	"@afora/lambda": {
		level: "experimental",
		next: null,
	},
	"@afora/lambda/queue": {
		level: "experimental",
		next: null,
	},
	"@afora/mail": {
		level: "stable",
		next: null,
	},
	"@afora/mail/testing": {
		level: "stable",
		next: null,
	},
	"@afora/mail/smtp": {
		level: "stable",
		next: null,
	},
	"@afora/mcp": {
		level: "stable",
		next: null,
	},
	"@afora/mcp/cli": {
		level: "stable",
		next: null,
	},
	"@afora/mcp/experimental": {
		level: "experimental",
		next: null,
	},
	"@afora/mcp/testing": {
		level: "experimental",
		next: null,
	},
	"@afora/mvc": {
		level: "stable",
		next: null,
	},
	"@afora/mvc/experimental": {
		level: "experimental",
		next: null,
	},
	"@afora/mvc/testing": {
		level: "experimental",
		next: null,
	},
	"@afora/notifications": {
		level: "experimental",
		next: null,
	},
	"@afora/notifications/testing": {
		level: "experimental",
		next: null,
	},
	"@afora/notifications/mail": {
		level: "experimental",
		next: null,
	},
	"@afora/notifications/web-push": {
		level: "experimental",
		next: null,
	},
	"@afora/otel": {
		level: "stable",
		next: null,
	},
	"@afora/payments": {
		level: "stable",
		next: null,
	},
	"@afora/payments/testing": {
		level: "stable",
		next: null,
	},
	"@afora/payments/std": {
		level: "experimental",
		next: 671,
	},
	"@afora/payments/plans": {
		level: "experimental",
		next: null,
	},
	"@afora/rag": {
		level: "experimental",
		next: 404,
	},
	"@afora/rag/experimental": {
		level: "experimental",
		next: 404,
	},
	"@afora/rag/domain": {
		level: "experimental",
		next: null,
	},
	"@afora/rag/testing": {
		level: "experimental",
		next: null,
	},
	"@afora/sqs": {
		level: "experimental",
		next: null,
	},
	"@afora/storage": {
		level: "stable",
		next: null,
	},
	"@afora/storage/testing": {
		level: "stable",
		next: null,
	},
	"@afora/storage/std": {
		level: "experimental",
		catalog: {
			s3Storage: "stable",
		},
		next: null,
	},
	"@afora/storage/s3": {
		level: "stable",
		catalog: {
			s3Storage: "stable",
		},
		next: null,
	},
	"@afora/storage/images": {
		level: "experimental",
		next: null,
	},
	"@afora/storage/images/sharp": {
		level: "experimental",
		next: null,
	},
	"@afora/store": {
		level: "experimental",
		next: null,
	},
	"@afora/vector-sqlite": {
		level: "experimental",
		next: null,
	},
	"@afora/vector-sqlite/std": {
		level: "experimental",
		next: null,
	},
	"@afora/ws": {
		level: "stable",
		next: null,
	},
	"@afora/ws/client": {
		level: "experimental",
		next: null,
	},
	"@afora/ws/redis": {
		level: "experimental",
		next: null,
	},
	"@afora/ws/testing": {
		level: "experimental",
		next: null,
	},
	"@afora/workers": {
		level: "experimental",
		next: null,
	},
};

export const MATURITY_PARTS: Readonly<
	Record<string, { readonly level: Level; readonly next: number | null }>
> = {
	delivery: {
		level: "experimental",
		next: 670,
	},
	queues: {
		level: "experimental",
		next: 670,
	},
	"on-restore": {
		level: "experimental",
		next: null,
	},
	messages: {
		level: "experimental",
		next: null,
	},
	jobs: {
		level: "experimental",
		next: 670,
	},
	schedules: {
		level: "experimental",
		next: 670,
	},
	subscriptions: {
		level: "experimental",
		next: 670,
	},
	idempotency: {
		level: "experimental",
		next: 670,
	},
	audit: {
		level: "experimental",
		next: null,
	},
	teams: {
		level: "experimental",
		next: null,
	},
	flags: {
		level: "experimental",
		next: null,
	},
	notifications: {
		level: "experimental",
		next: null,
	},
	languages: {
		level: "experimental",
		next: null,
	},
	formulas: {
		level: "experimental",
		next: null,
	},
	resources: {
		level: "experimental",
		next: null,
	},
	views: {
		level: "experimental",
		next: null,
	},
	encrypted: {
		level: "experimental",
		next: null,
	},
	limits: {
		level: "experimental",
		next: null,
	},
	live: {
		level: "experimental",
		next: null,
	},
	parts: {
		level: "experimental",
		next: null,
	},
	steps: {
		level: "experimental",
		next: null,
	},
	account: {
		level: "experimental",
		next: null,
	},
	search: {
		level: "experimental",
		next: null,
	},
	report: {
		level: "experimental",
		next: null,
	},
	transfer: {
		level: "experimental",
		next: null,
	},
	feeds: {
		level: "experimental",
		next: null,
	},
	"real-time": {
		level: "experimental",
		next: null,
	},
	"sink-auth": {
		level: "experimental",
		next: null,
	},
	"storage-uploads": {
		level: "experimental",
		next: null,
	},
	"no-store": {
		level: "experimental",
		next: null,
	},
};
