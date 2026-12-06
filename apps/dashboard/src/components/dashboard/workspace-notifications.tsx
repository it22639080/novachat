"use client";
import * as React from "react";
import Link from "next/link";
import { apiClient } from "@/lib/api-client";

type Notice = { id: string; title: string; body: string | null; createdAt: string };
export function WorkspaceNotifications({
  tenantId,
  close
}: {
  tenantId: string;
  close: () => void;
}) {
  const [items, setItems] = React.useState<Notice[]>([]);
  const [loading, setLoading] = React.useState(true);
  const [error, setError] = React.useState<string | null>(null);
  React.useEffect(() => {
    const controller = new AbortController();
    void apiClient
      .get<Notice[]>("/notifications", { tenantId, signal: controller.signal })
      .then((result) => {
        if (!controller.signal.aborted) setItems(result);
      })
      .catch((err) => {
        if (!controller.signal.aborted)
          setError(err instanceof Error ? err.message : "Could not load notifications.");
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [tenantId]);
  return (
    <div className="mt-3 max-h-96 space-y-3 overflow-y-auto">
      {loading ? (
        <p role="status" className="text-sm text-muted-foreground">
          Loading notifications...
        </p>
      ) : error ? (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      ) : !items.length ? (
        <p className="text-sm text-muted-foreground">
          No notifications for you in this workspace yet.
        </p>
      ) : (
        items.map((item) => (
          <div key={item.id} className="rounded-lg border bg-background p-3">
            <p className="text-sm font-medium">{item.title}</p>
            {item.body ? <p className="mt-1 text-sm text-muted-foreground">{item.body}</p> : null}
            <p className="mt-2 text-xs text-muted-foreground">
              {new Date(item.createdAt).toLocaleString()}
            </p>
          </div>
        ))
      )}
      <Link href="/notifications" onClick={close} className="inline-block text-sm underline">
        Phone notifications & settings
      </Link>
    </div>
  );
}
