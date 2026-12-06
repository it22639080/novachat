"use client";
import * as React from "react";
import { Bell, BellOff } from "lucide-react";
import { Button } from "@novachat/ui";
import { apiClient } from "@/lib/api-client";
import { applicationServerKey, disablePhoneNotifications, existingPushSubscription, pushSupported } from "@/lib/phone-notifications";

type Config = { configured: boolean; publicKey: string | null };
export function PhoneNotifications({ tenantId }: { tenantId: string }) {
  const [config, setConfig] = React.useState<Config | null>(null);
  const [supported, setSupported] = React.useState(false);
  const [enabled, setEnabled] = React.useState(false);
  const [busy, setBusy] = React.useState(false);
  const [message, setMessage] = React.useState("");
  const [reload, setReload] = React.useState(0);
  React.useEffect(() => {
    const controller = new AbortController();
    const available = pushSupported();
    setSupported(available);
    void (async () => {
      try {
        const settings = await apiClient.get<Config>("/push/config", { tenantId, signal: controller.signal });
        if (controller.signal.aborted) return;
        setConfig(settings);
        if (available) {
          const subscription = await existingPushSubscription();
          if (subscription) {
            const result = await apiClient.post<{ enabled: boolean }>("/push/status", { endpoint: subscription.endpoint }, { tenantId, signal: controller.signal });
            if (!controller.signal.aborted) setEnabled(result.enabled && Notification.permission === "granted");
          }
        }
      } catch (error) { if (!controller.signal.aborted) setMessage(error instanceof Error ? error.message : "Could not load phone notification settings."); }
    })();
    return () => controller.abort();
  }, [tenantId, reload]);

  async function enable() {
    if (!config?.publicKey || busy) return;
    setBusy(true); setMessage("");
    let created: PushSubscription | null = null;
    try {
      // Must run directly from this button tap, especially on iOS.
      const permission = await Notification.requestPermission();
      if (permission !== "granted") { setMessage("Notifications are blocked or not allowed yet. Allow them in your phone/browser settings, then try again."); return; }
      await navigator.serviceWorker.register("/sw.js", { scope: "/", updateViaCache: "none" });
      const registration = await navigator.serviceWorker.ready;
      // Start a fresh browser subscription when changing workspace/account or VAPID keys.
      if (await registration.pushManager.getSubscription()) await disablePhoneNotifications();
      const subscription = await registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: applicationServerKey(config.publicKey) });
      created = subscription;
      await apiClient.post("/push/subscribe", subscription.toJSON(), { tenantId });
      setEnabled(true);
      setMessage("Enabled for this workspace on this phone. New personal notifications can arrive while the dashboard is closed.");
    } catch (error) {
      if (created) await created.unsubscribe().catch(() => undefined);
      setMessage(error instanceof Error ? error.message : "Could not enable phone notifications.");
    } finally { setBusy(false); }
  }
  async function disable() {
    setBusy(true); setMessage("");
    try { await disablePhoneNotifications(); setEnabled(false); setMessage("Notifications turned off on this phone."); }
    catch { setEnabled(false); setMessage("Could not finish updating the server. Check your connection; you can also block notifications in browser settings."); }
    finally { setBusy(false); }
  }
  async function test() {
    try {
      const registration = await navigator.serviceWorker.ready;
      await registration.showNotification("NovaChat test", { body: "Notifications are allowed on this phone.", icon: "/icons/icon-192.png", tag: "novachat-local-test", data: { url: "/notifications" } });
      setMessage("Phone permission test shown. New workspace alerts also need your notification server running.");
    } catch { setMessage("Could not show the test. Check your phone notification settings."); }
  }
  async function testServer() {
    if (busy) return;
    setBusy(true); setMessage("");
    try {
      await apiClient.post("/push/test", undefined, { tenantId });
      setMessage("Server test queued for your enabled devices in this workspace. Minimize the app and check the notification panel. The worker checks about every 15 seconds; arrival is not yet confirmed.");
    } catch (error) { setMessage(error instanceof Error ? error.message : "Could not queue the server delivery test."); }
    finally { setBusy(false); }
  }
  return <section className="rounded-xl border bg-card p-5 space-y-4">
    <div><h2 className="font-semibold">Phone notifications</h2><p className="mt-1 text-sm text-muted-foreground">Receive your workspace alerts in your phone notification panel. Customer details stay inside NovaChat.</p></div>
    <p className="text-sm text-muted-foreground">iPhone/iPad: use iOS 16.4 or later, choose Share → Add to Home Screen, then open NovaChat from that icon. Android: open in a supported browser such as Chrome. Use your secure HTTPS website address.</p>
    {!supported ? <p className="text-sm">Push notifications are unavailable here. On iPhone, open the Home Screen app. On a phone, an ordinary HTTP or local network address will not work.</p> : null}
    {config && !config.configured ? <p className="text-sm">Your platform administrator needs to finish phone notification setup.</p> : null}
    <p className="text-sm">{enabled ? "Enabled for this workspace on this device." : "Not enabled for this workspace on this device."} Enabling another workspace moves this device's alerts to that workspace. Signing out turns them off.</p>
    <div className="flex flex-wrap gap-2">
      {enabled ? <><Button variant="outline" disabled={busy} onClick={() => void disable()}><BellOff className="h-4 w-4" />Turn off</Button><Button variant="outline" onClick={() => void test()}>Test on this phone</Button></> : <Button disabled={busy || !supported || !config?.configured} onClick={() => void enable()}><Bell className="h-4 w-4" />{busy ? "Enabling..." : "Enable on this phone"}</Button>}
      {!config && message ? <Button variant="outline" onClick={() => { setMessage(""); setReload(value => value + 1); }}>Retry</Button> : null}
      {enabled ? <Button variant="outline" disabled={busy} onClick={() => void testServer()}>Test server delivery</Button> : null}
    </div>
    {message ? <p role="status" className="text-sm">{message}</p> : null}
  </section>;
}
