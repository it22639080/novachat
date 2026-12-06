import { describe, expect, it } from "vitest";
import { canRenewExpiredSubscription } from "./billing-subscription";

const now = Date.parse("2026-11-26T00:00:00Z");
const past = "2026-10-01T17:44:26Z";
const future = "2026-12-26T00:00:00Z";

describe("expired subscription renewal", () => {
  it.each(["TRIAL", "TRIALING", "ACTIVE"])("offers renewal when a %s period has ended", (status) => {
    expect(canRenewExpiredSubscription({ status, currentPeriodEnd: past }, now)).toBe(true);
  });

  it("uses the explicit end date that the API checks", () => {
    expect(canRenewExpiredSubscription({ status: "ACTIVE", currentPeriodEnd: future, endAt: past }, now)).toBe(true);
    expect(canRenewExpiredSubscription({ status: "ACTIVE", currentPeriodEnd: past, endAt: future }, now)).toBe(false);
  });

  it("keeps a valid current plan disabled", () => {
    expect(canRenewExpiredSubscription({ status: "ACTIVE", currentPeriodEnd: future }, now)).toBe(false);
  });

  it("does not offer expired-plan renewal for a suspended subscription", () => {
    expect(canRenewExpiredSubscription({ status: "SUSPENDED", currentPeriodEnd: past }, now)).toBe(false);
  });

  it("recognizes an explicitly expired subscription", () => {
    expect(canRenewExpiredSubscription({ status: "EXPIRED", currentPeriodEnd: past }, now)).toBe(true);
  });

  it("does not infer expiry from a missing subscription or invalid date", () => {
    expect(canRenewExpiredSubscription(null, now)).toBe(false);
    expect(canRenewExpiredSubscription({ status: "ACTIVE", currentPeriodEnd: "invalid" }, now)).toBe(false);
  });
});
