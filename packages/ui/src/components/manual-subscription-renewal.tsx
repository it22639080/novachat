"use client";

import * as React from "react";
import { Button } from "./button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "./card";

type Business = { id: string; name: string; slug: string };
type Plan = { id: string; name: string; isActive: boolean };
export type RenewalSubscription = {
  planId: string; status: string; endAt: string | null; currentPeriodEnd: string; billingCycle: string;
};
export type ManualRenewalInput = {
  planId: string; billingCycle: "MONTHLY" | "YEARLY"; endAt: string;
  paymentReceived: true; bankReference?: string;
};
type Props = {
  loadBusinesses: (search: string) => Promise<Business[]>;
  loadPlans: () => Promise<Plan[]>;
  loadSubscription: (tenantId: string) => Promise<RenewalSubscription | null>;
  renew: (tenantId: string, input: ManualRenewalInput) => Promise<RenewalSubscription>;
  onRenewed?: () => void;
};

function defaultExpiry(current: RenewalSubscription | null, cycle: "MONTHLY" | "YEARLY") {
  const previous = current && ["ACTIVE", "TRIAL", "TRIALING"].includes(current.status)
    ? new Date(current.endAt ?? current.currentPeriodEnd).getTime() : 0;
  const end = new Date(Math.max(Date.now(), previous));
  const day = end.getDate();
  end.setDate(1);
  end.setMonth(end.getMonth() + (cycle === "YEARLY" ? 12 : 1));
  end.setDate(Math.min(day, new Date(end.getFullYear(), end.getMonth() + 1, 0).getDate()));
  // datetime-local expects local wall-clock time, not a UTC string.
  return new Date(end.getTime() - end.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
}

export function ManualSubscriptionRenewal({ loadBusinesses, loadPlans, loadSubscription, renew, onRenewed }: Props) {
  const [search, setSearch] = React.useState("");
  const [query, setQuery] = React.useState("");
  const [businesses, setBusinesses] = React.useState<Business[]>([]);
  const [plans, setPlans] = React.useState<Plan[]>([]);
  const [tenantId, setTenantId] = React.useState("");
  const [planId, setPlanId] = React.useState("");
  const [cycle, setCycle] = React.useState<"MONTHLY" | "YEARLY">("MONTHLY");
  const [current, setCurrent] = React.useState<RenewalSubscription | null>(null);
  const [endAt, setEndAt] = React.useState("");
  const [reference, setReference] = React.useState("");
  const [confirmed, setConfirmed] = React.useState(false);
  const [loading, setLoading] = React.useState(true);
  const [detailsLoading, setDetailsLoading] = React.useState(false);
  const [detailsReady, setDetailsReady] = React.useState(false);
  const [saving, setSaving] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [notice, setNotice] = React.useState<string | null>(null);
  const inputClass = "h-10 w-full rounded-md border bg-background px-3 text-sm";

  React.useEffect(() => {
    let active = true;
    setLoading(true);
    setError(null);
    Promise.all([loadBusinesses(query), loadPlans()]).then(([nextBusinesses, nextPlans]) => {
      if (active) { setBusinesses(nextBusinesses); setPlans(nextPlans.filter((plan) => plan.isActive)); }
    }).catch((err: unknown) => {
      if (active) setError(err instanceof Error ? err.message : "Could not load businesses and plans.");
    }).finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [query, loadBusinesses, loadPlans]);

  React.useEffect(() => {
    let active = true;
    setCurrent(null); setDetailsReady(false); setPlanId(""); setEndAt("");
    setConfirmed(false); setReference(""); setNotice(null);
    if (!tenantId) { setDetailsLoading(false); return; }
    setDetailsLoading(true); setError(null);
    loadSubscription(tenantId).then((subscription) => {
      if (!active) return;
      setCurrent(subscription); setPlanId(subscription?.planId ?? ""); setCycle("MONTHLY");
      setEndAt(defaultExpiry(subscription, "MONTHLY")); setDetailsReady(true);
    }).catch((err: unknown) => {
      if (active) setError(err instanceof Error ? err.message : "Could not load this subscription.");
    }).finally(() => { if (active) setDetailsLoading(false); });
    return () => { active = false; };
  }, [tenantId, loadSubscription]);

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (saving || !confirmed || !detailsReady) return;
    setSaving(true); setError(null); setNotice(null);
    try {
      const expiry = new Date(endAt);
      if (!Number.isFinite(expiry.getTime()) || expiry.getTime() <= Date.now()) throw new Error("Choose a future expiry date.");
      const result = await renew(tenantId, {
        planId, billingCycle: cycle, endAt: expiry.toISOString(), paymentReceived: true,
        ...(reference.trim() ? { bankReference: reference.trim() } : {})
      });
      setCurrent(result); setConfirmed(false);
      setNotice(`Subscription active until ${new Date(result.endAt ?? result.currentPeriodEnd).toLocaleString()}.`);
      onRenewed?.();
    } catch (err) { setError(err instanceof Error ? err.message : "Could not renew this subscription."); }
    finally { setSaving(false); }
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>Renew after bank transfer</CardTitle>
        <CardDescription>Verify the transfer in your bank, then select the business, plan, and expiry date. Renewal is manual; customers are never charged automatically.</CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        {error ? <p role="alert" className="text-sm text-red-500">{error}</p> : null}
        {notice ? <p role="status" className="text-sm text-emerald-500">{notice}</p> : null}
        <form className="flex gap-2" onSubmit={(event) => { event.preventDefault(); setTenantId(""); setQuery(search.trim()); }}>
          <input aria-label="Search businesses for renewal" placeholder="Search business name or slug" className={inputClass} value={search} disabled={saving} onChange={(event) => setSearch(event.target.value)} />
          <Button type="submit" variant="outline" disabled={loading || saving}>Search</Button>
        </form>
        <p className="text-xs text-muted-foreground">Showing up to 50 businesses. Search to find another business.</p>
        <form onSubmit={(event) => void submit(event)} className="space-y-4">
          <fieldset disabled={saving || loading} className="space-y-4">
            <label className="block space-y-1 text-sm"><span>Business</span>
              <select required className={inputClass} value={tenantId} onChange={(event) => { setDetailsReady(false); setTenantId(event.target.value); }}>
                <option value="">{loading ? "Loading businesses…" : "Select a business"}</option>
                {businesses.map((business) => <option key={business.id} value={business.id}>{business.name} ({business.slug})</option>)}
              </select>
            </label>
            {detailsLoading ? <p className="text-sm text-muted-foreground">Loading subscription…</p> : detailsReady ? (
              <p className="text-sm text-muted-foreground">{current ? `Current status: ${current.status}. Expiry: ${new Date(current.endAt ?? current.currentPeriodEnd).toLocaleString()}.` : "No current subscription."}</p>
            ) : null}
            <div className="grid gap-4 md:grid-cols-3">
              <label className="block space-y-1 text-sm"><span>Plan</span>
                <select required className={inputClass} value={planId} onChange={(event) => { setPlanId(event.target.value); setConfirmed(false); }}>
                  <option value="">Select an active plan</option>
                  {plans.map((plan) => <option key={plan.id} value={plan.id}>{plan.name}</option>)}
                </select>
              </label>
              <label className="block space-y-1 text-sm"><span>Renewal period</span>
                <select className={inputClass} value={cycle} onChange={(event) => {
                  const next = event.target.value as "MONTHLY" | "YEARLY";
                  setCycle(next); setEndAt(defaultExpiry(current, next)); setConfirmed(false);
                }}><option value="MONTHLY">One month</option><option value="YEARLY">One year</option></select>
              </label>
              <label className="block space-y-1 text-sm"><span>Access expires (your local time)</span>
                <input required type="datetime-local" className={inputClass} value={endAt} onChange={(event) => { setEndAt(event.target.value); setConfirmed(false); }} />
              </label>
            </div>
            <p className="text-xs text-muted-foreground">The suggested expiry extends any remaining active access. You can choose a later date before saving.</p>
            <label className="block space-y-1 text-sm"><span>Bank transfer reference (optional)</span>
              <input maxLength={200} className={inputClass} value={reference} onChange={(event) => setReference(event.target.value)} />
            </label>
            <label className="flex items-start gap-2 text-sm"><input type="checkbox" checked={confirmed} onChange={(event) => setConfirmed(event.target.checked)} className="mt-1" />I have received and verified the bank transfer for this renewal.</label>
            <Button type="submit" disabled={!tenantId || !plans.some((plan) => plan.id === planId) || !endAt || !confirmed || !detailsReady || saving}>{saving ? "Saving renewal…" : "Renew subscription"}</Button>
          </fieldset>
        </form>
      </CardContent>
    </Card>
  );
}
