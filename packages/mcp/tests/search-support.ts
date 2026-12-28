/** The project the tests of `afora_search` read. */
export const SPEC = {
	version: 1,
	entities: {
		Order: { fields: { code: "string", total: "integer" }, unique: ["code"] },
		Customer: { fields: { name: "string" } },
	},
	repositories: {
		Orders: {
			entity: "Order",
			actions: ["findById", "findByCode", "create"],
		},
		Customers: { entity: "Customer", actions: ["findById"] },
	},
	useCases: {
		PlaceOrder: {
			description: "Places a new order of a customer.",
			repository: "Orders",
			generic: "create",
		},
	},
};
