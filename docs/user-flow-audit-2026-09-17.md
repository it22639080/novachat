# NovaChat AI user-flow audit — 17 September 2026

Repository: C:\Users\MSI\Documents\saas. Branch: main. Audited HEAD: fb9c288.

Update, 18 September 2026: the eight user-selected items have been addressed. See [selected fixes and validation](C:/Users/MSI/Documents/saas/docs/user-flow-fixes-2026-09-18.md). The findings below retain the pre-fix audit context; unselected findings remain open.

This is a code, isolated behavior, and public-page audit. It is **not a completed authenticated end-to-end certification**. All 18 visible dashboard modules were inventoried and their relevant frontend/API paths inspected. No signed-in test tenant was available in the browser. No real messages, paid AI requests, payments, database migrations, resets, or seeds were performed. Application source was not changed.

**Results:** 16 defects reproduced with 15 isolated probes; one additional defect observed in the public browser UI; six additional findings from source inspection. The probes mock persistence, queues, realtime publication, and outbound services. They demonstrate the specified behavior in the current code; they do not demonstrate exploitation against the live database. Temporary probes were removed after execution because they assert the existing defective behavior rather than the desired behavior.

Priority: **P1** = address first, including access-control/data-integrity or core-flow failures. **P2** = functional/usability defects. “Source” findings have not been reproduced through an authenticated browser.

## Fix order

1. Tenant approval/membership checks, mutation permissions, cross-tenant order references, owner protection, webhook signatures, and knowledge URL restrictions: B01, B03, B11, B16, B09, B14.
2. Preserve customer fields and channel identity; stop resetting global billing plans: B06, B07, B12.
3. Restore tenant context on refresh; implement conversation flow continuation and live agent routing: B02, B05, B18.
4. Appointment timezone/reminders, campaign cancellation, inbox pagination/search/media/error handling, and password/account-status UX.

## Reproduced defects

### B01 — P1: tenant-scoped tokens bypass current membership and account approval checks

Trigger: call a tenant endpoint using a token that already names that tenant. The tenant-context middleware returns before checking current membership or tenant status. A mocked suspended tenant was accepted without either database lookup. Authentication fills this context directly from JWT claims.

Consequences: suspended or removed users can retain access through an existing token; registration/switch paths also issue tenant-scoped tokens for pending tenants, so UI approval restrictions are insufficient. Expected: validate current allowed tenant status and current membership/role before protected operations.

Evidence: [tenant-context.ts](<C:/Users/MSI/Documents/saas/apps/api/src/presentation/middleware/tenant-context.ts:22>), [authenticate.ts](<C:/Users/MSI/Documents/saas/apps/api/src/presentation/middleware/authenticate.ts:45>), [auth-service.ts](<C:/Users/MSI/Documents/saas/apps/api/src/application/services/auth-service.ts:211>).

### B02 — P1: token refresh drops the selected tenant and role

Trigger: refresh an expired tenant-scoped access session. The new token contains user information only. The probe decoded the returned token and confirmed missing tenantId/role. The API client retries the original request without reselecting the tenant.

Consequence: inbox, customers, leads, simulator and other calls relying on the cookie tenant start failing; new Socket.IO connections also require a tenant claim. Requests explicitly supplying x-tenant-id may still work, making the failure inconsistent. Expected: restore/validate selected tenant context and keep frontend session state consistent.

Evidence: [auth-service.ts](<C:/Users/MSI/Documents/saas/apps/api/src/application/services/auth-service.ts:428>), [api-client.ts](<C:/Users/MSI/Documents/saas/apps/dashboard/src/lib/api-client.ts:97>), [realtime.ts](<C:/Users/MSI/Documents/saas/apps/api/src/infrastructure/realtime/realtime.ts:25>).

### B03 — P1: VIEWER can reach subscription cancellation

Trigger: POST /billing/cancel as VIEWER with only conversations.read. The real Express route returned 200 and invoked the mocked cancellation service. It checks authentication and tenant context, but no billing-management role or permission.

Other billing mutations and multiple CRM/commerce/agent mutation routes follow the same middleware pattern and need a permission inventory. Expected: server-side permissions on every mutation; hiding a frontend control is insufficient.

Evidence: [routes/index.ts](<C:/Users/MSI/Documents/saas/apps/api/src/presentation/routes/index.ts:143>). The cancellation itself was mocked; no subscription was changed.

### B04 — P2: phone-only customer creation fails on blank optional fields

Trigger: leave Name and Email empty and enter a phone number in the customer form. The UI submits empty strings; the shared schema accepts omitted fields but rejects empty name/email. The same input without those keys passed validation.

Expected: normalize empty optional fields to undefined/null, or make required fields explicit in the form.

Evidence: [customers/page.tsx](<C:/Users/MSI/Documents/saas/apps/dashboard/src/app/(dashboard)/customers/page.tsx:166>), [crm.ts](<C:/Users/MSI/Documents/saas/packages/shared-types/src/schemas/crm.ts:19>).

### B05 — P1: chatbot questions restart on every reply

Trigger: publish start → question → end and send “hello”, then “Alice”. Both calls returned the same question; the second never reached end. The runtime starts at the start node on every invocation and has no conversation state/cursor.

Expected: persist current node and collected answers per tenant/conversation, then resume on the next inbound message. A passing one-message flow test does not establish a functioning multi-turn chatbot.

Evidence: [chatbot-service.ts](<C:/Users/MSI/Documents/saas/apps/api/src/application/services/chatbot-service.ts:415>), [chatbot-service.ts](<C:/Users/MSI/Documents/saas/apps/api/src/application/services/chatbot-service.ts:448>), [chatbot-service.ts](<C:/Users/MSI/Documents/saas/apps/api/src/application/services/chatbot-service.ts:491>).

### B06 — P1: incoming messages replace existing CRM custom fields

Trigger: process an incoming message for an existing customer. The upsert update replaces customFields with { source }, instead of preserving existing keys. This includes fields used by campaigns to store opt-in/opt-out information.

Expected: retain CRM and consent fields while updating the source. Probe inspected the actual ORM update payload; no customer data was changed.

Evidence: [message-processing-service.ts](<C:/Users/MSI/Documents/saas/apps/api/src/application/services/message-processing-service.ts:185>), [campaign-service.ts](<C:/Users/MSI/Documents/saas/apps/api/src/application/services/campaign-service.ts:32>).

### B07 — P1: incoming messages can reuse a different channel's conversation

Trigger: the same customer has an open thread for WhatsApp account A, then messages account B. Conversation lookup filters tenant/customer/status but omits whatsappAccountId. The probe reused thread A while saving the new message against account B.

Consequence: threads from different accounts, including simulator versus real WhatsApp, can mix. Reply routing that uses the conversation account can choose the wrong channel. Expected: channel-scoped conversation identity, with an explicit policy if cross-channel threading is intended.

Evidence: [message-processing-service.ts](<C:/Users/MSI/Documents/saas/apps/api/src/application/services/message-processing-service.ts:200>), [message-processing-service.ts](<C:/Users/MSI/Documents/saas/apps/api/src/application/services/message-processing-service.ts:233>).

### B08 — P2: worker overwrites a cancelled campaign as PAUSED

Trigger: stop a RUNNING campaign while the worker is processing recipients. The loop notices CANCELLED and breaks, but its final update writes PAUSED whenever pending recipients remain. The probe sent nothing and still observed this overwrite.

Expected: preserve terminal cancellation and avoid updating it with a generic completion calculation.

Evidence: [campaign-service.ts](<C:/Users/MSI/Documents/saas/apps/api/src/application/services/campaign-service.ts:373>), [campaign-service.ts](<C:/Users/MSI/Documents/saas/apps/api/src/application/services/campaign-service.ts:408>).

### B09 — P1: unsigned WhatsApp POST webhook reaches ingestion

Trigger: POST to /webhooks/whatsapp without a signature. The real Express boundary returned 200 and invoked mocked ingestion. There is no verification of the raw request body signature on this path. The GET verification challenge is a separate operation.

Consequence: forged inbound payloads can reach processing; the actual downstream impact depends on matching configured account identifiers and enabled automation. Expected: verify the provider signature before any ingestion or side effects.

Evidence: [routes/index.ts](<C:/Users/MSI/Documents/saas/apps/api/src/presentation/routes/index.ts:95>). No live webhook messages were injected.

### B10 — P2: inbox media requests become text-only sends

Trigger: sendMessage with type=image, caption and mediaUrl for a real WhatsApp thread. The service called enqueueConversationText with only the caption; media type/URL were discarded.

Expected: dispatch supported media types to the corresponding outbound transport, or reject unsupported message types clearly. The present dashboard composer is text-only, so this is primarily an API capability defect.

Evidence: [inbox-service.ts](<C:/Users/MSI/Documents/saas/apps/api/src/application/services/inbox-service.ts:261>), [inbox-service.ts](<C:/Users/MSI/Documents/saas/apps/api/src/application/services/inbox-service.ts:275>).

### B11 — P1: orders accept foreign-tenant customer/conversation IDs

Trigger: create an order in tenant A with known IDs belonging to tenant B. There is no tenant ownership lookup for customerId/conversationId before create; update follows the same pattern. The mocked related customer was returned in the serialized order.

Schema relations reference the foreign row ID alone, so the declared foreign key does not enforce equal tenantId. Expected: validate every linked entity in the active tenant before writes; use tenant-aware database constraints where practical.

Evidence: [commerce-service.ts](<C:/Users/MSI/Documents/saas/apps/api/src/application/services/commerce-service.ts:427>), [commerce-service.ts](<C:/Users/MSI/Documents/saas/apps/api/src/application/services/commerce-service.ts:523>), [commerce-service.ts](<C:/Users/MSI/Documents/saas/apps/api/src/application/services/commerce-service.ts:115>), [schema.prisma](<C:/Users/MSI/Documents/saas/packages/database/prisma/schema.prisma:1297>). No real cross-tenant records were accessed.

### B12 — P1: viewing billing plans rewrites global plan settings

Trigger: call BillingService.plans(), which calls ensureDefaultPlans(). Every built-in plan is upserted with update fields for price, limits, name, isActive and deletedAt. The probe observed writes on this read path.

Consequence: ordinary plan reads can overwrite platform-admin edits and reactivate a disabled/soft-deleted built-in plan. Several other billing methods also invoke this helper. Expected: create missing defaults without overwriting existing administrative settings.

Evidence: [billing-service.ts](<C:/Users/MSI/Documents/saas/apps/api/src/application/services/billing-service.ts:230>), [billing-service.ts](<C:/Users/MSI/Documents/saas/apps/api/src/application/services/billing-service.ts:260>).

### B13 — P1: appointment availability ignores timezone

Trigger: staff availability 09:00–09:30, Asia/Colombo, on 2026-09-17. Returned start is 09:00Z instead of 03:30Z. The selected timezone is echoed in the response but never used to calculate slots.

Expected: convert local business hours in each configured timezone to actual instants; evaluate overlaps against those instants, including daylight-saving boundaries where relevant.

Evidence: [appointment-service.ts](<C:/Users/MSI/Documents/saas/apps/api/src/application/services/appointment-service.ts:45>), [appointment-service.ts](<C:/Users/MSI/Documents/saas/apps/api/src/application/services/appointment-service.ts:383>), [appointment-service.ts](<C:/Users/MSI/Documents/saas/apps/api/src/application/services/appointment-service.ts:416>).

### B14 — P1: knowledge URL ingestion permits internal-network requests

Trigger: submit a URL knowledge source pointing at a loopback address. Shared validation accepted it; the fetch method passed it directly to fetch. The fetch was mocked and no private endpoint was contacted.

There are no application checks for private/link-local destinations or redirects on this path, and no explicit response-size or request-time limit. Expected: validate allowed schemes/destinations and every redirect, with DNS-aware private-address protection and bounded fetches. Actual network reachability remains deployment-dependent.

Evidence: [knowledge.ts](<C:/Users/MSI/Documents/saas/packages/shared-types/src/schemas/knowledge.ts:11>), [knowledge-service.ts](<C:/Users/MSI/Documents/saas/apps/api/src/application/services/knowledge-service.ts:516>).

### B15 — P2: AGENT inbox search ignores search text

Trigger: list conversations as AGENT with a search string. Both the text filter and agent visibility use the OR key; spreading visibility last replaces the text-search OR. The probe confirmed that the generated query contained no search term.

Expected: combine the two conditions with AND, preserving assignment restrictions and text search.

Evidence: [inbox-service.ts](<C:/Users/MSI/Documents/saas/apps/api/src/application/services/inbox-service.ts:28>), [inbox-service.ts](<C:/Users/MSI/Documents/saas/apps/api/src/application/services/inbox-service.ts:165>), [inbox-service.ts](<C:/Users/MSI/Documents/saas/apps/api/src/application/services/inbox-service.ts:188>).

### B16 — P1: reinviting an existing owner can demote and disable their membership

Trigger: a permitted team administrator invites the existing owner's email with role VIEWER. inviteMember upserts that membership to VIEWER/INVITED; it does not apply the owner safeguard used by updateRole. The probe reproduced the exact update payload.

Expected: reject/reconcile invitations for existing active members and protect ownership consistently across all membership entry points.

Evidence: [team-service.ts](<C:/Users/MSI/Documents/saas/apps/api/src/application/services/team-service.ts:21>), [team-service.ts](<C:/Users/MSI/Documents/saas/apps/api/src/application/services/team-service.ts:51>), [team-service.ts](<C:/Users/MSI/Documents/saas/apps/api/src/application/services/team-service.ts:129>).

## Browser and source findings

### B17 — P2 — Browser: signed-out account status says “Account approved”

Observed at http://localhost:3000/account-status while the login tab had no session: “Account approved”, “This workspace can access NovaChat”, “No workspace selected”, and “No role / free”.

The public page passes undefined to statusCopy and falls through to approved. Expected: loading/unauthenticated/no-workspace states should be distinct and should never imply approval.

Evidence: [account-status/page.tsx](<C:/Users/MSI/Documents/saas/apps/dashboard/src/app/(auth)/account-status/page.tsx:45>), [auth-provider.ts](<C:/Users/MSI/Documents/saas/apps/dashboard/src/components/auth/auth-provider.tsx:27>).

### B18 — P1 — Source: activating an AI Agent does not select it for inbound conversations

Agent activation updates its database status, but live Cloud API, WhatsApp Web and simulator ingress call AiAssistantEngineService.handleIncomingMessage. That path uses tenant AI settings and the tenant's published chatbot, without resolving the active AiAgent/assigned channel.

Expected: activated channel-specific agent configuration should govern production responses, matching what was tested in the agent playground. Actual provider output was not requested in this audit.

Evidence: [ai-agent-service.ts](<C:/Users/MSI/Documents/saas/apps/api/src/application/services/ai-agent-service.ts:392>), [ai-assistant-engine-service.ts](<C:/Users/MSI/Documents/saas/apps/api/src/application/services/ai-assistant-engine-service.ts:281>), [ai-assistant-engine-service.ts](<C:/Users/MSI/Documents/saas/apps/api/src/application/services/ai-assistant-engine-service.ts:326>).

### B19 — P2 — Source: inbox has no way to browse past the first 30 conversations

The frontend always requests page=1/pageSize=30 and stores only items. There is no pagination/load-more interaction. Search can retrieve particular older threads, but does not replace browsing the rest of the inbox.

Expected: expose the API pagination metadata through a next/load-more control and preserve filters.

Evidence: [inbox/page.tsx](<C:/Users/MSI/Documents/saas/apps/dashboard/src/app/(dashboard)/inbox/page.tsx:217>), [inbox/page.tsx](<C:/Users/MSI/Documents/saas/apps/dashboard/src/app/(dashboard)/inbox/page.tsx:237>).

### B20 — P2 — Source: a failed inbox send loses the user's draft

sendComposer clears messageText before awaiting message/note creation and has no catch/restoration path. A quota error, expired session or network failure therefore clears the typed content without a useful send-error recovery flow.

Expected: retain the draft until success, disable duplicate sends while pending, and display a retryable error.

Evidence: [inbox/page.tsx](<C:/Users/MSI/Documents/saas/apps/dashboard/src/app/(dashboard)/inbox/page.tsx:377>).

### B21 — P2 — Source: appointment “Send reminder” records success without delivering a reminder

The dashboard sends channel=INTERNAL and displays “Reminder scheduled.” The service writes timestamps/timeline entries, immediately sets reminderSentAt for INTERNAL, and returns scheduled=true. No corresponding notification delivery or reminder worker was found.

Expected: enqueue/deliver the selected reminder and mark sent only after actual success, or clearly label the action as an internal timeline note.

Evidence: [appointments/page.tsx](<C:/Users/MSI/Documents/saas/apps/dashboard/src/app/(dashboard)/appointments/page.tsx:312>), [appointment-service.ts](<C:/Users/MSI/Documents/saas/apps/api/src/application/services/appointment-service.ts:515>).

### B22 — P2 — Source, configuration-dependent: separate outbound worker cannot publish realtime updates

With ENABLE_EXPERIMENTAL_WHATSAPP_WEB=false, worker.ts owns outbound processing. It calls publishTenantEvent, but the Socket.IO instance is process-local and initialized in the API; no cross-process adapter/emitter is configured. The worker's io remains null.

Expected: deliver worker events to the API/socket process through an appropriate broker. Without this, clients can miss outbound status changes until another refresh/event occurs. The API-owned outbound path when the experimental flag is enabled differs and was preserved.

Evidence: [worker.ts](<C:/Users/MSI/Documents/saas/apps/api/src/worker.ts:21>), [whatsapp-outbound-worker.ts](<C:/Users/MSI/Documents/saas/apps/api/src/infrastructure/queue/whatsapp-outbound-worker.ts:72>), [realtime.ts](<C:/Users/MSI/Documents/saas/apps/api/src/infrastructure/realtime/realtime.ts:31>), [realtime.ts](<C:/Users/MSI/Documents/saas/apps/api/src/infrastructure/realtime/realtime.ts:103>).

### B23 — P2 — Source: password recovery has inconsistent validation and failure handling

Forgot-password sets loading=true, then awaits without catch/finally: a failed request leaves the form disabled on “Sending...”. Reset-password's HTML minimum is 8 while the shared password policy requires at least 10 and additional policy constraints.

Expected: recover from errors, show the actual password requirements, and enforce the same policy in both layers. No password reset was submitted.

Evidence: [forgot-password/page.tsx](<C:/Users/MSI/Documents/saas/apps/dashboard/src/app/(auth)/forgot-password/page.tsx:12>), [reset-password/page.tsx](<C:/Users/MSI/Documents/saas/apps/dashboard/src/app/(auth)/reset-password/page.tsx:50>), [auth.ts](<C:/Users/MSI/Documents/saas/packages/shared-types/src/schemas/auth.ts:16>).

## Features present but incomplete

These are implementation gaps, not claims that live integrations were tested.

| Area | Current implementation / gap |
| --- | --- |
| Overview | Imports dashboard-mock-data; headline metrics and AI preview are explicitly mock data. |
| Team UI | /team renders FeaturePage with mock rows and an unwired action button. Backend member endpoints exist. Invitation email/acceptance onboarding was not found in the inspected route/service flow. |
| Password email delivery | Forgot-password explicitly describes email as a placeholder. Backend suppresses the development token in production without an email send in that method, so production recovery is incomplete. |
| AI providers | OpenAI integration exists. GeminiPlaceholderProvider throws instead of calling a provider. |
| Chatbot actions | create_order, appointment_booking, product_selection and delay nodes currently produce text rather than completing the named operation. api_webhook explicitly returns webhook_placeholder. |
| Billing payments | Subscription creation/upgrade can set ACTIVE and update allowances while payment is PENDING; external IDs are placeholders and checkoutUrl is null. Real payment collection/confirmation is incomplete. |
| Appointments | Google Calendar sync is explicitly a placeholder; reminder delivery issue is B21. |
| WhatsApp setup | Cloud API, Embedded Signup/coexistence and experimental Baileys paths exist. Real account linking, reconnect, delivery, media upload and coexistence were not executed. |

Key evidence: [dashboard/page.tsx](<C:/Users/MSI/Documents/saas/apps/dashboard/src/app/(dashboard)/dashboard/page.tsx:20>), [team/page.tsx](<C:/Users/MSI/Documents/saas/apps/dashboard/src/app/(dashboard)/team/page.tsx:4>), [feature-page.tsx](<C:/Users/MSI/Documents/saas/apps/dashboard/src/components/dashboard/feature-page.tsx:9>), [auth-service.ts](<C:/Users/MSI/Documents/saas/apps/api/src/application/services/auth-service.ts:436>), [chatbot-service.ts](<C:/Users/MSI/Documents/saas/apps/api/src/application/services/chatbot-service.ts:183>), [billing-service.ts](<C:/Users/MSI/Documents/saas/apps/api/src/application/services/billing-service.ts:590>).

## Coverage by user flow

“Reviewed” means the relevant implementation was inspected; it does not mean an authenticated browser flow passed. Global B01–B03 may affect multiple modules.

| Flow | Audit coverage | Outcome / remaining check |
| --- | --- | --- |
| Register, login, verification, password reset | Public pages, frontend/auth code, token probe | B02, B17, B23; no real account created or password changed. Verify email delivery and expired-token UX. |
| Tenant selection, approvals, roles | Middleware/auth/team code and isolated probes | B01, B03, B16. Need OWNER/ADMIN/AGENT/VIEWER sessions in two disposable tenants for complete matrix. |
| Overview | Frontend | Mock metrics; compare with real analytics once connected. |
| Simulator | Frontend/service/shared inbound path | B05–B07 apply; no real simulator rows/messages created. |
| Inbox / handover | Frontend/service, search/media probes, realtime ownership | B02, B07, B10, B15, B19, B20, B22. Handover flags are checked in AI ingress; live round trip unverified. |
| Customers | Form/schema/inbound field probes | B04, B06. Authenticated import/export/edit/delete not executed. |
| Leads CRM | Frontend/routes/service | Tenant-scoped data paths exist; mutation permission coverage needs repair. Kanban persistence/import interactions remain browser checks. |
| AI Assistant | Frontend/settings/engine/provider paths | Tenant settings/RAG/usage integration exists; Gemini gap. No paid reply requested. |
| AI Agents | Frontend/CRUD/version/activation/test/live-ingress trace | B18. Test-playground/live consistency unresolved. |
| Knowledge Base | Upload/list/search/reprocess paths and mocked URL fetch | B14. Extraction, embeddings, worker retries and retrieval quality not run with live content/providers. |
| Chatbot Builder | Editor/save/publish/runtime code and two-message probe | B05 and incomplete action nodes. Full editor interaction/persistence not browser-tested. |
| Campaigns | Editor/audience/schedule/worker and cancellation probe | B08; external delivery and opt-out updates during queued campaigns need isolated follow-up tests. |
| Products | Frontend/catalog/stock service | CRUD exists; no authenticated stock mutation performed. |
| Orders | Form/create/update/confirmation code and foreign-ID probe | B11. Parallel confirmation/stock contention requires dedicated transaction tests. |
| Appointments | Forms/services/availability/reminders and timezone probe | B13, B21. Booking overlap concurrency/cancellation need transactional tests. |
| Analytics | Frontend/endpoints/export implementation | API-backed screens exist; live values and CSV/PDF contents not compared with fixtures. |
| Team | Frontend/backend roles/invite probe | B16; user-facing page remains a mock. |
| Settings / WhatsApp | Frontend/config/integration/ingress/worker code | B09, B22; no real connection, reconnect, send or credential changes. |
| Billing | Frontend/routes/subscription/catalog and permission/plan probes | B03, B12; payment-provider placeholders. No real subscription/payment changed. |
| Usage | Frontend/endpoints/limits and existing tests | Existing enforcement paths present; monthly/daily resets, concurrent reservation accounting and billing reconciliation need fixture-driven tests. |

Platform admin screens were inspected only where they intersect tenant approvals/plans/access; this was a user-side audit, not a full platform-admin audit.

## Validation and limits

| Check | Result |
| --- | --- |
| corepack pnpm test | PASS: 28 existing tests (18 API, 10 shared-types). Other workspaces report no tests. |
| Temporary isolated defect probes | PASS: 15 probes reproduced B01–B16; one probe covers both B06/B07. Passing here means the current defect was observed. |
| corepack pnpm -r typecheck | PASS across workspace packages/apps. |
| corepack pnpm --filter @novachat/database prisma:validate | PASS. |
| corepack pnpm typecheck | BLOCKED in its prerequisite Prisma generation: Windows EPERM renaming the query-engine DLL. Running API likely holds the DLL. Direct recursive typecheck above succeeded. |
| Unauthenticated live API smoke | All 19 sampled protected GET endpoints returned 401. This checks sign-in protection, not role/tenant isolation. |
| Public browser | Login/register/reset/account-status inspected; B17 observed. |
| Full build / live integrations / authenticated CRUD | Not run. No claim of end-to-end correctness. |

The 19 unauthenticated GET samples were /auth/me, /me/tenants, /inbox/conversations, /customers, /leads, /simulator/customers, /ai/settings, /ai-agents, /knowledge/documents, /chatbots, /campaigns, /products, /orders, /appointments, /analytics/overview, /team/members, /whatsapp/accounts, /billing/subscription and /usage/current.

Use the pinned pnpm 10.24.0 workspace version. Normal validation commands remain:

```powershell
corepack pnpm test
corepack pnpm -r typecheck
corepack pnpm --filter @novachat/database prisma:validate
```

After stopping relevant local API/worker processes to release the Prisma DLL, the normal full prerequisite workflow can be run:

```powershell
corepack pnpm typecheck
corepack pnpm build
```

The remaining authenticated browser work requires an existing test-tenant login. Use disposable fixtures with at least two tenants and multiple roles, then cover create/edit/search/filter/pagination/error/reload flows. External send/payment/provider checks require the corresponding controlled test integrations. These prerequisites were not substituted with fabricated sessions or live data changes.
