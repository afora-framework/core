type Json = Readonly<Record<string, unknown>>;

/** What an output that ends in `sitemap` or `feed` serves, and what it reads. */
export interface SiteView {
	readonly origin?: string;
	readonly path?: string;
	/** The listings, by operation id. */
	readonly from: readonly string[];
	readonly format?: string;
}

/** The view of the options of a site sink, the same from a spec and from an application. */
export function siteViewOf(sink: "sitemap" | "feed", options: Json): SiteView {
	const { origin, path, format, from, entries } = options;
	const read =
		sink === "feed"
			? [from]
			: Array.isArray(entries)
				? entries.map((entry) => (entry as Json | null)?.from)
				: [];
	const at = path ?? (sink === "sitemap" ? "/sitemap.xml" : undefined);
	return {
		...(typeof origin === "string" ? { origin } : {}),
		...(typeof at === "string" ? { path: at } : {}),
		from: [...new Set(read.filter((one) => typeof one === "string"))],
		...(typeof format === "string" ? { format } : {}),
	};
}
