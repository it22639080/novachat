"use client";

import * as React from "react";
import { Button } from "@novachat/ui";
import { apiClient } from "@/lib/api-client";

type Movement = { id: string; type: string; quantity: number; balanceAfter: number; reason: string; orderId: string | null; actorUserId: string | null; createdAt: string };
export function StockHistory({ productId, name, tenantId, canManage, onAdjusted }: {
  productId: string; name: string; tenantId: string; canManage: boolean; onAdjusted: () => Promise<void>;
}) {
  const [page, setPage] = React.useState(1);
  const [pages, setPages] = React.useState(1);
  const [items, setItems] = React.useState<Movement[]>([]);
  const [loading, setLoading] = React.useState(false);
  const [saving, setSaving] = React.useState(false);
  const [message, setMessage] = React.useState<string | null>(null);
  const [quantity, setQuantity] = React.useState("");
  const [reason, setReason] = React.useState("");
  const [revision, setRevision] = React.useState(0);
  const request = React.useRef({ payload: "", id: "" });
  React.useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    void apiClient.get<{ items: Movement[]; pagination: { totalPages: number } }>(`/products/${productId}/stock-movements?page=${page}&pageSize=20`, { tenantId, signal: controller.signal })
      .then(result => { setItems(result.items); setPages(Math.max(1, result.pagination.totalPages)); })
      .catch(error => { if (!controller.signal.aborted) setMessage(error instanceof Error ? error.message : "Could not load stock history."); })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [productId, tenantId, page, revision]);
  return <section className="space-y-3 rounded-lg border bg-card p-4">
    <h2 className="text-sm font-semibold">Stock history · {name}</h2>
    {message ? <p role="status" className="text-sm">{message}</p> : null}
    {canManage ? <form className="space-y-2" onSubmit={event => {
      event.preventDefault(); if (saving) return;
      setSaving(true); setMessage(null);
      const payload = JSON.stringify({ quantity: Number(quantity), reason: reason.trim() });
      if (request.current.payload !== payload) request.current = { payload, id: crypto.randomUUID() };
      void apiClient.post(`/products/${productId}/stock-adjustments`, { requestId: request.current.id, quantity: Number(quantity), reason }, { tenantId })
        .then(async () => { setQuantity(""); setReason(""); request.current = { payload: "", id: "" }; setPage(1); setRevision(value => value + 1); await onAdjusted(); setMessage("Stock adjustment recorded."); })
        .catch(error => setMessage(error instanceof Error ? error.message : "Could not adjust stock."))
        .finally(() => setSaving(false));
    }}>
      <fieldset disabled={saving} className="space-y-2">
        <label className="block text-sm">Stock adjustment<input required type="number" min="-1000000" max="1000000" step="1" value={quantity} onChange={event => setQuantity(event.target.value)} placeholder="+5 received or -2 damaged" className="h-10 w-full rounded-md border bg-background px-3" /></label>
        <input required maxLength={500} aria-label="Stock adjustment reason" value={reason} onChange={event => setReason(event.target.value)} placeholder="Reason for adjustment" className="h-10 w-full rounded-md border bg-background px-3 text-sm" />
        <Button type="submit" disabled={!quantity || Number(quantity) === 0}>{saving ? "Saving…" : "Record adjustment"}</Button>
      </fieldset>
    </form> : null}
    {loading ? <p className="text-sm">Loading history…</p> : !items.length ? <p className="text-sm text-muted-foreground">No stock movements yet.</p> : <ul className="space-y-2">
      {items.map(item => <li key={item.id} className="rounded-md border p-3 text-xs">
        <p className="font-semibold">{item.type.replaceAll("_", " ")} · {item.quantity > 0 ? "+" : ""}{item.quantity} · Balance {item.balanceAfter}</p>
        <p>{item.reason}</p><p className="text-muted-foreground">{new Date(item.createdAt).toLocaleString()}</p>
      </li>)}
    </ul>}
    <div className="flex items-center justify-between gap-2 text-xs"><Button type="button" variant="outline" size="sm" disabled={loading || page <= 1} onClick={() => setPage(value => value - 1)}>Previous</Button><span>Page {page} of {pages}</span><Button type="button" variant="outline" size="sm" disabled={loading || page >= pages} onClick={() => setPage(value => value + 1)}>Next</Button></div>
  </section>;
}
