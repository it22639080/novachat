# Campaign, AI, chatbot, appointment and notification fixes

This change preserves the existing tenant model, permissions, UI and API/worker ownership. Existing unrelated working-tree changes were retained. Live provider calls, deployment and application database migrations were not performed.

## What changed

| Page | Behavior |
| --- | --- |
| `/campaigns` | State transitions check the current campaign status. Finishing an in-flight request cannot replace Cancelled/Paused with Completed. Terminal campaigns cannot be restarted or scheduled. Immediately before each provider request, the service checks current campaign/recipient state and tenant-scoped customer consent, status, deletion and phone. Current opt-out always blocks sending, even if an older audience configuration disabled exclusion. |
| `/ai-assistant` | A saved **Business instructions** category selects General, Retail shop, Salon, Service business or IT services. General/shop/salon/services no longer receive global software-project budget/deadline instructions. Existing business details, language, policies and knowledge still apply. |
| `/ai-agents` | Both live agent replies and playground replies use the workspace's saved business category/services/policies, in addition to the agent's own instructions and permitted tools. Custom prompts are preserved; review any old custom IT-specific text yourself. |
| `/chatbot-builder` | Webhook actions are explicitly unsupported and disabled in the palette. Save/publish rejects webhook nodes. Previously published webhook flows hand over safely without executing any node or claiming external success. Replace the node with a supported action or human handover. |
| `/appointments` | Authorized staff can reschedule in the appointment's timezone; occupied slots fail clearly. Appointment locks, staff locks and serializable transaction retries protect concurrent updates and bookings. Cancellation is repeat-safe and cannot be undone by a racing reschedule. Rescheduling clears the old reminder; schedule a new reminder explicitly. |
| `/notifications` | Committed incoming messages, booking creation/updates/cancellation and internal reminders now create personal alerts for eligible workspace members. Added **Test server delivery** alongside the local permission/display test. |

Reminder workers recheck appointment state after allowance checks immediately before a WhatsApp provider request, so cancellation/rescheduling while a job waits prevents stale sends. Cloud text/template and experimental Web dispatch paths are covered with mocked providers. Once a provider request is already in flight, cancellation cannot recall it; provider acceptance is not proof that a phone displayed it.

## Database and startup

New migration: `20261206210000_business_ai_category` adds `TenantAiSettings.businessCategory` with default `GENERAL`. The Prisma client has been generated, but this migration has **not** been applied to the application's database. Earlier business-platform, phone-push and stock-history migrations may also be pending.

Back up your database, stop the existing API/worker, and review pending migrations before applying:

```powershell
cd C:\Users\MSI\Documents\saas
docker compose up -d postgres redis
corepack pnpm --filter @novachat/database exec prisma migrate status
corepack pnpm --filter @novachat/database exec prisma migrate deploy
corepack pnpm dev
```

In a separate terminal in the same project:

```powershell
corepack pnpm dev:worker
```

The API still owns experimental WhatsApp Web outbound processing when that provider is enabled. The standalone worker handles appointment schedules, campaigns and phone push; do not start another outbound consumer manually.

For NovaTech, open `/ai-assistant`, choose **IT services** if appropriate, then save. Each shop/salon tenant should select its own category. Review saved custom agent prompts/knowledge for business-specific text; this update does not erase them.

## Manual checks

Use dedicated test contacts and workspaces. Sending a campaign/reminder to a real number is an actual WhatsApp send.

1. **Campaign cancellation:** Create a draft with opted-in test contacts and an approved Cloud API template. Schedule it, start it, then cancel. Refresh after processing finishes; it must stay Cancelled. Send now/Schedule must not restart it. Check remaining recipients were not dispatched; a message already in flight may still arrive.
2. **Late opt-out:** Schedule a campaign, then opt a test customer out before dispatch. That recipient must be skipped/Opted out. Repeat for a blocked customer. Check another tenant's customer ID cannot authorize sending.
3. **Business instructions:** Select Retail shop and ask about a T-shirt size/stock; select Salon and ask for a haircut booking; select Service business and ask about its configured service. Compare Assistant and Agent playgrounds, then your connected test WhatsApp channel. Replies must follow that tenant's supplied details, without generic IT qualification questions. Model output still requires live acceptance testing.
4. **Unsupported webhook:** Check the disabled palette label. Open an existing webhook flow: publication must fail with an actionable message. A legacy published webhook flow should hand over, never claim that an external order/action completed.
5. **Booking concurrency:** In two browser sessions request the same staff/time. Only one booking should succeed; the other must report a conflict. Different staff can use the same time. Unassigned bookings do not reserve a specific staff member.
6. **Reschedule/cancel:** Move a booking to an occupied slot (reject), then a free slot (save). Confirm timezone and duration are correct. The old reminder must be cleared. Cancel, refresh and repeat cancellation; the slot is free and no duplicate cancellation event should be added. A cancelled booking must not reopen through a stale edit.
7. **Reminders:** For your own test number, schedule an eligible WhatsApp reminder. Confirm it is queued, then check both Inbox delivery state and the destination phone. Cancel/reschedule before dispatch and verify the old reminder is not sent. Outside the Cloud customer-service window, use an approved template. Test the internal reminder separately: it should reach personal Notifications for owners/managers and assigned staff.
8. **Access:** Repeat protected writes as VIEWER and with IDs from another tenant; writes must fail. Switch workspaces while viewing appointments and notifications; previous workspace data must not remain actionable.
9. **Phone alerts:** Follow [phone notification setup](phone-notifications-2026-12-06.md). Test a server notification, incoming message, booking, reschedule, cancellation and internal reminder with the app minimized. Check member removal, sign-out and workspace isolation.

## Validation completed

- API regression suite: **431 passed**. The separate PostgreSQL suite's seven tests intentionally skip in the normal run.
- Real isolated PostgreSQL suite: **7 passed** (simultaneous bookings, independent staff, cancellation, rescheduling, cancel/reschedule race, tenant isolation and committed incoming-message notifications). It created and stopped a temporary PostgreSQL 18 cluster; the application database was untouched. Only the unused RAG vector field was replaced with a string in that test schema, so no pgvector installation was required. This does not verify production migration history or RAG.
- Dashboard tests: **44 passed**. Shared contract/timezone tests: **37 passed**.
- API/dashboard TypeScript checks, dashboard lint and Prisma schema validation passed.
- Dashboard production build passed in an isolated source copy using the existing shared packages, styling and configuration; all 50 static pages generated. This avoided overwriting the workspace's existing build files. The existing missing Next.js ESLint-plugin warning remains.

Re-run with:

```powershell
corepack pnpm --filter @novachat/api test
corepack pnpm --filter @novachat/api test:appointments:postgres
corepack pnpm --filter @novachat/dashboard test
corepack pnpm --filter @novachat/shared-types test
corepack pnpm typecheck
corepack pnpm --filter @novachat/dashboard lint
corepack pnpm --filter @novachat/database prisma:validate
```

The isolated PostgreSQL runner defaults on Windows to `C:\Program Files\PostgreSQL\18\bin`; set `POSTGRES_BIN` to another installed PostgreSQL binaries directory if needed. It creates a fresh temporary cluster and never uses the application's `.env` database URL. It leaves diagnostic files in the temporary directory after stopping the cluster.

## Still unverified

- Real WhatsApp provider delivery and AI replies: automated provider tests used mocks, and no paid AI calls or real messages were sent.
- Android background delivery: the phone is ready, but the app is currently **localhost only**. A phone-accessible HTTPS dashboard/API and configured push keys/worker are required for acceptance testing.
- iPhone background delivery: not tested. Use the supported Home Screen installation and permission steps in the phone setup guide before testing.
- Application migration application and live browser acceptance against the user's data remain to be performed after startup. Passing automated tests alone does not establish production readiness.
