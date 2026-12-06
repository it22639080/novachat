"use client";
import * as React from "react";
import Link from "next/link";
import { Button, Card, CardContent, CardDescription, CardHeader } from "@novachat/ui";
import { useAuth } from "@/components/auth/auth-provider";
import { apiClient } from "@/lib/api-client";

export default function VerifyEmailPage() {
  const { refreshSession, user } = useAuth();
  const [token, setToken] = React.useState("");
  const [message, setMessage] = React.useState(
    "Check your inbox and spam folder for a verification link."
  );
  const [error, setError] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState(false);
  const [verified, setVerified] = React.useState(false);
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
  async function verify() {
    setBusy(true);
    setError(null);
    try {
      await apiClient.post("/auth/verify-email", { token });
      setVerified(true);
      setToken("");
      setMessage("Email verified. Your workspace can now be reviewed by an administrator.");
      await refreshSession();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Verification failed.");
    } finally {
      setBusy(false);
    }
  }
  async function resend(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    const email = String(new FormData(event.currentTarget).get("email"));
    try {
      const data = await apiClient.post<{ message: string; verificationToken?: string }>(
        "/auth/resend-verification",
        { email }
      );
      setMessage(
        data.verificationToken ? "Development: link ready. Click Verify email." : data.message
      );
      if (data.verificationToken) setToken(data.verificationToken);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unable to resend verification.");
    } finally {
      setBusy(false);
    }
  }
  return (
    <Card>
      <CardHeader>
        <h1 data-slot="card-title">Verify your email</h1>
        <CardDescription>Verify ownership of your email before workspace approval.</CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <p className="text-sm text-muted-foreground">{message}</p>
        {error ? (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        ) : null}
        {token && !verified ? (
          <Button className="w-full" disabled={busy} onClick={() => void verify()}>
            {busy ? "Verifying..." : "Verify email"}
          </Button>
        ) : null}
        {!verified ? (
          <form onSubmit={resend} className="space-y-3">
            <label className="block text-sm">
              Account email
              <input
                name="email"
                type="email"
                required
                defaultValue={user?.email ?? ""}
                className="mt-1 h-10 w-full rounded-md border bg-background px-3"
              />
            </label>
            <Button variant="outline" className="w-full" disabled={busy}>
              Resend verification link
            </Button>
            <p className="text-xs text-muted-foreground">
              Wait one minute before requesting another link. Only the newest link will work.
            </p>
          </form>
        ) : null}
        <Link href="/account-status" className="block text-sm underline">
          View account status
        </Link>
        <Link href="/login" className="block text-sm underline">
          Back to login
        </Link>
      </CardContent>
    </Card>
  );
}
