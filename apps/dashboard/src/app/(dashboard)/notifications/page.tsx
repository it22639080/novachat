"use client";
import * as React from "react";
import { useAuth } from "@/components/auth/auth-provider";
import { PhoneNotifications } from "@/components/dashboard/phone-notifications";
import { WorkspaceNotifications } from "@/components/dashboard/workspace-notifications";
import { PageHeader } from "@/components/dashboard/page-header";
export default function NotificationsPage() {
  const { activeTenant, tenants } = useAuth();
  const [target, setTarget] = React.useState<string | null>(null);
  React.useEffect(() => { setTarget(new URLSearchParams(window.location.search).get("workspace")); }, []);
  const otherWorkspace = target && target !== activeTenant?.id;
  return <div className="space-y-6">
    <PageHeader title="Notifications" description="Your workspace activity and phone notification settings." />
    {otherWorkspace ? <p role="status" className="rounded-xl border p-4">This alert belongs to {tenants.find(item => item.id === target)?.name ?? "another workspace"}. Select that workspace from the workspace menu to view it. If you no longer have access, its notifications cannot be opened.</p> : null}
    {activeTenant ? <><PhoneNotifications key={`push-${activeTenant.id}`} tenantId={activeTenant.id} /><section className="rounded-xl border bg-card p-5"><h2 className="font-semibold">Recent notifications</h2><WorkspaceNotifications key={activeTenant.id} tenantId={activeTenant.id} close={() => undefined} /></section></> : <p>Select a workspace to continue.</p>}
  </div>;
}
