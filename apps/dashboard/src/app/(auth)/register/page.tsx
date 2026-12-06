"use client";

import * as React from "react";
import Link from "next/link";
import { registerSchema } from "@novachat/shared-types";
import { Button, Card, CardContent, CardDescription, CardHeader } from "@novachat/ui";
import { useAuth } from "@/components/auth/auth-provider";
import { ApiClientError } from "@/lib/api-client";
import { PasswordInput } from "@/components/auth/password-input";
import { ArrowRight, LoaderCircle } from "lucide-react";

function registerErrorMessage(error: unknown) {
  if (error instanceof ApiClientError && error.details && typeof error.details === "object") {
    const fieldErrors = (error.details as { fieldErrors?: Record<string, string[]> }).fieldErrors;
    const messages = fieldErrors ? Object.values(fieldErrors).flat().filter(Boolean) : [];

    if (messages.length) {
      return messages.join(" ");
    }
  }

  return error instanceof Error ? error.message : "Unable to create workspace";
}

export default function RegisterPage() {
  const { register } = useAuth();
  const [error, setError] = React.useState<string | null>(null);
  const [loading, setLoading] = React.useState(false);

  async function onSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    setLoading(true);
    const formData = new FormData(event.currentTarget);

    try {
      const parsed = registerSchema.safeParse({
        name: String(formData.get("name")),
        email: String(formData.get("email")),
        password: String(formData.get("password")),
        tenantName: String(formData.get("tenantName"))
      });
      if (!parsed.success) {
        setError(
          parsed.error.issues
            .map(
              (issue) =>
                `${issue.path[0] === "tenantName" ? "Workspace name" : issue.path[0] === "name" ? "Owner name" : issue.path[0] === "email" ? "Email" : "Password"}: ${issue.message}`
            )
            .join(" ")
        );
        return;
      }
      const { name, email, password, tenantName } = parsed.data;
      await register({ name, email, password, tenantName });
    } catch (err) {
      setError(registerErrorMessage(err));
    } finally {
      setLoading(false);
    }
  }

  return (
    <Card>
      <CardHeader>
        <h1 data-slot="card-title">Create your workspace</h1>
        <CardDescription>
          Bring your conversations and business together. Start with a few details.
        </CardDescription>
      </CardHeader>
      <CardContent>
        <form className="space-y-4" onSubmit={onSubmit}>
          <div className="space-y-2">
            <label className="text-sm font-medium" htmlFor="name">
              Owner name
            </label>
            <input
              id="name"
              name="name"
              required
              minLength={2}
              maxLength={120}
              autoComplete="name"
              placeholder="Your full name"
              className="h-10 w-full rounded-md border bg-background px-3 text-sm outline-none transition-colors focus:ring-2 focus:ring-ring"
            />
          </div>
          <div className="space-y-2">
            <label className="text-sm font-medium" htmlFor="email">
              Owner email
            </label>
            <input
              id="email"
              name="email"
              type="email"
              required
              autoComplete="email"
              placeholder="you@yourbusiness.com"
              className="h-10 w-full rounded-md border bg-background px-3 text-sm outline-none transition-colors focus:ring-2 focus:ring-ring"
            />
          </div>
          <div className="space-y-2">
            <label className="text-sm font-medium" htmlFor="password">
              Password
            </label>
            <PasswordInput
              id="password"
              name="password"
              required
              minLength={10}
              maxLength={128}
              autoComplete="new-password"
              placeholder="Create a strong password"
              className="h-10 w-full rounded-md border bg-background px-3 text-sm outline-none transition-colors focus:ring-2 focus:ring-ring"
            />
            <p className="text-xs text-muted-foreground">
              Use at least 10 characters with uppercase, lowercase, number, and symbol.
            </p>
          </div>
          <div className="space-y-2">
            <label className="text-sm font-medium" htmlFor="tenantName">
              Workspace name
            </label>
            <input
              id="tenantName"
              name="tenantName"
              required
              minLength={2}
              maxLength={120}
              placeholder="ABC Fashion"
              autoComplete="organization"
              className="h-10 w-full rounded-md border bg-background px-3 text-sm outline-none transition-colors focus:ring-2 focus:ring-ring"
            />
          </div>
          {error ? (
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
          ) : null}
          <Button className="w-full" disabled={loading}>
            {loading ? (
              <>
                <LoaderCircle className="h-4 w-4 animate-spin" /> Creating workspace...
              </>
            ) : (
              <>
                Create workspace <ArrowRight className="h-4 w-4" />
              </>
            )}
          </Button>
        </form>
        <p className="mt-4 text-sm text-muted-foreground">
          Already have an account?{" "}
          <Link href="/login" className="text-foreground">
            Sign in
          </Link>
        </p>
      </CardContent>
    </Card>
  );
}
