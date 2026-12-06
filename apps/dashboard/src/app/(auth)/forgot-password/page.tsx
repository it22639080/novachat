"use client";

import * as React from "react";
import Link from "next/link";
import { Button, Card, CardContent, CardDescription, CardHeader } from "@novachat/ui";
import { apiClient } from "@/lib/api-client";

export default function ForgotPasswordPage() {
  const [message, setMessage] = React.useState<string | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  const [devLink, setDevLink] = React.useState<string | null>(null);
  const [loading, setLoading] = React.useState(false);

  async function onSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setLoading(true);
    const formData = new FormData(event.currentTarget);
    setError(null);
    setDevLink(null);
    try {
      const data = await apiClient.post<{ message: string; resetToken: string | null }>(
        "/auth/forgot-password",
        { email: String(formData.get("email")) }
      );
      setMessage(data.message);
      if (data.resetToken)
        setDevLink(`/reset-password#token=${encodeURIComponent(data.resetToken)}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unable to request a reset.");
    } finally {
      setLoading(false);
    }
  }

  return (
    <Card>
      <CardHeader>
        <h1 data-slot="card-title">Reset your password</h1>
        <CardDescription>
          Enter your account email. If it matches an account, we will email a password-reset link.
        </CardDescription>
      </CardHeader>
      <CardContent>
        <form className="space-y-4" onSubmit={onSubmit}>
          <input
            name="email"
            type="email"
            required
            placeholder="you@company.com"
            className="h-10 w-full rounded-md border bg-background px-3 text-sm outline-none transition-colors focus:ring-2 focus:ring-ring"
          />
          <Button className="w-full" disabled={loading}>
            {loading ? "Sending..." : "Send reset instructions"}
          </Button>
        </form>
        {error ? (
          <p role="alert" className="mt-4 text-sm text-destructive">
            {error}
          </p>
        ) : null}
        {devLink ? (
          <Link href={devLink as never} className="mt-4 block underline">
            Development: open reset link
          </Link>
        ) : null}
        {message ? <p className="mt-4 text-sm text-muted-foreground">{message}</p> : null}
        <Link
          href="/login"
          className="mt-4 block text-sm text-muted-foreground hover:text-foreground"
        >
          Back to login
        </Link>
      </CardContent>
    </Card>
  );
}
