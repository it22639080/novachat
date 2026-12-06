type SubscriptionPeriod = {
  status: string;
  currentPeriodEnd: string;
  endAt?: string | null;
};

export function canRenewExpiredSubscription(subscription: SubscriptionPeriod | null, now = Date.now()) {
  if (!subscription) return false;
  if (subscription.status === "EXPIRED") return true;
  if (!["TRIAL", "TRIALING", "ACTIVE"].includes(subscription.status)) return false;

  // Match the API access check: an explicit end date takes precedence.
  const expiresAt = Date.parse(subscription.endAt ?? subscription.currentPeriodEnd);
  return Number.isFinite(expiresAt) && expiresAt < now;
}
