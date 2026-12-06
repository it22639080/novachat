# NovaChat AI: SaaS readiness audit

Date: 26 November 2026. Repository: `C:\Users\MSI\Documents\saas`. Baseline: `main`, `fb9c288`, including the existing uncommitted work.

Follow-up: the paid activation defect R02 was subsequently addressed with bank transfer and manual platform-admin renewal; online payments are intentionally deferred. See [payment activation changes and validation](C:/Users/MSI/Documents/saas/docs/payment-activation-fix-2026-11-26.md). The findings and evidence below describe the original audit snapshot.

## Verdict

27 November follow-up: R03 (mutation permissions), R04 (webhook signatures), R05 (knowledge URL network access), R07 (live automation access), and R09 (custom plan compatibility) were addressed in code and regression tests. See [security/plan changes and manual checks](C:/Users/MSI/Documents/saas/docs/security-plan-fixes-2026-11-27.md). The original findings below remain as historical evidence; this does not close the other launch blockers.

NovaChat has a substantial application foundation, but it is **not ready for an unattended paid, multi-tenant launch**. The main work is completing and securing existing behavior, not building another dashboard. Local compilation succeeds; payment enforcement, permission coverage, customer onboarding, message reliability, and several advertised features need work.

This audit changed documentation and saved diagnostic evidence only. It did not alter application behavior, install dependencies, migrate/reset/seed the database, change customer subscriptions, call paid AI services, or send WhatsApp messages. Existing application changes were preserved. No applicable AGENTS.md was found during the repository/ancestor inspection.

## What was tested

| Check | Result | Practical limit |
|---|---|---|
| `corepack pnpm test` | **93 tests passed**: API 64, dashboard 10, shared types 19 | Mostly unit/mocked regression tests. Super-admin reports zero tests; its command allows an empty suite. |
| `corepack pnpm -r typecheck` | Passed across the packages and applications with scripts | Used the recursive command to avoid regenerating a Prisma DLL used by the running API. |
| `corepack pnpm -r lint` | Passed | API/shared package lint scripts run TypeScript checks; Next reports that its ESLint plugin is not configured. |
| `corepack pnpm build` | Passed for shared packages, API, dashboard and super-admin in an isolated source snapshot | Snapshot reused installed dependencies, excluded real `.env` files, and did not overwrite running development `.next` directories. Not a clean dependency install or Docker deployment test. |
| Prisma schema validation | Passed | `corepack pnpm --filter @novachat/database prisma:validate`. |
| Prisma migration status | **19 migrations; local database up to date** | Read-only status check, not a migration or backup-restore test. |
| API coverage | **25.83% statements/lines, 16.48% functions, 60.61% branches** | Coverage of the instrumented API source, not a percentage of product completeness. |
| Additional isolated defect probes | **11 current defects/contract mismatches reproduced** | These probes deliberately assert the defective behavior; passing them is evidence of a problem, not release approval. All database/provider mutations were mocked. |
| Production page HTTP smoke | **43 dashboard page routes + 1 super-admin route**, no 5xx | 42 dashboard responses were 200; `/` redirected with 307. HTML rendering does not verify browser hydration, role-specific controls or form submissions. |
| Running local API | Health 200; three unauthenticated protected requests returned 401 | Read-only requests to health, auth/me, inbox and admin. |
| Local dashboard CORS preflight | **204**, correct `http://localhost:3000` origin and credentials headers | The earlier reported localhost CORS failure did not reproduce in this check. Login credentials were not submitted. |
| Production dependency audit | **47 advisories: 5 critical, 24 high, 18 moderate** | Registry results for dependency versions, not 47 demonstrated application exploits. Reachability must be assessed during upgrades. |
| `git diff --check` | Passed | Existing line-ending warnings remain. |

Build notes: Next.js 15.5.21 compiled successfully. The isolated dependency links caused webpack cache warnings; they did not prevent compilation. Two initial snapshot build attempts stopped because pnpm refuses task-state directories through junctions; making snapshot task-state directories local resolved that harness issue. No production app fix was needed to build.

Evidence is saved in [the audit evidence directory](C:/Users/MSI/Documents/saas/docs/audit-evidence/2026-11-26/README.md). In particular, [dependency findings](C:/Users/MSI/Documents/saas/docs/audit-evidence/2026-11-26/dependency-audit.json), [test output](C:/Users/MSI/Documents/saas/docs/audit-evidence/2026-11-26/automated-tests.log.txt), [build output](C:/Users/MSI/Documents/saas/docs/audit-evidence/2026-11-26/production-build.log.txt), and [HTTP results](C:/Users/MSI/Documents/saas/docs/audit-evidence/2026-11-26/http-smoke.json.txt) preserve the results.

Not exercised: authenticated browser journeys for every role, actual payment settlement, email delivery, Meta app approval and onboarding, new live WhatsApp sends, paid OpenAI/embedding requests, multiple API replicas, load/concurrency, mobile visual/accessibility testing, Docker images, or disaster recovery. These remain release gates rather than assumed successes.

Read-only local data inspection found 5 tenants, 8 users, 2 conversations, 23 messages, 2 completed knowledge documents, 1 chatbot, and no campaigns, orders, appointments or AI agents. Channel records include manual and experimental connections marked CONNECTED. A stored CONNECTED value alone does not certify a healthy live connection or official Cloud API delivery. This small dataset does not exercise production volumes.

## Architecture and message flow

- pnpm workspace with Next.js dashboard and a separate Next.js super-admin application; shared UI, configuration and Zod/TypeScript contracts.
- Express API is organized into presentation, application, domain, infrastructure and shared layers. Controllers validate inputs and call services; Prisma stores tenant-scoped data in PostgreSQL with pgvector.
- Dashboard requests use the API client and cookie authentication. HTTP tenant middleware now refreshes membership/tenant access checks. Tenant scoping exists in core repositories and services, but route-level permissions and background/realtime checks are not consistently applied.
- Incoming WhatsApp messages enter through the Cloud webhook or the experimental Baileys session manager, then `MessageProcessingService` stores customer/conversation/message records. The AI engine evaluates conversation controls and published chatbot flows; otherwise it builds tenant AI prompts and retrieves knowledge through embeddings/pgvector.
- Outgoing AI/inbox text goes through the outbound queue and provider registry. The queue worker sends through the selected provider and updates message/usage records. Socket.IO pushes tenant events.
- Knowledge processing, campaigns and usage jobs run through BullMQ/Redis. **When experimental WhatsApp Web is enabled, the API owns outbound processing and the Web session.** The separate worker handles the other queues; when the flag is disabled, it also owns outbound processing. Preserve this ownership rule when deploying or changing workers.

## Existing pages: finish these rather than rebuild them

“Wired” below means there is an API/service implementation, not that every customer journey passed a live end-to-end test.

| Existing route(s) | Current implementation | Remaining work |
|---|---|---|
| `/` | Redirect to `/dashboard` | No public product/marketing home in this application. |
| `/login` | Wired login/session flow | Authenticated browser/expiry/revocation matrix and production cookie setup. |
| `/register` | Wired user/workspace registration | Real verification email, anti-abuse controls, clear onboarding progression. |
| `/verify-email` | Token verification and approval flow | Delivery/resend and expired/used-token journeys. |
| `/forgot-password`, `/reset-password` | Token generation and password reset | Actual email delivery, consistent error/validation handling; no development token UX in production. |
| `/select-tenant` | Tenant switching | Two-tenant role/browser regression coverage. |
| `/account-status` | Approval/rejection/suspension states | Signed-out/no-tenant state currently falls through to “Account approved.” |
| `/dashboard` | Shell plus mock KPI/activity panels | Replace mock revenue, conversations, leads and assistant panels with real tenant aggregates. |
| `/simulator` | Wired simulated ingress/outbound | Keep as a testing tool; verify parity with actual provider paths. |
| `/inbox` | Wired conversations, replies, assignment, notes, AI controls | Pagination, failed draft preservation, AGENT search, media, stale socket authorization and worker realtime updates. |
| `/customers` | Wired CRUD/import/export/tags/notes | Fix blank optional fields; verify import deduplication, escaping, consent and role restrictions. |
| `/leads` | Wired CRM/pipeline functions | AI score/follow-up suggestions are placeholders; complete actual chat-to-lead capture. |
| `/ai-assistant` | Wired tenant settings, OpenAI test reply and logs | Consistent live/test gating, factual replies, configurable business behavior and spend controls. Gemini is a placeholder. |
| `/ai-agents` | CRUD, versions, activation and test path | Activation is not selected by the live incoming-message engine. Define routing or hide it until live integration is ready. |
| `/knowledge-base` | Upload/URL ingestion, processing, retrieval/test answer | URL safety, safe error reporting, bounded parsing/fetching, tenant isolation and failed/retried job tests. TXT/CSV, text PDFs and DOCX extraction exist; scanned PDF OCR is explicitly unsupported. |
| `/chatbot-builder` | Editor, save/publish, runtime and conversation state | Order/booking/webhook action nodes need real actions; collection answers need mapped persistence and validation. |
| `/campaigns` | Audience/template/scheduling and worker code | Cancellation race, send-time consent checks, real delivery receipts, provider limits and retry handling. |
| `/products` | Wired catalog/categories/stock | Role checks and inventory/order integration/concurrency tests. |
| `/orders` | Wired CRUD and confirmation functions | Bot-driven draft creation, stock/payment consistency, idempotency and concurrent confirmation tests. |
| `/appointments` | Wired services, availability and bookings; timezone fixes present | Actual reminder jobs/delivery, overlapping booking concurrency and cancellation tests. |
| `/analytics` | API-backed analytics/export | Validate calculated metrics, tenant isolation, timezone filters and realistic data volumes. |
| `/team` | **Mock FeaturePage** despite existing backend team APIs | Real member list, invite/accept flow, roles, removal, seat limits and OWNER protection. |
| `/settings` | WhatsApp manual setup, Embedded Signup, experimental Web and logs | Guided setup/health, production channel onboarding, connection permissions and safe diagnostics. |
| `/billing` | Plans, subscription, invoices, proof upload and renewal UI | Trusted payment activation, provider callbacks, custom plan compatibility, renewals/cancellations/refunds. |
| `/usage` | API-backed limits/counters/cost reporting | Consistency with admin plan limits; precise cost accounting and tested hard stops. |
| `/contacts` → `/customers`; `/conversations` → `/inbox`; `/crm` → `/leads`; `/chatbots`, `/workflows` → `/chatbot-builder` | Five aliases | These are not five unfinished feature pages. Preserve useful redirects. |
| `/admin` | Dashboard admin overview | Verify real totals, actions and access matrix. |
| `/admin/approvals`, `/admin/users`, `/admin/users/[id]` | API-backed admin collections/detail/actions | Complete pagination, explicit workspace targeting, accurate empty/error states. |
| `/admin/plans`, `/admin/subscriptions` | Plan/subscription UI and services | Unify plan schema with tenant billing; custom plan codes and limits currently disagree. |
| `/admin/invoices`, `/admin/payments` | Invoice/payment lists and manual review actions | Prove reconciliation and activation only after trusted approval/payment. |
| `/admin/usage`, `/admin/audit-logs`, `/admin/notifications`, `/admin/system-health` | API-backed administrative views | Pagination, operational actions, delivery/alerts, job visibility and sensitive-data checks. |
| Separate `apps/super-admin`, `/` | One page with platform overview, tenants, users, plans, billing, usage, audit/health/settings panels | Some panels are read-only; feature flag persistence, announcements and support tickets are placeholders. Keep its behavior consistent with dashboard `/admin` routes. |

## Verified defects and launch blockers

Priority: **P0** resolve before public exposure where affected; **P1** resolve before accepting paid tenants; **P2** resolve before promising the affected feature. “Probe” means reproduced against real route/service code with mocked storage/providers. “Source” means traced in implementation but not exercised in a live external system.

| ID / priority | Finding and consequence | Evidence / required change |
|---|---|---|
| R01 / P0 | Production dependency versions have critical/high advisories. Next 15.5.21 is included in multiple critical advisories, including Windows-hosted and image-optimization cases. | Registry audit, 47 advisories. Review applicability, upgrade supported compatible versions and retest. Snapshot advisories include Next fixes through 15.5.29; recheck current advisories rather than blindly pinning that version. Do not use a forced bulk upgrade. |
| R02 / P1 | A paid subscription becomes ACTIVE while its invoice is OPEN and payment PENDING. A tenant can renew/upgrade without a successful charge or staff payment approval. Trial length is also client-supplied. | [BillingService](C:/Users/MSI/Documents/saas/apps/api/src/application/services/billing-service.ts:563). Existing renewal tests explicitly demonstrate this state. Separate requested/pending payment from entitlement activation; make trials server-controlled and one-time. |
| R03 / P1 | VIEWER can change AI settings and reach WhatsApp account deletion. Many mutation routes have tenant checks but lack role/permission checks. | Two probes returned 200 and invoked the service. [Routes](C:/Users/MSI/Documents/saas/apps/api/src/presentation/routes/index.ts:371). Apply a permission matrix to every mutation, not just billing/team/Web connect. |
| R04 / P1 | Public WhatsApp POST webhook accepts requests without validating Meta's signature. GET verification does not authenticate later POSTs. | Probe: unsigned request reached ingestion, 200. [Webhook route](C:/Users/MSI/Documents/saas/apps/api/src/presentation/routes/index.ts:95). Verify HMAC over raw bytes before parsing/processing. |
| R05 / P1 | Knowledge URL input accepts internal URLs and fetches them from the backend. Redirects, private addresses, DNS changes, timeout and response-size controls are missing in this fetch path. | Probe passed a loopback URL through schema and fetch; the fetch was mocked, no private service was contacted. [URL fetch](C:/Users/MSI/Documents/saas/apps/api/src/application/services/knowledge-service.ts:516). Restrict protocols/network destinations at every hop, with bounded requests. |
| R06 / P1 | Socket authorization uses JWT claims without the current membership, tenant approval or assignment checks used by HTTP. Already connected sockets have no expiry/revocation recheck. | Source: [realtime authentication](C:/Users/MSI/Documents/saas/apps/api/src/infrastructure/realtime/realtime.ts:58). Revalidate access on connection and revoke/disconnect on access changes; scope events to permitted recipients. |
| R07 / P1 | Live incoming automation can enqueue replies without checking current tenant suspension or subscription expiry. HTTP test-reply access is stricter. | Probe reached outbound enqueue while suspended/expired mock records were never consulted. [AI ingress](C:/Users/MSI/Documents/saas/apps/api/src/application/services/ai-assistant-engine-service.ts:282). Enforce shared access/entitlement checks at ingress and dispatch. Actual external delivery was not attempted. |
| R08 / P1 | Reinviting an existing owner overwrites the membership as INVITED with the requested role, bypassing protections on the normal role-change endpoint. | Probe changed OWNER/ACTIVE to VIEWER/INVITED. [Team invite](C:/Users/MSI/Documents/saas/apps/api/src/application/services/team-service.ts:21). Reject owner demotion/reinvites and protect the last active owner transactionally. |
| R09 / P1 | Admin plan creation and tenant billing use incompatible limit keys. Admin accepts custom codes such as `novatech-7500`; billing subscribe/upgrade accepts only four fixed codes. | Probe created an admin plan whose limits failed the billing limit schema and whose code failed upgrade validation. [Admin mapping](C:/Users/MSI/Documents/saas/apps/api/src/application/services/admin-platform-service.ts:82). Use one canonical plan contract across both admin applications, billing and usage. |
| R10 / P1 | Login/API rate-limit buckets trust arbitrary `X-Forwarded-For`. Changing that header creates a new bucket. Buckets are process-local. | Probe bypassed a one-request limit with a changed header. [Limiter](C:/Users/MSI/Documents/saas/apps/api/src/presentation/middleware/security.ts:37). Use trusted proxy configuration and shared bounded counters. |
| R11 / P1 | Registration and password-reset tokens are created, but no actual email delivery is implemented. Production hides development tokens, so customers cannot complete self-service verification/recovery normally. | Source: [registration](C:/Users/MSI/Documents/saas/apps/api/src/application/services/auth-service.ts:104), [recovery](C:/Users/MSI/Documents/saas/apps/api/src/application/services/auth-service.ts:446). Add queued transactional mail, resend, expiry and abuse tests. |
| R12 / P1 | Cloud webhook processing waits for AI work and inserts each message again on retry. `(tenantId, externalId)` is unique, but duplicate requests are not handled as successful replays. A retry after AI failure can stop at a duplicate insert. | Source: WhatsAppService.handleWebhook and [processIncoming](C:/Users/MSI/Documents/saas/apps/api/src/application/services/message-processing-service.ts:156). Persist validated events, acknowledge promptly, process with idempotent jobs and recover partially completed work. This is not a claim that duplicate rows bypass the database constraint. |
| R13 / P1 | Outbound worker updates QUEUED rows but ignores whether the update matched; it then sends. A failure after provider success can retry a send. | Source: [outbound worker](C:/Users/MSI/Documents/saas/apps/api/src/infrastructure/queue/whatsapp-outbound-worker.ts:39). Add atomic claim/state guards and delivery reconciliation; test crash/retry windows. Live duplicate sends were not induced. |
| R14 / P1 | Activated AI Agents are not selected by live inbound routing. Bot order/booking nodes produce text rather than creating records; webhook nodes explicitly hand over as a placeholder. | Source: [AI ingress](C:/Users/MSI/Documents/saas/apps/api/src/application/services/ai-assistant-engine-service.ts:282), [node runtime](C:/Users/MSI/Documents/saas/apps/api/src/application/services/chatbot-service.ts:187). Choose one live automation route, reuse it in the playground, and connect validated tools/actions. |
| R15 / P2 | AGENT inbox search loses the search condition because the visibility `OR` overwrites the search `OR`. | Probe confirmed search text absent from the database query. [Inbox list](C:/Users/MSI/Documents/saas/apps/api/src/application/services/inbox-service.ts:147). Combine predicates with AND. |
| R16 / P2 | Inbox always requests the first 30 conversations; failed sends clear the draft before success. | Source: [pagination](C:/Users/MSI/Documents/saas/apps/dashboard/src/app/(dashboard)/inbox/page.tsx:219), [composer](C:/Users/MSI/Documents/saas/apps/dashboard/src/app/(dashboard)/inbox/page.tsx:378). Add navigation and retain/retry failed drafts with visible errors. |
| R17 / P2 | Inbox media API input is converted to a text-only outbound request for real WhatsApp. | Probe confirmed the media URL/type are not forwarded. [Inbox send](C:/Users/MSI/Documents/saas/apps/api/src/application/services/inbox-service.ts:261). Implement provider media handling or reject unsupported input honestly. |
| R18 / P2 | Phone-only customer creation fails when the form submits empty optional name/email strings. | Schema probe accepted omitted fields but rejected empty strings. Customer form submits these strings. Normalize optional values before validation. |
| R19 / P2 | Campaign cancellation during execution can be overwritten as PAUSED by the final worker update. Consent is selected when building recipients, not rechecked immediately before sending. | Source: [campaign processing](C:/Users/MSI/Documents/saas/apps/api/src/application/services/campaign-service.ts:348). Preserve terminal state with conditional updates and recheck current opt-out/account state per send. |
| R20 / P2 | Appointment reminders record scheduling metadata/timeline entries; no reminder delivery queue is called here. | Source: [sendReminder](C:/Users/MSI/Documents/saas/apps/api/src/application/services/appointment-service.ts:526). Add scheduled jobs, cancellation, retries, templates and delivery state before presenting this as working reminders. |
| R21 / P2 | A separate worker cannot publish to the API's in-memory Socket.IO instance. Multiple API replicas would also have separate rooms. | Source: realtime module has a process-local `io`, and worker.ts does not initialize it. Add a Redis-backed event bridge/adapter while preserving current Web session ownership. |
| R22 / P2 | Generic SaaS prompts contain IT-project-specific guidance for every tenant; AI lead scoring, Gemini and some admin controls remain placeholders. | [Shared prompt](C:/Users/MSI/Documents/saas/apps/api/src/application/ai/prompt-builder.ts:38), CRM/Gemini/admin implementations. Move business-specific instructions into tenant settings/templates and hide unfinished options. |
| R23 / P2 | User-level admin plan/credit actions choose the first owned workspace, without explicit tenant selection. | Source: [primaryOwnerTenantIdForUser](C:/Users/MSI/Documents/saas/apps/api/src/application/services/admin-platform-service.ts:1178). Target an explicit tenant and show it before applying changes. |
| R24 / P1 release gate | Shipping/operations are not verified: no repository CI workflow found, no Docker ignore file found, images install without the lockfile, Compose omits worker/super-admin services, and production config permits insecure defaults. | Source: Dockerfiles, docker-compose.yml, env schema. Add reproducible builds, exclude secrets/node_modules, validate production secrets/cookies, provision required workers, and perform a staging deployment/restore exercise. Docker was not built during this audit. |

Related quality concerns: account-status should not show approval for no tenant; admin collection views need pagination; embedding-provider error handling currently retains raw provider errors and needs sanitization. These were source-reviewed, not exploited.

The previous fixes for HTTP membership checks, tenant refresh, billing role restrictions, order tenant references, CRM-field/channel preservation, flow continuation, plan listing and appointment timezones remain represented in passing regression tests. They should not be described as newly unfixed. Broader permission/entitlement gaps above are different paths.

## Pages or sections still needed

These can be added within the existing applications; they do not require an architectural rewrite.

| Deliverable | Build or finish? | Minimum acceptance criteria |
|---|---|---|
| Public product, pricing and demo/contact pages | New public area, or separately hosted marketing site | Explain the offer, supported features, monthly price, included limits, onboarding and support. Preserve the authenticated dashboard route. |
| Privacy, terms, cancellation/refund and data-deletion information | New public pages/process | Accurate collection/use/retention details and a working request channel. Have business/legal owners approve the policies. |
| Guided onboarding / launch checklist | Extend existing setup/settings | Business profile → plan/payment or trial → WhatsApp connection → knowledge/AI setup → real test message → live-ready state; each step reflects actual backend state. |
| WhatsApp connection health and templates | Extend settings/campaigns; optional dedicated channels/templates routes | WABA/number connection, permissions, webhook health, token expiry, approved template list/status and a clear reconnect/recovery path. |
| Team and invitations | Finish `/team` | Real membership/invite acceptance, role/seat limits and owner safety. |
| Billing checkout / payment result / renewal | Finish `/billing` plus callback/result views as needed | Provider-verified payment or trusted manual review; receipts, pending/failed states, renewal/cancel and no free activation. |
| Real overview and automation activity | Finish `/dashboard`; add activity section | Real metrics, last inbound/outbound timestamps, failed messages/jobs, AI usage, handovers and retry visibility. |
| Account security and workspace data controls | Extend settings | Profile/password, session revocation, workspace export/deletion workflow and clear ownership rules. |
| Help/support | New help area, or a real linked support channel for the first release | Setup help, troubleshooting and reachable support. A full ticketing product can wait. |
| Platform operations | Finish existing `/admin` and super-admin | Explicit tenant actions, unified plan editor, payment review, job failures, channel health and durable notifications. Do not build a third admin app. |

## Recommended path to the first sellable version

### Stage 1: close release blockers

Resolve R01–R11 and protect live/background dispatch, then add denial tests for every role across two disposable tenants. Finish transactional email and use one plan/usage schema. For manual payments, an untrusted tenant submission must remain pending until an authorized platform reviewer approves it. For a provider integration, require verified, idempotent callbacks and reconciliation before activation.

Acceptance: a VIEWER cannot mutate settings/data; suspended/removed access stops HTTP, sockets and queued automation; forged webhooks and internal URL imports fail; unpaid and expired tenants cannot consume billable sends; legitimate paid renewals restore access correctly.

### Stage 2: make one WhatsApp bot reliable end to end

Prioritize the official Cloud API/Embedded Signup path for paying customers. The repository itself labels the Baileys route experimental/unofficial and local testing; it should not be the only validated transport underlying a paid service promise. Confirm applicable Tech Provider onboarding and permissions for your actual Meta app. Meta documents Cloud API and customer Embedded Signup in its [platform overview](https://developers.facebook.com/documentation/business-messaging/whatsapp/overview/).

Make webhook receipt durable and idempotent, decouple acknowledgement from AI generation, recover failed jobs, reconcile sends, and bridge realtime events between processes. Enforce the customer service window and approved-template path in the UI and sending layer. Preserve opt-out and human handover. Meta's [current business messaging policy](https://business.whatsapp.com/policy) requires permission to contact recipients, approved templates outside the 24-hour window, and clear escalation options for automation. Its [webhook documentation](https://developers.facebook.com/docs/graph-api/webhooks/getting-started/) explains signature verification and duplicate-event handling.

For NovaTech specifically, implement this complete business flow: answer approved questions about the **LKR 7,500/month** package → collect missing **name, phone number and business** → validate and save a lead/order enquiry → show the saved details in CRM/Inbox → hand over when confirmation or a custom quote is needed. Asking for details in a prompt is not the same as persisting a lead or placing an order. Do not promise completed orders, bookings or payments unless the corresponding action succeeds.

Acceptance: one real customer conversation produces one appropriate reply per event, survives API/worker restart and retries, saves the agreed lead fields, stops under human handover, and explains unsupported actions instead of claiming success. Repeat with two tenants and distinct WhatsApp numbers. Include Sinhala, Singlish and English examples.

### Stage 3: finish the customer experience

Connect Team and dashboard metrics, fix inbox/customer issues, complete the onboarding and payment states, and expose only finished features in navigation and pricing. Keep product/order/appointment/campaign interfaces if supported, but do not advertise automated actions until their workers and delivery checks pass. AI Agents, Gemini, advanced campaigns, automatic booking, announcements, full support ticketing and OCR can be deferred from a focused first release.

Define the LKR 7,500 plan in the unified catalog, with explicit AI reply, message, number, user and storage limits. State whether Meta fees, AI costs and setup work are included or billed separately. Validate actual usage costs against those limits; the price alone does not establish profitability. The source default catalog is USD-based and must not be mistaken for an approved NovaTech commercial plan.

### Stage 4: staging and operating proof

Add CI for shared builds, all workspace tests (including dashboard, currently omitted by root `test:ci`), lint, types, Prisma validation, builds and dependency checks. Add browser end-to-end tests plus real database integration tests. Use a separate staging database and dedicated test numbers.

Deploy API, required workers, dashboard and the chosen admin surface with HTTPS, production secrets, restricted CORS/cookies, durable database/Redis and monitored queues. Verify daily backup restoration, deletion/retention policy, alerts for stopped workers/disconnected channels/spend limits, and a rollback procedure. Keep deployment configuration separate from local `.env.example` defaults; avoid copying secrets into container build contexts.

Acceptance: staging passes the matrix below, failure alerts reach an operator, a backup restores successfully, migrations and rollback are rehearsed, and the pilot remains stable through renewals and restarts. Only then enable broader paid self-service signup.

## Remaining end-to-end release matrix

| Journey | Required cases |
|---|---|
| Signup/access | Register, delivered verification email, approval/rejection, login, recovery, expired/used tokens, logout, tenant switch, deleted membership, suspended tenant. |
| Roles/isolation | OWNER/ADMIN/MANAGER/AGENT/VIEWER and platform admin; foreign tenant IDs in every list/detail/write/export, Socket.IO and background jobs. |
| Channel onboarding | New number, existing eligible number/coexistence, denied permissions, invalid credentials, reconnect, logout, expired session/token, restarting processes. |
| Messaging | Signed/replayed/out-of-order webhooks, text/media, send/deliver/read/fail states, human handover, paused AI, stopped worker, provider timeouts, retries without duplicate sends, multi-instance realtime. |
| AI/knowledge | Tenant-specific retrieval, missing knowledge, unsafe user instructions, uploaded malicious/large documents, invalid keys/quota, language behavior, confirmed saved lead fields and limits. |
| Billing | Trial eligibility, pending/paid/failed payment, callback replay, manual approval, upgrade, cancellation, expiry, renewal, credits, custom plans and LKR display. |
| Commerce/appointments | Tenant references, concurrent stock/order confirmation, booking overlap, DST/timezones, cancellation, scheduled reminder delivery and retry. |
| Campaigns | Approved templates, 24-hour window behavior, consent changes after scheduling, cancel/pause race, provider throttling and delivery reconciliation. |
| Operations | Worker outage, Redis/Postgres outage, restore, rolling deploy, queue recovery, log redaction, spend alerts, data export/deletion and mobile/accessibility checks. |

## Validation commands for follow-up work

```powershell
corepack pnpm test
corepack pnpm -r typecheck
corepack pnpm -r lint
corepack pnpm --filter @novachat/api test:coverage
corepack pnpm --filter @novachat/database prisma:validate
corepack pnpm --filter @novachat/database exec prisma migrate status
corepack pnpm audit --prod
corepack pnpm build
```

Run builds away from active Next development output, or stop the relevant development servers first. The root `typecheck`, `test:ci` and `dev` commands invoke `build:packages`, which runs `prisma generate`; on Windows, stop the processes holding the Prisma engine before regenerating it. This audit used the already generated client and did not disturb the live API/WhatsApp session.


## 2026-11-27 implementation follow-up

The SMTP, live-agent routing, confirmed order/booking actions and scheduled-reminder findings have now been addressed in code. Custom LKR plans and manual bank-transfer renewal remain covered by regression tests. See [implementation, setup and manual acceptance guide](automation-email-completion-2026-11-27.md) for the supported behavior, required configuration and remaining live-provider verification. The earlier findings above remain a historical audit snapshot, not the current status of these fixes. The root build preparation now uses `prisma:ensure` to reuse an unchanged generated client; explicit `prisma:generate` still forces regeneration.
