"use client";
import * as React from "react";
import { dateTimeInTimeZone, zonedTimeCandidates } from "@novachat/shared-types";
import { Button } from "@novachat/ui";
import { apiClient } from "@/lib/api-client";

export function AppointmentReschedule({ appointment, tenantId, canManage, onSaved }: {
  appointment: { id: string; startsAt: string; endsAt: string; timezone: string; status: string; staffUserId: string | null };
  tenantId: string; canManage: boolean; onSaved: () => Promise<void>;
}) {
  const [time, setTime] = React.useState(dateTimeInTimeZone(new Date(appointment.startsAt), appointment.timezone).slice(0, 16));
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  return <form className="space-y-2 rounded-md border p-3" onSubmit={event => {
    event.preventDefault(); if (!canManage || busy) return;
    setError(null);
    const candidates = zonedTimeCandidates(time.slice(0, 10), time.slice(11, 16), appointment.timezone);
    if (candidates.length !== 1) { setError("Choose an unambiguous, valid time in this timezone."); return; }
    const start = candidates[0]!;
    const duration = new Date(appointment.endsAt).getTime() - new Date(appointment.startsAt).getTime();
    setBusy(true);
    void apiClient.patch(`/appointments/${appointment.id}`, { startsAt: start.toISOString(), endsAt: new Date(start.getTime() + duration).toISOString() }, { tenantId })
      .then(onSaved).catch(error => setError(error instanceof Error ? error.message : "Could not reschedule."))
      .finally(() => setBusy(false));
  }}>
    <fieldset disabled={busy || !canManage || !["SCHEDULED", "CONFIRMED"].includes(appointment.status)} className="space-y-2">
      <label className="block text-sm">Reschedule ({appointment.timezone})<input required type="datetime-local" value={time} onChange={event => setTime(event.target.value)} className="mt-1 h-10 w-full rounded-md border bg-background px-2" /></label>
      <p className="text-xs text-muted-foreground">Keeps the staff member and duration. Conflicting bookings are rejected. Schedule a new reminder after changing the time.</p>
      <Button type="submit" variant="outline" disabled={busy}>{busy ? "Saving…" : "Reschedule appointment"}</Button>
    </fieldset>
    {error ? <p role="alert" className="text-sm text-red-500">{error}</p> : null}
  </form>;
}
