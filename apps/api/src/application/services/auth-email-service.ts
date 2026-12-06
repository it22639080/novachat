import { prisma } from "@novachat/database";
import nodemailer from "nodemailer";
import { env } from "../../config/env.js";
import { TokenService } from "../../infrastructure/auth/token-service.js";
import { encryptSecret, decryptSecret } from "../../infrastructure/crypto/secret-crypto.js";
import { authEmailQueue } from "../../infrastructure/queue/queue.js";
import { redisConnection } from "../../infrastructure/redis/redis.js";
import { serviceUnavailable } from "../../shared/errors/app-error.js";

export type AuthEmailJob = { kind: "verify" | "reset"; userId: string; encryptedToken: string };
const tokens = new TokenService();

export function emailConfigured() { return Boolean(env.SMTP_HOST && env.EMAIL_FROM); }
export function assertAuthEmailAvailable() {
  if (!emailConfigured() && env.NODE_ENV === "production") {
    throw serviceUnavailable("EMAIL_NOT_CONFIGURED", "Email delivery is temporarily unavailable. Please contact support.");
  }
}

export async function authEmailCooldown(kind: AuthEmailJob["kind"], email: string) {
  return Boolean(await redisConnection.set(`auth-email:cooldown:${kind}:${tokens.hashToken(email.toLowerCase())}`, "1", "EX", 60, "NX"));
}

export async function enqueueAuthEmail(kind: AuthEmailJob["kind"], userId: string, token: string) {
  assertAuthEmailAvailable();
  if (!emailConfigured()) return "development" as const;
  await authEmailQueue.add("send", { kind, userId, encryptedToken: encryptSecret(token) } satisfies AuthEmailJob, {
    jobId: `${kind}-${tokens.hashToken(token)}`, attempts: 5, backoff: { type: "exponential", delay: 5000 }
  });
  return "queued" as const;
}

export function authEmailContent(kind: AuthEmailJob["kind"], token: string) {
  const url = new URL(kind === "verify" ? "/verify-email" : "/reset-password", env.PUBLIC_DASHBOARD_URL);
  // Fragments do not enter web-server access logs or Referer headers.
  url.hash = new URLSearchParams({ token }).toString();
  const action = kind === "verify" ? "Verify your NovaChat email" : "Reset your NovaChat password";
  const expiry = kind === "verify" ? "24 hours" : `${env.PASSWORD_RESET_EXPIRES_IN_MINUTES} minutes`;
  return { subject: action, text: `${action}\n\n${url.href}\n\nThis link expires in ${expiry} and can be used once. If you did not request this, ignore this email.` };
}

export async function deliverAuthEmail(job: AuthEmailJob) {
  if (!emailConfigured()) throw new Error("SMTP is not configured");
  const token = decryptSecret(job.encryptedToken);
  const tokenHash = tokens.hashToken(token);
  const record = job.kind === "verify"
    ? await prisma.emailVerificationToken.findUnique({ where: { tokenHash }, include: { user: true } })
    : await prisma.passwordResetToken.findUnique({ where: { tokenHash }, include: { user: true } });
  if (!record || record.userId !== job.userId || record.usedAt || record.expiresAt <= new Date() || record.user.deletedAt ||
      (job.kind === "verify" && record.user.emailVerifiedAt)) return { skipped: true };
  const transport = nodemailer.createTransport({
    host: env.SMTP_HOST, port: env.SMTP_PORT, secure: env.SMTP_SECURE, requireTLS: env.SMTP_REQUIRE_TLS,
    ...(env.SMTP_USER ? { auth: { user: env.SMTP_USER, pass: env.SMTP_PASS } } : {}),
    connectionTimeout: 10_000, greetingTimeout: 10_000, socketTimeout: 20_000,
    tls: { rejectUnauthorized: true }, logger: false, debug: false,
    disableFileAccess: true, disableUrlAccess: true
  });
  try {
    const result = await transport.sendMail({
      from: env.EMAIL_FROM, to: record.user.email,
      messageId: `<${job.kind}-${tokenHash}@${env.EMAIL_FROM!.split("@")[1]}>`,
      ...authEmailContent(job.kind, token)
    });
    if (!result.accepted.length || result.rejected.length) throw new Error("SMTP recipient rejected");
    return { sent: true };
  } catch {
    // SMTP errors can include server responses, addresses and authentication details.
    throw new Error("SMTP delivery failed; check the configured mail provider.");
  } finally { transport.close(); }
}
