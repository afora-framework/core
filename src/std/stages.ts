import { feed } from "../core/output/feed";
import { messages } from "../core/output/messages";
import { openapi } from "../core/output/openapi-sink";
import { select } from "../core/output/select";
import { sitemap } from "../core/output/sitemap";
import { stageCatalogOf } from "../core/output/stage";

/** The built-in stages by name; adapters add their own with `stageCatalogOf`. */
export const StdStages = stageCatalogOf(
	select,
	openapi,
	messages,
	sitemap,
	feed,
);
