# SMTP, live agents, orders, bookings and reminders

This change extends the existing layered API, dashboard, Redis/BullMQ and Prisma models. No database migration or data reset is required. Bank-transfer payment followed by manual administrator renewal remains the billing workflow.

## What changed

- Custom plan codes and currencies remain supported across admin, billing and manual renewal. The regression suite includes an LKR 7,500 plan and rejects activation before administrator confirmation.
- Registration and recovery now queue SMTP email, with encrypted tokens, bounded retries and stale-token checks. Verification has a resend page. Reset links open the password form directly; consumption is atomic and resets revoke refresh sessions. Verification still requires subsequent administrator approval.
- One active agent per WhatsApp account can receive live messages. An account-specific agent takes precedence over one unassigned workspace-default agent. Conflicting activations are rejected. Its assigned published chatbot runs first, followed by the agent when the flow does not handle the message. Pending action confirmations take precedence over restarting that flow. Without an active agent, the existing chatbot/AI Assistant path remains.
- Live and playground agent generation use the same configured prompts, knowledge selection and read tools. Playground mutation tools return an explicit preview. Active saved settings are live; version snapshots are history, not a separate deployment mechanism.
- Product and booking tools prepare a server-generated confirmation. An explicit subsequent YES/CONFIRM/ඔව්/ow saves a DRAFT order or CONFIRMED appointment through the existing services. CANCEL/NO stops without creating a record. Product prices and currency come from the database. Customer and conversation references come from the actual tenant conversation. Bookings use real staff availability and timezone conversion, with transactional overlap checks. Saved record IDs make repeated confirmations recoverable without creating another record.
- Builder order and appointment nodes now have product/service/staff controls and optional mappings from earlier answers. Publishing rejects missing or foreign resources. Live nodes collect missing details and wait for confirmation; builder playground actions are previews.
- Appointment reminders are durable database schedules scanned every minute by the worker. Team reminders create notifications, simulator reminders create messages, and WhatsApp reminders use the existing outbound queue. Cancelled, replaced, changed, past, suspended, expired-subscription and blocked-customer jobs are checked again before dispatch. A reminder is marked sent only after notification creation or provider acceptance. Failures appear in the appointment timeline.

## Configure SMTP

Use `apps/api/.env.example` as the field reference. Set the following in the backend environment used by both API and worker; do not place credentials in frontend environment files:

```dotenv
PUBLIC_DASHBOARD_URL=http://localhost:3000
SMTP_HOST=your-mail-provider-host
SMTP_PORT=587
SMTP_SECURE=false
SMTP_REQUIRE_TLS=true
SMTP_USER=your-mail-provider-username
SMTP_PASS=your-mail-provider-password
EMAIL_FROM=verified-sender@your-domain.example
```

For port 465, set `SMTP_SECURE=true`. Production requires an HTTPS dashboard URL and TLS SMTP. Configure and verify your sender/domain with your mail provider. API and worker must share the token encryption key (`WHATSAPP_TOKEN_ENCRYPTION_KEY`, or the existing JWT fallback). Email jobs contain encrypted tokens, and the worker sends only to the database token owner's address.

With no SMTP host/from in development, explicit development links remain available. Production registration/recovery fails clearly when SMTP is not configured. A queued email is not proof of mailbox delivery; inspect worker failures and use resend after correcting configuration. Resend/recovery requests have a one-minute per-address cooldown and the existing authentication rate limit. Only the latest unused link remains valid.

SMTP reference: [Nodemailer SMTP transport](https://nodemailer.com/smtp).

## Run

From `C:\Users\MSI\Documents\saas`, use separate terminals:

```powershell
docker compose up -d postgres redis
corepack pnpm dev
```

```powershell
corepack pnpm dev:worker
```

`dev` starts API, dashboard and super-admin after building shared packages. It does not start the standalone worker. Stop an older copy of the same process before restarting; do not run duplicate API sessions. The existing Prisma ensure script reuses an unchanged generated client to avoid the Windows DLL replacement issue.

When experimental WhatsApp Web is enabled, the API still owns outbound delivery because it owns the session. The standalone worker handles SMTP, knowledge, usage, campaigns and reminder scanning. With Web disabled, outbound delivery remains in the standalone worker.

## Manual acceptance checks

1. **Email:** `/register` → `/verify-email`. Request resend and wait for the email. Open the link, click Verify email, and check `/account-status` remains pending administrator review. A reused/expired link must fail. `/forgot-password` → mailed `/reset-password#token=...`: set a new password, verify the old password fails and old refresh sessions cannot renew. Unknown addresses receive the same generic response. Never paste a real token into a public log.
2. **Plan:** `/admin/plans`: create an LKR 7,500 monthly plan. In `/billing`, request it and confirm access is not automatically granted. After verifying the bank transfer, manually renew the exact tenant from `/admin/subscriptions` or the separate super-admin app. Confirm plan name, amount, currency, expiry and limits agree. No online payment provider is required.
3. **Agent:** `/ai-agents`: select OpenAI, save prompt/knowledge and permitted tools/actions, assign the connected WhatsApp account, activate. An unassigned active agent serves as the workspace default, including Simulator. A second active agent in the same scope must be rejected. Turn off the legacy AI Assistant and confirm the selected agent still handles messages. Deactivate the agent to return to the existing assistant/flow behavior.
4. **Order:** `/products`: create an ACTIVE product priced LKR 7,500 with available stock. Agent tools: `search_products`, `check_product_availability`, `create_draft_order`; allowed action: `create_draft_order`. In `/simulator` or a separate customer's WhatsApp, request the package. Before YES there must be no order. After YES, `/orders` must contain one DRAFT with the actual customer, currency and price, and pending payment. CANCEL must create nothing. Changing price before YES must request new confirmation. Final order/payment approval stays with staff.
5. **Booking:** `/appointments`: create an active service and staff hours in `Asia/Colombo`. Enable agent tools `check_available_slots`, `book_appointment` (service listing is included) and allowed action `book_appointment`. Request a real available time, confirm it, then check the saved appointment and staff. An unavailable slot must not be reported as booked. Two overlapping bookings for the same staff must not both succeed.
6. **Builder:** `/chatbot-builder`: add an order or booking node, select its product/service/staff, optionally map name/business details from earlier questions, save and publish. Run the full conversation through Simulator. The playground explains the preview instead of writing records. An unconfigured action node must not publish.
7. **Reminder:** select an upcoming appointment in `/appointments`. Bot bookings already link the customer's conversation. For a manual booking choose a customer conversation when creating it. Choose Team notification, Simulator or Customer WhatsApp and a send time. Keep the worker running; refresh the timeline after the scheduled minute. Check actual notification/message and sent status. Cancel or reschedule before delivery and confirm no stale reminder is sent. Suspended tenants, expired subscriptions and blocked customers must not receive automated reminders.

For the standard Cloud API path, this implementation requires an approved body-only template with one `{{1}}` variable when the customer reply window has closed; the variable contains the reminder text. Select that template in the reminder controls. Unsupported template structures fail clearly. Experimental Web reminders use text through the API-owned session. [WhatsApp customer service window reference](https://www.twilio.com/docs/whatsapp/key-concepts).

## Validation and limits

Completed on 2026-11-27: 317 tests passed (API 278, dashboard 10, shared types 19, database preparation scripts 10), including 46 new regression tests. The full workspace typecheck, dashboard lint, API build and isolated dashboard production build passed. All 46 dashboard routes were generated. The isolated Next build reported non-fatal dependency-cache/ESLint-plugin warnings; the super-admin no-tests invocation reported a Vite shutdown warning but exited successfully. Super-admin has no automated tests in this repository.

Automated checks mock SMTP, OpenAI, Meta, WhatsApp Web, Redis and database calls as appropriate. No real emails, provider requests, customer messages, database migrations or deployments were performed for validation. Live provider credentials, sender delivery, Meta template approval and production concurrency still need a controlled acceptance run.

The supported live mutation tools create draft orders and confirmed bookings after customer confirmation. Automatic payment approval, order finalization, booking reschedule/cancel tools, Google Calendar sync and online payments are not implemented by this change; staff can use the existing management pages. Booked appointments do not get an arbitrary automatic reminder policy: staff explicitly schedule customer reminders. A supplied appointment `reminderScheduledAt` creates a team reminder.

Reminder IDs prevent duplicate queue records and acknowledged resends. External delivery is not exactly-once: a provider response lost during a process crash can require manual reconciliation. Failed reminders remain visible in the timeline and must be scheduled again after fixing the cause. Confirmation prompts expire after ten minutes; Redis persistence should be enabled for restart recovery.

Re-schedule reminders created by the old placeholder implementation. Their incomplete delivery details cannot safely identify a message to send; the scanner records a failure instead of guessing.

Relevant checks:

```powershell
corepack pnpm test
corepack pnpm typecheck
corepack pnpm --filter @novachat/dashboard lint
corepack pnpm --filter @novachat/api build
corepack pnpm --filter @novachat/dashboard build
```

Build the dashboard in a separate checkout/output when a development server is using `.next`. The validation run uses an isolated temporary copy to avoid replacing the running development output.
