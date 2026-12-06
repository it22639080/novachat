"use client";

import * as React from "react";
import { Button } from "@novachat/ui";
import { orderStatusSchema, paymentStatusSchema, deliveryStatusSchema } from "@novachat/shared-types";
import { apiClient } from "@/lib/api-client";

export type ActionOrder = {
  id: string; status: string; paymentStatus: string; deliveryStatus: string; confirmedAt: string | null;
  dispatchedAt: string | null; conversationId: string | null;
  stockReviewRequired?: boolean;
  items: Array<{ id: string; name: string; productId: string | null; quantity: number; restockedQuantity: number }>;
};
type Conversation = { id: string; subject: string | null; whatsappAccount: { phoneNumberId: string; displayName: string | null; displayPhoneNumber: string } | null };
const field = "h-10 w-full rounded-md border bg-background px-3 text-sm";

export function OrderActions<T extends ActionOrder>({ order, tenantId, canManage, onSaved }: {
  order: T; tenantId: string; canManage: boolean; onSaved: (order: T | null, message: string) => Promise<void>;
}) {
  const [form, setForm] = React.useState({ status: order.status, paymentStatus: order.paymentStatus, deliveryStatus: order.deliveryStatus, note: "" });
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [conversations, setConversations] = React.useState<Conversation[]>([]);
  const [conversationId, setConversationId] = React.useState(order.conversationId ?? "");
  const [returns, setReturns] = React.useState<Record<string, string>>({});
  const [reason, setReason] = React.useState("");
  const restockRequest = React.useRef({ payload: "", id: "" });
  React.useEffect(() => {
    setForm({ status: order.status, paymentStatus: order.paymentStatus, deliveryStatus: order.deliveryStatus, note: "" });
  }, [order.status, order.paymentStatus, order.deliveryStatus]);
  React.useEffect(() => {
    if (!canManage) return;
    const controller = new AbortController();
    void apiClient.get<Conversation[]>(`/orders/${order.id}/confirmation-conversations`, { tenantId, signal: controller.signal })
      .then(items => { setConversations(items); setConversationId(current => items.some(item => item.id === current) ? current : items.length === 1 ? items[0]!.id : ""); })
      .catch(error => { if (!controller.signal.aborted) setError(error instanceof Error ? error.message : "Could not load customer conversations."); });
    return () => controller.abort();
  }, [order.id, tenantId, canManage]);

  async function mutate(action: () => Promise<{ order: T | null; message: string }>) {
    if (!canManage || busy) return;
    setBusy(true); setError(null);
    try { const result = await action(); await onSaved(result.order, result.message); }
    catch (error) { setError(error instanceof Error ? error.message : "Could not update the order."); }
    finally { setBusy(false); }
  }
  const conversation = conversations.find(item => item.id === conversationId);
  const simulated = !conversation?.whatsappAccount || conversation.whatsappAccount.phoneNumberId === "simulator";
  const terminal = ["CANCELLED", "REFUNDED"].includes(order.status);
  const restockable = Boolean(!order.stockReviewRequired && order.confirmedAt && (terminal || order.deliveryStatus === "RETURNED"));
  return <div className="space-y-4">
    {order.stockReviewRequired ? <p className="text-sm text-muted-foreground">This historical cancellation/return predates stock history. Review the opening stock balance and use Products → Stock history to record any correction.</p> : null}
    {error ? <p role="alert" className="text-sm text-red-500">{error}</p> : null}
    <form onSubmit={event => { event.preventDefault(); void mutate(async () => ({
      order: await apiClient.patch<T>(`/orders/${order.id}/status`, form, { tenantId }), message: "Order, payment and delivery status saved."
    })); }}>
      <fieldset disabled={!canManage || busy} className="space-y-3">
        <label className="block text-sm">Order status<select className={field} value={form.status} onChange={event => setForm({ ...form, status: event.target.value })}>
          {orderStatusSchema.options.map(value => <option key={value} value={value}>{value}</option>)}
        </select></label>
        <label className="block text-sm">Payment status<select className={field} value={form.paymentStatus} onChange={event => setForm({ ...form, paymentStatus: event.target.value })}>
          {paymentStatusSchema.options.map(value => <option key={value} value={value}>{value === "SUCCEEDED" ? "Payment received" : value}</option>)}
        </select></label>
        <label className="block text-sm">Delivery status<select className={field} value={form.deliveryStatus} onChange={event => setForm({ ...form, deliveryStatus: event.target.value })}>
          {deliveryStatusSchema.options.map(value => <option key={value} value={value}>{value}</option>)}
        </select></label>
        <input className={field} aria-label="Status change note" placeholder="Status change note (optional)" maxLength={1000} value={form.note} onChange={event => setForm({ ...form, note: event.target.value })} />
        <p className="text-xs text-muted-foreground">Record money you have received or refunded. This does not charge or refund the customer.</p>
        {form.status === "CANCELLED" && !terminal ? <p className="text-xs text-muted-foreground">Unshipped reserved stock is restored automatically. Dispatched goods must be received back below before restocking.</p> : null}
        <Button type="submit" className="w-full">{busy ? "Saving…" : "Save statuses"}</Button>
        {["DRAFT", "PENDING"].includes(order.status) ? <Button type="button" variant="outline" className="w-full" onClick={() => void mutate(async () => ({ order: await apiClient.post<T>(`/orders/${order.id}/confirm`, undefined, { tenantId }), message: "Order confirmed and stock reserved." }))}>Confirm order and reserve stock</Button> : null}
      </fieldset>
    </form>
    {canManage ? <fieldset disabled={busy || !order.confirmedAt || terminal} className="space-y-2 border-t pt-3">
      <label className="block text-sm">Confirmation conversation<select className={field} value={conversationId} onChange={event => setConversationId(event.target.value)}>
        <option value="">Select the customer's conversation</option>
        {conversations.map(item => <option key={item.id} value={item.id}>{item.whatsappAccount?.phoneNumberId === "simulator" || !item.whatsappAccount ? "Simulator" : item.whatsappAccount.displayName ?? "WhatsApp"} · {item.whatsappAccount?.displayPhoneNumber ?? item.subject ?? item.id.slice(0, 8)}</option>)}
      </select></label>
      {!conversations.length ? <p className="text-xs text-muted-foreground">No matching conversation. Ask the customer to message your connected WhatsApp number first.</p> : null}
      <Button type="button" variant="outline" className="w-full" disabled={!conversation} onClick={() => void mutate(async () => {
        const result = await apiClient.post<{ queued: boolean }>(`/orders/${order.id}/send-confirmation`, { channel: simulated ? "SIMULATOR" : "WHATSAPP", conversationId }, { tenantId });
        return { order: null, message: result.queued ? "WhatsApp confirmation queued. Check delivery status in Inbox." : "Confirmation added to the simulator conversation." };
      })}>{simulated && conversation ? "Add simulator confirmation" : "Send WhatsApp confirmation"}</Button>
    </fieldset> : null}
    {restockable ? <form className="space-y-2 border-t pt-3" onSubmit={event => {
      event.preventDefault();
      void mutate(async () => {
        const items = order.items.filter(item => item.productId && Number(returns[item.id] ?? 0) > 0).map(item => ({ itemId: item.id, quantity: Number(returns[item.id]) }));
        if (!items.length) throw new Error("Enter the quantity of saleable goods received back.");
        const payload = JSON.stringify({ items, reason });
        if (restockRequest.current.payload !== payload) restockRequest.current = { payload, id: crypto.randomUUID() };
        const updated = await apiClient.post<T>(`/orders/${order.id}/restock`, { requestId: restockRequest.current.id, items, reason }, { tenantId });
        setReturns({}); setReason(""); restockRequest.current = { payload: "", id: "" };
        return { order: updated, message: "Received goods restocked and added to stock history." };
      });
    }}>
      <h3 className="text-sm font-semibold">Receive returned goods</h3>
      <p className="text-xs text-muted-foreground">Enter only saleable goods physically received back. Previously restored quantities cannot be added twice.</p>
      <fieldset disabled={!canManage || busy} className="space-y-2">
        {order.items.filter(item => item.productId).map(item => <label key={item.id} className="block text-sm">{item.name} · {item.restockedQuantity}/{item.quantity} already restored
          <input type="number" min="0" step="1" max={item.quantity - item.restockedQuantity} className={field} aria-label={`Return quantity for ${item.name}`} value={returns[item.id] ?? "0"} onChange={event => setReturns({ ...returns, [item.id]: event.target.value })} />
        </label>)}
        <input required maxLength={500} className={field} aria-label="Restock reason" placeholder="Received goods / restock reason" value={reason} onChange={event => setReason(event.target.value)} />
        <Button type="submit" className="w-full">Receive and restock</Button>
      </fieldset>
    </form> : null}
  </div>;
}
