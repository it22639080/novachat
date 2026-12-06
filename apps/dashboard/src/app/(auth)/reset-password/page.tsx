"use client";

import * as React from "react";
import Link from "next/link";
import { Button, Card, CardContent, CardDescription, CardHeader } from "@novachat/ui";
import { apiClient } from "@/lib/api-client";
import { PasswordInput } from "@/components/auth/password-input";

export default function ResetPasswordPage() {
  const [token, setToken] = React.useState("");
  const tokenLoaded = React.useRef(false);
  React.useEffect(() => {
    if (tokenLoaded.current) return;
    tokenLoaded.current = true;
    const url = new URL(window.location.href);
    setToken(
      new URLSearchParams(url.hash.slice(1)).get("token") ?? url.searchParams.get("token") ?? ""
    );
    window.history.replaceState(null, "", url.pathname);
  }, []);
  const [message, setMessage] = React.useState<string | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  const [loading, setLoading] = React.useState(false);

  async function onSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setLoading(true);
    setError(null);
    const formData = new FormData(event.currentTarget);

    try {
      await apiClient.post("/auth/reset-password", {
        token,
        password: String(formData.get("password"))
      });
      setMessage("Password reset successfully. You can sign in now.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unable to reset password");
    } finally {
      setLoading(false);
    }
  }

  return (
    <Card>
      <CardHeader>
        <h1 data-slot="card-title">Set a new password</h1>
        <CardDescription>
          Open the link from your email, then choose a password with at least 10 characters.
        </CardDescription>
      </CardHeader>
      <CardContent>
        <form className="space-y-4" onSubmit={onSubmit}>
          <input
            type="hidden"
            name="token"
            value={token}
            className="h-10 w-full rounded-md border bg-background px-3 text-sm outline-none transition-colors focus:ring-2 focus:ring-ring"
          />
          <label htmlFor="new-password" className="block text-sm font-medium">
            New password
          </label>
          <PasswordInput
            id="new-password"
            name="password"
            autoComplete="new-password"
            required
            minLength={10}
            placeholder="New password"
            className="h-10 w-full rounded-md border bg-background px-3 text-sm outline-none transition-colors focus:ring-2 focus:ring-ring"
          />
          {error ? (
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
          ) : null}
          {message ? (
            <p role="status" className="text-sm text-muted-foreground">
              {message}
            </p>
          ) : null}
          <Button className="w-full" disabled={loading || !token || Boolean(message)}>
            {loading ? "Saving..." : "Reset password"}
          </Button>
        </form>
        {!token ? (
          <Link href="/forgot-password" className="mt-4 block underline">
            Request a new reset link
          </Link>
        ) : null}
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
