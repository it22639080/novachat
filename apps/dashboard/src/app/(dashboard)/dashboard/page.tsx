"use client";

import * as React from "react";
import Link from "next/link";
import dynamic from "next/dynamic";
import {
  ArrowRight,
  Bot,
  CalendarDays,
  CircleDollarSign,
  Inbox,
  MessageSquareText,
  Plus,
  RefreshCw,
  ShoppingBag,
  Sparkles,
  UserPlus,
  Users
} from "lucide-react";
import type { DashboardOverview } from "@novachat/shared-types";
import { Button, Card, CardContent, CardDescription, CardHeader, CardTitle } from "@novachat/ui";
import { useAuth } from "@/components/auth/auth-provider";
import { ChartLoading } from "@/components/dashboard/chart-loading";
import { FeatureCard } from "@/components/dashboard/feature-card";
import { LoadingSkeleton } from "@/components/dashboard/loading-skeleton";
import { PageHeader } from "@/components/dashboard/page-header";
import { StatCard } from "@/components/dashboard/stat-card";
import { StatusBadge } from "@/components/dashboard/status-badge";
import { apiClient } from "@/lib/api-client";
import { AutomationSetup } from "@/components/dashboard/automation-setup";

const ChartCard = dynamic(
  () => import("@/components/dashboard/chart-card").then((module) => module.ChartCard),
  {
    loading: () => <ChartLoading />
  }
);

const campaignLabels: Record<string, string> = {
  PENDING: "Pending",
  SENT: "Sent",
  DELIVERED: "Delivered",
  READ: "Read",
  REPLIED: "Replied",
  FAILED: "Failed",
  OPTED_OUT: "Opted out"
};
const stageColors = ["bg-sky-500", "bg-violet-500", "bg-amber-500", "bg-emerald-500"];

export default function DashboardPage() {
  const { activeTenant } = useAuth();
  // A workspace switch unmounts all old data and in-flight updates.
  return activeTenant ? (
    <TenantDashboard key={activeTenant.id} tenantId={activeTenant.id} />
  ) : (
    <p>Select a workspace to view its dashboard.</p>
  );
}

function TenantDashboard({ tenantId }: { tenantId: string }) {
  const { user, activeTenant } = useAuth();
  const [data, setData] = React.useState<DashboardOverview | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  const [loading, setLoading] = React.useState(true);
  const pending = React.useRef<AbortController | null>(null);
  const refresh = React.useCallback(async () => {
    pending.current?.abort();
    const controller = new AbortController();
    pending.current = controller;
    setLoading(true);
    setError(null);
    try {
      const result = await apiClient.get<DashboardOverview>("/dashboard/overview", {
        tenantId,
        signal: controller.signal
      });
      if (!controller.signal.aborted) setData(result);
    } catch (err) {
      if (!controller.signal.aborted) {
        setData(null);
        setError(
          err instanceof Error ? err.message : "Unable to load the dashboard. Please try again."
        );
      }
    } finally {
      if (!controller.signal.aborted) setLoading(false);
    }
  }, [tenantId]);

  React.useEffect(() => {
    void refresh();
    return () => pending.current?.abort();
  }, [refresh]);

  const totalPipeline = data?.pipeline.reduce((sum, stage) => sum + stage.count, 0) ?? 0;
  const totalRecipients = data?.campaigns.reduce((sum, group) => sum + group.count, 0) ?? 0;

  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow={activeTenant?.name ?? "Your workspace"}
        title={`Welcome back${user?.name ? `, ${user.name.split(" ")[0]}` : ""}.`}
        description="A clear view of your business. A little more room to grow."
        action={
          <div className="flex flex-wrap gap-2">
            <Button variant="outline" onClick={() => void refresh()} disabled={loading}>
              <RefreshCw className="h-4 w-4" />
              {loading ? "Loading..." : "Refresh"}
            </Button>
            <Button asChild>
              <Link href="/settings">
                <Plus className="h-4 w-4" />
                Connect WhatsApp
              </Link>
            </Button>
          </div>
        }
        meta={
          data ? (
            <>
              <StatusBadge tone="info">Workspace data</StatusBadge>
              <span className="text-xs text-muted-foreground">
                Updated {new Date(data.generatedAt).toLocaleString()} · Reporting days use UTC
              </span>
            </>
          ) : null
        }
      />
      {error ? (
        <div role="alert" className="rounded-lg border border-destructive/30 bg-card p-5">
          <p className="text-sm text-destructive">{error}</p>
          <Button className="mt-3" variant="outline" onClick={() => void refresh()}>
            Retry
          </Button>
        </div>
      ) : null}
      {loading && !data ? (
        <div role="status" aria-label="Loading dashboard">
          <LoadingSkeleton />
        </div>
      ) : null}
      {data ? (
        <>
          <section className="nova-overview-banner" aria-label="Workspace overview">
            <div className="relative z-10">
              <div className="flex items-center gap-2 text-[10px] font-semibold tracking-widest">
                <Sparkles size={14} /> EVERYTHING, A LITTLE MORE CONNECTED
              </div>
              <h2>Your next chapter starts here.</h2>
              <p>
                {data.setup.connectedWhatsAppAccounts
                  ? `${data.totals.openConversations} open conversations. Bring your customers, team, and next great idea together.`
                  : "Connect your WhatsApp, shape your assistant, and make more time for the work you love."}
              </p>
            </div>
            <div className="nova-banner-mark" aria-hidden="true" />
            <Button asChild className="nova-banner-action">
              <Link href={data.setup.connectedWhatsAppAccounts ? "/inbox" : "/settings"}>
                {data.setup.connectedWhatsAppAccounts ? "Go to inbox" : "Set up your workspace"}
                <ArrowRight size={16} />
              </Link>
            </Button>
          </section>
          <p className="text-xs text-muted-foreground">
            Last 30 days: {data.period.from.slice(0, 10)} to {data.period.to.slice(0, 10)}. Current
            totals are labelled separately.
          </p>
          <div className="nova-stats-grid grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
            <StatCard
              title="New conversations"
              value={data.totals.conversations.toLocaleString()}
              detail="Created in the last 30 days"
              icon={MessageSquareText}
            />
            <StatCard
              title="AI replies sent"
              value={data.totals.aiRepliesSent.toLocaleString()}
              detail="Sent, delivered, or read · last 30 days"
              icon={Bot}
              tone="green"
            />
            <StatCard
              title="New leads"
              value={data.totals.leads.toLocaleString()}
              detail="Created in the last 30 days"
              icon={UserPlus}
              tone="purple"
            />
            <StatCard
              title="Orders created"
              value={data.totals.orders.toLocaleString()}
              detail="All order statuses · last 30 days"
              icon={ShoppingBag}
              tone="amber"
            />
            <StatCard
              title="Paid order value"
              value={
                data.paidOrders.length
                  ? data.paidOrders
                      .map(
                        (row) =>
                          row.currency +
                          " " +
                          row.amount.toLocaleString(undefined, {
                            minimumFractionDigits: 2,
                            maximumFractionDigits: 2
                          })
                      )
                      .join(" / ")
                  : "No paid orders"
              }
              detail="Orders created in period; excludes cancelled/refunded"
              icon={CircleDollarSign}
              tone="green"
            />
            <StatCard
              title="Appointments"
              value={data.totals.appointments.toLocaleString()}
              detail="Starting in last 30 days; excludes cancelled"
              icon={CalendarDays}
              tone="purple"
            />
            <StatCard
              title="Customers"
              value={data.totals.customers.toLocaleString()}
              detail="Current total"
              icon={Users}
            />
            <StatCard
              title="Open conversations"
              value={data.totals.openConversations.toLocaleString()}
              detail="Currently open or pending"
              icon={Inbox}
              tone="amber"
            />
          </div>
          <div className="grid gap-4 xl:grid-cols-[1.45fr_0.85fr]">
            <ChartCard
              title="The conversation, in numbers"
              description="New conversations and leads · last 7 days, UTC"
              data={data.activity}
            />
            <Card>
              <CardHeader>
                <CardTitle>Lead pipeline summary</CardTitle>
                <CardDescription>Current open leads by stage.</CardDescription>
              </CardHeader>
              <CardContent className="space-y-4">
                {totalPipeline === 0 ? (
                  <p className="text-sm text-muted-foreground">
                    No open leads yet.{" "}
                    <Link className="underline" href="/leads">
                      Open Leads CRM
                    </Link>
                  </p>
                ) : null}
                {data.pipeline.map((stage, index) => (
                  <div key={stage.id}>
                    <div className="flex items-center justify-between gap-2 text-sm">
                      <span className="font-medium">{stage.name}</span>
                      <span className="text-muted-foreground">{stage.count} leads</span>
                    </div>
                    <div className="mt-2 h-2 rounded-full bg-muted">
                      <div
                        className={
                          stageColors[index % stageColors.length] +
                          " h-2 rounded-full transition-[width] duration-700"
                        }
                        style={{
                          width:
                            (totalPipeline ? Math.round((stage.count / totalPipeline) * 100) : 0) +
                            "%"
                        }}
                      />
                    </div>
                  </div>
                ))}
              </CardContent>
            </Card>
          </div>
          <div className="grid gap-4 xl:grid-cols-[1fr_420px]">
            <Card>
              <CardHeader className="md:flex-row md:items-start md:justify-between">
                <div>
                  <CardTitle>Recent conversations</CardTitle>
                  <CardDescription>Latest activity across your workspace inbox.</CardDescription>
                </div>
                <Button asChild variant="outline" size="sm">
                  <Link href="/inbox">
                    Open inbox
                    <ArrowRight className="h-4 w-4" />
                  </Link>
                </Button>
              </CardHeader>
              <CardContent className="space-y-3">
                {!data.recentConversations.length ? (
                  <p className="py-8 text-center text-sm text-muted-foreground">
                    No conversations yet. Incoming WhatsApp or simulator messages will appear here.
                  </p>
                ) : null}
                {data.recentConversations.map((conversation) => (
                  <div
                    key={conversation.id}
                    className="flex flex-col gap-3 rounded-lg border bg-background p-4 sm:flex-row sm:items-center sm:justify-between"
                  >
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <p className="font-medium">{conversation.customer}</p>
                        <StatusBadge tone={conversation.humanHandover ? "warning" : "info"}>
                          {conversation.humanHandover
                            ? "Human handover"
                            : conversation.status.toLowerCase()}
                        </StatusBadge>
                      </div>
                      <p className="mt-1 break-words text-sm text-muted-foreground">
                        {conversation.preview}
                      </p>
                    </div>
                    <div className="shrink-0 text-xs text-muted-foreground">
                      {conversation.channel}
                      <br />
                      {new Date(conversation.lastMessageAt).toLocaleString()}
                    </div>
                  </div>
                ))}
              </CardContent>
            </Card>
            <div className="space-y-4">
              <Card>
                <CardHeader>
                  <CardTitle>Campaign delivery</CardTitle>
                  <CardDescription>
                    Current status of recipients added in the last 30 days.
                  </CardDescription>
                </CardHeader>
                <CardContent className="space-y-3">
                  {!totalRecipients ? (
                    <p className="text-sm text-muted-foreground">
                      No campaign recipients in this period.
                    </p>
                  ) : (
                    data.campaigns.map((group) => (
                      <div key={group.status}>
                        <div className="flex justify-between text-sm">
                          <span>{campaignLabels[group.status] ?? group.status}</span>
                          <span>
                            {group.count.toLocaleString()} / {totalRecipients.toLocaleString()}
                          </span>
                        </div>
                        <div className="mt-2 h-2 rounded-full bg-muted">
                          <div
                            className={
                              "h-2 rounded-full " +
                              (group.status === "FAILED" ? "bg-red-500" : "bg-sky-500")
                            }
                            style={{
                              width: Math.round((group.count / totalRecipients) * 100) + "%"
                            }}
                          />
                        </div>
                      </div>
                    ))
                  )}
                  <Link href="/campaigns" className="inline-block text-sm underline">
                    View campaigns
                  </Link>
                </CardContent>
              </Card>
              <AutomationSetup setup={data.setup} />
            </div>
          </div>
          <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
            <FeatureCard
              icon={Bot}
              title="AI assistant"
              description="Manage assistant instructions, approved knowledge, and human handover."
              action="Configure AI"
              href="/ai-assistant"
            />
            <FeatureCard
              icon={MessageSquareText}
              title="Inbox operations"
              description="Read messages and manage team assignments and human handovers."
              action="Open inbox"
              href="/inbox"
            />
            <FeatureCard
              icon={ShoppingBag}
              title="Orders"
              description="Review customer orders, payments, and fulfilment."
              action="View orders"
              href="/orders"
            />
          </div>
        </>
      ) : null}
    </div>
  );
}
