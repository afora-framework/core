// The payment service afora.json names. It stands for a gateway: it keeps the
// payments in memory, and signs its webhooks. An application names
// `stripePayments` of `@afora/payments/std` here, or one of its own.
import { memoryGateway } from "@afora/payments/testing";

export const gateway = memoryGateway();

export const payments = () => gateway;
