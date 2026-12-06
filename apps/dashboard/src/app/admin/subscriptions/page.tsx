"use client";

import * as React from "react";
import { ManualSubscriptionRenewal, type ManualRenewalInput, type RenewalSubscription } from "@novachat/ui";
import { AdminCollectionPage } from "@/components/admin/admin-collection-page";
import { apiClient } from "@/lib/api-client";

async function loadBusinesses(search: string) {
  const params = new URLSearchParams({ page: "1", pageSize: "50" });
  if (search) params.set("search", search);
  const result = await apiClient.get<{ items: Array<{ id: string; name: string; slug: string }> }>(`/admin/tenants?${params}`);
  return result.items;
}
const loadPlans = () => apiClient.get<Array<{ id: string; name: string; isActive: boolean }>>("/admin/plans");
const loadSubscription = (tenantId: string) => apiClient.get<RenewalSubscription | null>(`/admin/tenants/${tenantId}/subscription`);
const renew = (tenantId: string, input: ManualRenewalInput) => apiClient.post<RenewalSubscription>(`/admin/tenants/${tenantId}/subscription/renew`, input);

export default function AdminSubscriptionsPage() {
  const [revision, setRevision] = React.useState(0);
  return (
    <div className="space-y-5">
      <ManualSubscriptionRenewal loadBusinesses={loadBusinesses} loadPlans={loadPlans} loadSubscription={loadSubscription} renew={renew} onRenewed={() => setRevision((value) => value + 1)} />
      <AdminCollectionPage
        key={revision}
        title="Subscriptions"
        description="Review trial, active, past-due, suspended, cancelled, and expired tenant subscriptions."
        endpoint="/admin/subscriptions"
        collectionKeys={["items", "subscriptions"]}
      />
    </div>
  );
}
