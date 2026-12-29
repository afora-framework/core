/**
 * Brings the database of DATABASE_URL to the migrations of drizzle/, before a
 * new version takes traffic: `bun run db:migrate`.
 */
import { closeDatabase, migrateDatabase } from "./db.ts";

await migrateDatabase();
await closeDatabase();
console.log("The database is up to date.");
