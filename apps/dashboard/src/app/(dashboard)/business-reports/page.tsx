"use client";

import * as React from "react";
import Link from "next/link";
import {
  CalendarDays,
  Clipboard,
  MessageCircle,
  Package,
  RefreshCw,
  ShoppingBag
} from "lucide-react";
import type { BusinessReport } from "@novachat/shared-types";
import { Button, Card, CardContent, CardHeader, CardTitle } from "@novachat/ui";
import { useAuth } from "@/components/auth/auth-provider";
import { PageHeader } from "@/components/dashboard/page-header";
import { StatCard } from "@/components/dashboard/stat-card";
import { apiClient } from "@/lib/api-client";

export default function BusinessReportsPage() {
  const { activeTenant } = useAuth();
  return activeTenant ? (
    <DailyReport key={activeTenant.id} tenantId={activeTenant.id} />
  ) : (
    <p>Select a workspace first.</p>
  );
}
function DailyReport({ tenantId }: { tenantId: string }) {
  const [date, setDate] = React.useState("");
  const [report, setReport] = React.useState<BusinessReport | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  const [loading, setLoading] = React.useState(true);
  const [notice, setNotice] = React.useState<string | null>(null);
  const [reload, setReload] = React.useState(0);
  React.useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setError(null);
    setReport(null);
    void apiClient
      .get<BusinessReport>(`/business/report${date ? `?date=${encodeURIComponent(date)}` : ""}`, {
        tenantId,
        signal: controller.signal
      })
      .then((result) => {
        if (!controller.signal.aborted) setReport(result);
      })
      .catch((err) => {
        if (!controller.signal.aborted)
          setError(err instanceof Error ? err.message : "Could not load report.");
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [date, reload, tenantId]);
  const money =
    report?.paidOrderValue
      .map(
        (row) =>
          `${row.currency} ${row.amount.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
      )
      .join(" / ") || "No paid orders";
  const text = report
    ? `${report.businessName} — Daily report\n${report.date} (${report.timezone})\nOrders created: ${report.ordersCreated}\nPaid value of orders created that day: ${money}\nAppointments: ${report.appointments}\nUnanswered inquiries from that day (currently waiting): ${report.unansweredInquiries}\nPending orders now: ${report.pendingOrders}\nLow-stock items now: ${report.lowStockTotal}\nTop paid order items: ${report.popularProducts.map((item) => `${item.name} (${item.quantity})`).join(", ") || "None"}`
    : "";
  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow="Business management"
        title="Daily business report"
        description="Orders, appointments, inquiries and stock from your saved business records."
        action={
          <Button
            variant="outline"
            disabled={loading}
            onClick={() => setReload((value) => value + 1)}
          >
            <RefreshCw className="h-4 w-4" />
            Refresh
          </Button>
        }
      />
      <div className="flex flex-wrap items-center gap-3">
        <label className="text-sm">
          Reporting date
          <input
            className="ml-3 rounded-md border bg-card px-3 py-2"
            type="date"
            value={date || report?.date || ""}
            onChange={(event) => setDate(event.target.value)}
          />
        </label>
        {report ? (
          <span className="text-sm text-muted-foreground">
            {report.timezone} · Updated {new Date(report.generatedAt).toLocaleTimeString()}
          </span>
        ) : null}
      </div>
      {error ? (
        <p role="alert" className="rounded-lg border p-4 text-destructive">
          {error}
        </p>
      ) : null}
      {loading ? <p role="status">Loading report...</p> : null}
      {notice ? (
        <p role="status" className="text-sm">
          {notice}
        </p>
      ) : null}
      {report ? (
        <>
          <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
            <StatCard
              title="Orders created"
              value={String(report.ordersCreated)}
              detail="On the selected reporting date"
              icon={ShoppingBag}
            />
            <StatCard
              title="Appointments"
              value={String(report.appointments)}
              detail="Starting that day; excludes cancelled"
              icon={CalendarDays}
              tone="purple"
            />
            <StatCard
              title="Unanswered inquiries"
              value={String(report.unansweredInquiries)}
              detail="Latest message that day; still awaiting reply"
              icon={MessageCircle}
              tone="amber"
            />
            <StatCard
              title="Pending orders now"
              value={String(report.pendingOrders)}
              detail="Draft through paid; not delivered"
              icon={Package}
              tone="green"
            />
          </div>
          <Card>
            <CardHeader>
              <CardTitle>Paid order value</CardTitle>
            </CardHeader>
            <CardContent>
              <p className="text-2xl font-semibold">{money}</p>
              <p className="mt-2 text-sm text-muted-foreground">
                Current paid value of orders created on {report.date}. Cancelled and refunded orders
                are excluded. Currencies are kept separate; this is not a cash-receipts report.
              </p>
            </CardContent>
          </Card>
          <div className="grid gap-5 lg:grid-cols-2">
            <Card>
              <CardHeader>
                <CardTitle>Popular paid order items</CardTitle>
              </CardHeader>
              <CardContent>
                {report.popularProducts.length ? (
                  <ul className="space-y-3">
                    {report.popularProducts.map((item) => (
                      <li key={item.name} className="flex justify-between gap-4 text-sm">
                        <span>{item.name}</span>
                        <strong>{item.quantity} sold</strong>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="text-sm text-muted-foreground">
                    No paid order items for this date.
                  </p>
                )}
              </CardContent>
            </Card>
            <Card>
              <CardHeader>
                <CardTitle>Low stock now</CardTitle>
              </CardHeader>
              <CardContent>
                <p className="mb-4 text-sm text-muted-foreground">
                  {report.lowStockTotal} items have 5 or fewer units. Showing up to 15.
                </p>
                {report.lowStock.map((item) => (
                  <div key={item.id} className="flex justify-between gap-4 border-t py-3 text-sm">
                    <span>
                      {[item.name, item.color, item.size, item.sku].filter(Boolean).join(" / ")}
                    </span>
                    <strong>{item.stockQuantity}</strong>
                  </div>
                ))}
                <Link href="/products" className="mt-3 inline-block text-sm underline">
                  Manage stock
                </Link>
              </CardContent>
            </Card>
          </div>
          <Card>
            <CardHeader>
              <CardTitle>Share this report</CardTitle>
            </CardHeader>
            <CardContent>
              <div className="flex flex-wrap gap-3">
                <Button
                  variant="outline"
                  onClick={() => {
                    void navigator.clipboard
                      .writeText(text)
                      .then(() => setNotice("Report copied."))
                      .catch(() =>
                        setNotice("Copy was unavailable. Use the WhatsApp share button.")
                      );
                  }}
                >
                  <Clipboard className="h-4 w-4" />
                  Copy report
                </Button>
                <Button asChild>
                  <a
                    href={`https://wa.me/?text=${encodeURIComponent(text)}`}
                    target="_blank"
                    rel="noopener noreferrer"
                  >
                    <MessageCircle className="h-4 w-4" />
                    Share on WhatsApp
                  </a>
                </Button>
              </div>
              <p className="mt-4 text-sm text-muted-foreground">
                You choose the recipient and send the message in WhatsApp. Automatic scheduled
                reports are not enabled.
              </p>
            </CardContent>
          </Card>
        </>
      ) : null}
    </div>
  );
}
