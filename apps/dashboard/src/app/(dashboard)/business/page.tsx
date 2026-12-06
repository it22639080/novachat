"use client";

import * as React from "react";
import Link from "next/link";
import { Globe, Save, ShoppingBag, CalendarDays, Bot } from "lucide-react";
import {
  businessProfileSchema,
  type BusinessProfileInput,
  type BusinessProfileView
} from "@novachat/shared-types";
import { Button, Card, CardContent, CardHeader, CardTitle } from "@novachat/ui";
import { useAuth } from "@/components/auth/auth-provider";
import { apiClient } from "@/lib/api-client";
import { PageHeader } from "@/components/dashboard/page-header";

const fieldClass = "mt-2 w-full rounded-md border bg-background px-3 py-2 text-sm";
export default function BusinessPage() {
  const { activeTenant } = useAuth();
  return activeTenant ? (
    <BusinessEditor key={activeTenant.id} tenantId={activeTenant.id} />
  ) : (
    <p>Select a workspace first.</p>
  );
}
function BusinessEditor({ tenantId }: { tenantId: string }) {
  const { user, activeTenant, hasPermission } = useAuth();
  const canEdit = Boolean(
    user?.isSuperAdmin || (activeTenant?.role !== "VIEWER" && hasPermission("tenant.manage"))
  );
  const [saved, setSaved] = React.useState<BusinessProfileView | null>(null);
  const [form, setForm] = React.useState<BusinessProfileInput | null>(null);
  const [message, setMessage] = React.useState<string | null>(null);
  const [saving, setSaving] = React.useState(false);
  const [reload, setReload] = React.useState(0);
  React.useEffect(() => {
    const controller = new AbortController();
    setMessage(null);
    void apiClient
      .get<BusinessProfileView>("/business/profile", { tenantId, signal: controller.signal })
      .then((result) => {
        if (!controller.signal.aborted) {
          setSaved(result);
          setForm(businessProfileSchema.parse(result));
        }
      })
      .catch((error) => {
        if (!controller.signal.aborted)
          setMessage(error instanceof Error ? error.message : "Could not load business profile.");
      });
    return () => controller.abort();
  }, [tenantId, reload]);

  async function save(event: React.FormEvent) {
    event.preventDefault();
    if (!canEdit || !form || saving) return;
    const parsed = businessProfileSchema.safeParse(form);
    if (!parsed.success) {
      setMessage(parsed.error.issues.map((issue) => issue.message).join(" "));
      return;
    }
    setSaving(true);
    setMessage(null);
    try {
      const result = await apiClient.put<BusinessProfileView>("/business/profile", parsed.data, {
        tenantId
      });
      setSaved(result);
      setForm(businessProfileSchema.parse(result));
      setMessage(
        result.isPublished
          ? "Website published. Active products and services appear automatically."
          : "Draft saved. Your website is not public."
      );
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Could not save business profile.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow="Business digitalization"
        title="Your business website"
        description="Give customers one place to discover your products and services, then order or book through WhatsApp."
        action={
          saved?.isPublished ? (
            <Button asChild variant="outline">
              <Link href={saved.publicPath} target="_blank" rel="noopener noreferrer">
                <Globe className="h-4 w-4" />
                Open website
              </Link>
            </Button>
          ) : undefined
        }
      />
      {message ? (
        <div role="status" className="rounded-lg border bg-card p-4 text-sm">
          {message}
        </div>
      ) : null}
      {!form || !saved ? (
        <div className="rounded-lg border p-6">
          <p>{message ? "Business profile unavailable." : "Loading business profile..."}</p>
          {message ? (
            <Button className="mt-3" onClick={() => setReload((value) => value + 1)}>
              Retry
            </Button>
          ) : null}
        </div>
      ) : (
        <div className="grid gap-6 xl:grid-cols-[minmax(0,1fr)_340px]">
          <Card>
            <CardHeader>
              <CardTitle>Website details</CardTitle>
            </CardHeader>
            <CardContent>
              <form onSubmit={save}>
                <fieldset disabled={!canEdit || saving} className="space-y-5">
                  <label className="block text-sm font-medium">
                    Business name
                    <input
                      required
                      minLength={2}
                      maxLength={160}
                      className={fieldClass}
                      value={form.displayName}
                      onChange={(event) => setForm({ ...form, displayName: event.target.value })}
                    />
                  </label>
                  <div className="grid gap-4 sm:grid-cols-2">
                    <label className="block text-sm font-medium">
                      Website layout
                      <select
                        className={fieldClass}
                        value={form.businessType}
                        onChange={(event) =>
                          setForm({
                            ...form,
                            businessType: event.target.value as BusinessProfileInput["businessType"]
                          })
                        }
                      >
                        <option value="MIXED">Products and services</option>
                        <option value="RETAIL">Product catalog</option>
                        <option value="SERVICES">Services and bookings</option>
                      </select>
                    </label>
                    <label className="block text-sm font-medium">
                      Colour theme
                      <select
                        className={fieldClass}
                        value={form.theme}
                        onChange={(event) =>
                          setForm({
                            ...form,
                            theme: event.target.value as BusinessProfileInput["theme"]
                          })
                        }
                      >
                        <option value="EMERALD">Emerald</option>
                        <option value="BLUE">Blue</option>
                        <option value="VIOLET">Violet</option>
                      </select>
                    </label>
                  </div>
                  <label className="block text-sm font-medium">
                    Headline
                    <input
                      maxLength={180}
                      className={fieldClass}
                      placeholder="Everyday essentials, personal service."
                      value={form.headline}
                      onChange={(event) => setForm({ ...form, headline: event.target.value })}
                    />
                  </label>
                  <label className="block text-sm font-medium">
                    About your business
                    <textarea
                      maxLength={4000}
                      rows={5}
                      className={fieldClass}
                      value={form.description}
                      onChange={(event) => setForm({ ...form, description: event.target.value })}
                    />
                  </label>
                  <label className="block text-sm font-medium">
                    Logo URL
                    <input
                      type="url"
                      className={fieldClass}
                      placeholder="https://..."
                      value={form.logoUrl ?? ""}
                      onChange={(event) =>
                        setForm({ ...form, logoUrl: event.target.value || null })
                      }
                    />
                  </label>
                  <label className="block text-sm font-medium">
                    WhatsApp account
                    <select
                      className={fieldClass}
                      value={form.whatsappAccountId ?? ""}
                      onChange={(event) =>
                        setForm({ ...form, whatsappAccountId: event.target.value || null })
                      }
                    >
                      <option value="">Select a connected account</option>
                      {saved.accounts.map((account) => (
                        <option key={account.id} value={account.id}>
                          {account.label} — {account.status}
                        </option>
                      ))}
                    </select>
                  </label>
                  <p className="text-sm text-muted-foreground">
                    Connect your number in{" "}
                    <Link href="/settings" className="underline">
                      Settings
                    </Link>
                    . Visitors can review details before sending a WhatsApp message.
                  </p>
                  <label className="block text-sm font-medium">
                    Public contact email
                    <input
                      type="email"
                      className={fieldClass}
                      value={form.contactEmail ?? ""}
                      onChange={(event) =>
                        setForm({ ...form, contactEmail: event.target.value || null })
                      }
                    />
                  </label>
                  <label className="block text-sm font-medium">
                    Business address
                    <textarea
                      rows={2}
                      maxLength={500}
                      className={fieldClass}
                      value={form.address}
                      onChange={(event) => setForm({ ...form, address: event.target.value })}
                    />
                  </label>
                  <label className="block text-sm font-medium">
                    Opening hours
                    <textarea
                      rows={2}
                      maxLength={1000}
                      className={fieldClass}
                      placeholder="Monday–Saturday, 9:00 AM–6:00 PM"
                      value={form.openingHours}
                      onChange={(event) => setForm({ ...form, openingHours: event.target.value })}
                    />
                  </label>
                  <label className="block text-sm font-medium">
                    Delivery, payment and booking policies
                    <textarea
                      rows={4}
                      maxLength={3000}
                      className={fieldClass}
                      value={form.policies}
                      onChange={(event) => setForm({ ...form, policies: event.target.value })}
                    />
                  </label>
                  <label className="flex items-center gap-3 text-sm">
                    <input
                      type="checkbox"
                      checked={form.showStockQuantity}
                      onChange={(event) =>
                        setForm({ ...form, showStockQuantity: event.target.checked })
                      }
                    />
                    Show exact stock quantities publicly
                  </label>
                  <label className="flex items-center gap-3 rounded-lg border p-4 text-sm font-medium">
                    <input
                      type="checkbox"
                      checked={form.isPublished}
                      onChange={(event) => setForm({ ...form, isPublished: event.target.checked })}
                    />
                    Publish this website
                  </label>
                  <p className="text-sm text-muted-foreground">
                    Publishing makes this profile, active products and active services public.
                    Orders, customer details and internal notes stay private. Uncheck to unpublish.
                  </p>
                  <Button type="submit">
                    <Save className="h-4 w-4" />
                    {saving ? "Saving..." : "Save website"}
                  </Button>
                </fieldset>
                {!canEdit ? (
                  <p className="mt-4 text-sm text-muted-foreground">
                    Only workspace administrators can change or publish the website.
                  </p>
                ) : null}
              </form>
            </CardContent>
          </Card>
          <div className="space-y-4">
            <Card>
              <CardHeader>
                <CardTitle>Website address</CardTitle>
              </CardHeader>
              <CardContent>
                <p className="break-all text-sm">{saved.publicPath}</p>
                <p className="mt-2 text-sm text-muted-foreground">
                  {saved.isPublished ? "Published" : "Draft — not publicly accessible"}
                </p>
                <p className="mt-4 text-sm text-muted-foreground">
                  Custom domains are a later setup step. Use this address on your own deployed
                  platform domain.
                </p>
              </CardContent>
            </Card>
            <Card>
              <CardHeader>
                <CardTitle>Connect your business tools</CardTitle>
              </CardHeader>
              <CardContent className="space-y-5">
                <div>
                  <Link href="/products" className="flex items-center gap-2 font-medium">
                    <ShoppingBag className="h-4 w-4" />
                    Products and stock
                  </Link>
                  <p className="mt-2 text-sm text-muted-foreground">
                    Create a separate SKU for each size/colour combination. Active items appear on
                    the catalog.
                  </p>
                </div>
                <div>
                  <Link href="/appointments" className="flex items-center gap-2 font-medium">
                    <CalendarDays className="h-4 w-4" />
                    Services and availability
                  </Link>
                  <p className="mt-2 text-sm text-muted-foreground">
                    Add service prices, duration and staff hours before taking bookings.
                  </p>
                </div>
                <div>
                  <Link href="/ai-agents" className="flex items-center gap-2 font-medium">
                    <Bot className="h-4 w-4" />
                    WhatsApp AI agent
                  </Link>
                  <p className="mt-2 text-sm text-muted-foreground">
                    Enable Sinhala/English and product or booking tools. Test the full conversation
                    in Simulator before activating it for customers.
                  </p>
                </div>
                <p className="text-sm text-muted-foreground">
                  Add the same business policies to your{" "}
                  <Link className="underline" href="/knowledge-base">
                    Knowledge Base
                  </Link>{" "}
                  so the agent can answer policy questions.
                </p>
              </CardContent>
            </Card>
          </div>
        </div>
      )}
    </div>
  );
}
