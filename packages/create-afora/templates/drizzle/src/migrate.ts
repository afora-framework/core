/**
 * Brings the database of DATABASE_PATH to the migrations of drizzle/, before
 * a new version takes traffic: `bun run db:migrate`. Opening the database
 * (db.ts) applies them, so this only opens it and says so.
 */
import { db } from "./db.ts";

db.$client.close();
console.log("The database is up to date.");
