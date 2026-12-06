# Selected user-flow fixes — 18 September 2026

This change addresses the eight items selected from the user-flow audit (nine audit IDs because the messaging item covers both customer fields and channel separation). The application structure, queue ownership, existing design and external integration choices are preserved.

| Selected issue | Result |
| --- | --- |
| B01: tenant token bypass | Tenant-protected HTTP endpoints recheck current active membership, deletion flags, tenant approval and current role. Token permissions are discarded at the tenant boundary. |
| B03: viewer subscription cancellation | Subscribe, upgrade and cancel require OWNER/ADMIN plus the existing tenant.manage permission. Dashboard controls follow those permissions. Other unselected route permission findings remain outside this change. |
| B11: foreign customer/conversation order references | Create and update validate related customer and conversation ownership inside the order transaction. Updates also validate retained references. |
| B06/B07: lost customer fields / mixed channels | Incoming messages preserve existing custom fields and avoid replacing real WhatsApp identity with simulator defaults. Conversation lookup includes the WhatsApp account ID. |
| B02: lost workspace after token refresh | An HttpOnly workspace preference survives access-cookie expiry. Refresh validates it against the user's current memberships and rebuilds roles/permissions. Concurrent dashboard requests share a refresh, and the auth UI reloads current session information. |
| B05: restarted chatbot questions | Live flows persist their waiting node and collected answers in Redis, scoped to tenant/conversation. Replies resume from that node; buttons/lists wait for a reply as well. New flow versions restart safely. Builder preview supports continuation and a Restart test control. |
| B12: overwritten billing plans | Default-plan upsert creates missing plans without replacing existing settings or reactivating deleted/disabled plans. |
| B13: ignored appointment timezone | Availability converts staff-local hours to real instants, filters the requested day in the viewer timezone, handles DST gaps/folds, and checks conflicts against those instants. The dashboard converts selected slots and manual local times consistently and filters its calendar in the configured timezone. |

## Validation

- `corepack pnpm test`: 76 passed — 55 API, 19 shared-types, 2 dashboard. The 48 added tests cover the selected failures and relevant allowed paths.
- `corepack pnpm -r typecheck`: passed, including both administration apps' shared dependencies.
- `corepack pnpm --filter @novachat/database prisma:validate`: passed.
- `corepack pnpm build`: passed for shared packages, API, dashboard and super-admin. Next.js emitted non-blocking Webpack cache snapshot and missing Next ESLint plugin warnings.
- `git diff --check`: passed.

Database operations, providers, realtime publication and Redis are mocked in the regression suite. This verifies application behavior without modifying tenants, sending messages or using paid providers. Full authenticated browser interaction and real integration delivery are still unverified.

## Local use and remaining limits

- Existing signed-in sessions should reselect their workspace once after this update, or sign in again, to establish the new workspace preference cookie.
- Redis must remain available for live chatbot continuation. Waiting state expires after seven idle days and is cleared when the runtime finishes a flow. API process restarts retain state while Redis retains its data.
- No database migration or new dependency is required. No API/worker ownership change was made.
- Previously overwritten customer data, historically mixed conversation messages, or existing invalid cross-tenant references are not rewritten automatically. Recovering historical data requires reviewing the affected records/backups.
- Unselected audit findings and existing placeholders remain, including live AI Agent routing, webhook signatures, knowledge URL restrictions, reminder delivery and payment-provider integration.

The original audit is retained as a historical snapshot; its selected findings describe the pre-fix implementation.
