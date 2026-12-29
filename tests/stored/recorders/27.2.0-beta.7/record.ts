/**
 * Writes `../../fixtures/27.2.0-beta.7` with the beta 7 tarballs. The version
 * was never published, so its packages are packed from the commit below and
 * the fixtures are recorded once:
 *
 *     git archive e86f227 | tar -x -C $TMP/beta7
 *     (cd $TMP/beta7 && bun install --frozen-lockfile && bun run build &&
 *         bun run --cwd packages/drizzle build && bun run --cwd packages/dynamodb build)
 *     cp -R tests/stored $TMP/stored
 *     for p in . packages/drizzle packages/dynamodb; do
 *         (cd $TMP/beta7/$p && bun pm pack --ignore-scripts --destination $TMP/stored/tarballs); done
 *     cd $TMP/stored/recorders/27.2.0-beta.7 && bun install --ignore-scripts
 *     AFORA_POSTGRES_URL=... DYNAMODB_ENDPOINT=... bun record.ts
 */
import { join } from "node:path";
import { assertPublished, refuseExisting, writeFixtures } from "../../dump";

const VERSION = "27.2.0-beta.7";
/** `origin/next/27.2-beta.7`. */
const COMMIT = "e86f22749f301e92c21fa27cf2f93c3d4c87bd90";
const folder = join(import.meta.dirname, "../../fixtures", VERSION);
refuseExisting(folder);
assertPublished(import.meta.dirname, VERSION);

const postgresUrl = process.env.AFORA_POSTGRES_URL;
const endpoint = process.env.DYNAMODB_ENDPOINT;
if (!postgresUrl || !endpoint)
	throw new Error("Set AFORA_POSTGRES_URL and DYNAMODB_ENDPOINT.");

const recordedAt = new Date();
const { recordRepositories } = await import("./repositories");
const repositories = await recordRepositories({ postgresUrl, endpoint });
const { recordApplication } = await import("./application");
const application = await recordApplication({ postgresUrl, endpoint });

await writeFixtures(folder, { version: VERSION, commit: COMMIT }, recordedAt, {
	"sqlite.json": repositories.sqlite.dump,
	"postgres.json": repositories.postgres.dump,
	"dynamodb.json": repositories.dynamodb.dump,
	"work-sqlite.json": application.sqlite.dump,
	"work-postgres.json": application.postgres.dump,
	"work-dynamodb.json": application.dynamodb.dump,
	"held.json": {
		encryptionKeys: repositories.encryptionKeys,
		lock: repositories.sqlite.lock,
		sqlite: repositories.sqlite.held,
		postgres: repositories.postgres.held,
		dynamodb: repositories.dynamodb.held,
		work: {
			sqlite: application.sqlite.held,
			postgres: application.postgres.held,
			dynamodb: application.dynamodb.held,
		},
	},
});
console.log(`recorded ${VERSION}`);
