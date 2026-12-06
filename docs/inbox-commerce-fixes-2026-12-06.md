# Inbox and commerce completion

The Inbox, Orders, Products and Customers flows now use the existing API, permissions, queue providers and dashboard design. Bank-transfer SaaS billing is unchanged. This change does not configure or call a live WhatsApp account.

## Start with the database update

Stop old API/worker terminals. Start Docker Desktop if it is not already running, then run from the project directory:

```powershell
docker compose up -d postgres redis
corepack pnpm --filter @novachat/database exec prisma migrate status
```

Review the pending migrations. This change adds `20261206200000_commerce_stock_history`; earlier business-platform and push migrations may also be pending. Back up any important data, then apply the reviewed migrations:

```powershell
corepack pnpm --filter @novachat/database exec prisma migrate deploy
corepack pnpm dev
```

Run the separate worker in another terminal:

```powershell
corepack pnpm dev:worker
```

The existing worker ownership is preserved: experimental WhatsApp Web outbound messages are processed in the API process; the standalone worker handles the other jobs and Cloud API outbound processing when experimental sessions are disabled. Never reset the database to apply this update.

The migration creates an opening stock balance without changing current product quantities. It does not reconstruct old movements. Historical cancelled/refunded/returned orders are marked for stock review because they may already have been restocked manually. Review their opening stock and record any necessary correction through Products instead of receiving the same goods twice.

## Inbox at `/inbox`

- Previous/Next navigates conversation pages. Search and status/unread filters reset to page one. AGENT search combines the search filter with assignment visibility.
- Threads load the newest 50 messages and notes. Load earlier messages/notes retrieves bounded older pages using timestamp-and-ID cursors. Cursors must belong to the selected tenant and conversation.
- Drafts are kept per conversation while the page remains open. A failed request keeps the typed reply and attachment. Successful sends do not erase text typed while the request was in progress. Failed provider deliveries can be copied back into the composer using **Use as draft to retry**.
- Choose Text, Image or Document. Images support public HTTPS JPEG/PNG links up to 5 MB; documents support PDF links up to 10 MB. Captions are optional and limited to 1,024 characters. Direct file uploads, audio and video are not added by this change.
- Cloud API sends the checked public media link. WhatsApp Web sends downloaded, checked bytes. Downloads validate public addresses, pin DNS results, recheck redirects and enforce timeout/size limits.
- Queued is not delivered. Check the message's Sent/Delivered/Read/Failed status in the Inbox. Provider permissions, connectivity and messaging-window restrictions still apply.

## Orders at `/orders`

- Authorized commerce staff can save order, payment and delivery statuses with a timeline note. VIEWER stays read-only. Payment status records money received/refunded by staff; it does not perform a financial transaction.
- Confirming an order reserves stock and creates matching stock history in the same serializable transaction. Draft orders cannot bypass reservation by being marked paid or dispatched. Existing high-value approval rules remain enforced.
- Choose the customer's conversation and send a WhatsApp confirmation. The API verifies the conversation belongs to the order customer and tenant, then uses the existing outbound queue. The response and timeline say **queued**, not **sent**. Simulator confirmations stay in simulator conversations.
- A manual order needs a matching customer phone and an existing conversation to send its confirmation. The customer should message the connected WhatsApp number first. The conversation selector distinguishes accounts and simulator conversations.
- Cancelling a confirmed, unshipped order restores its remaining reserved stock automatically. Cancelling a draft adds no stock. Repeating cancellation cannot restore stock again.
- After cancelling a paid order, record the actual refund using Payment status Refunded and Order status Refunded. This records the refund without reopening the order or restoring stock a second time.
- Shipped/delivered orders require explicit receipt of returned goods. Mark delivery Returned, or cancel/refund the order, then enter the saleable quantity received for each item and a reason. Partial returns are supported; cumulative returns cannot exceed the ordered quantity. A retried request cannot apply twice.
- Restocking a deleted/archived product does not republish it. Returns/refunds do not automatically assume goods are saleable or physically returned.

## Products at `/products`

Click **Stock history** beside a product to see opening balance, manual adjustments, order reservations, cancellations and returns, with quantities, resulting balances, reasons and dates. History has Previous/Next pagination.

Authorized staff can record a positive or negative adjustment with a reason. Negative balances are rejected. Absolute stock edits compare the quantity seen when the form opened, so concurrent order activity produces a refresh error instead of being silently overwritten.

## Customers at `/customers`

Name and email may be empty. Invalid non-empty email and other validation problems are displayed beside the affected fields. API errors remain visible and the form is retained on failure. Saving a phone-only customer does not erase an existing customer's name/email.

## Acceptance checks after startup

1. Create a phone-only customer; retry with an invalid email and verify the email error. Correct it and save.
2. Use more than 30 conversations and a thread with more than 50 messages. Browse both pages, load older messages, and repeat search as AGENT with assigned/unassigned conversations.
3. Type a reply, make the API unavailable, send, and verify the draft stays. Switch conversations and back. Restore the API and send once. For provider failures, verify the message shows Failed and can be restored as a draft.
4. Send your own public test PNG and PDF to your own test WhatsApp account. Verify both Cloud/Web as applicable and confirm the actual attachment is received. A localhost/internal attachment link must fail.
5. Create a product with stock 5. Draft an order for 2. Confirm: stock must be 3 and history must show -2. Cancel before shipping: stock must be 5. Repeat cancellation: it must stay 5.
6. Confirm another order for 2, mark it shipped, then cancel: stock stays 3. Receive one returned item: stock becomes 4. Receive the other: stock becomes 5. Trying to return another item must fail.
7. Open the product edit form in two tabs. Change stock in one, then save the stale quantity in the other: the second save must request a refresh.
8. Record payment received and delivery Delivered, then fulfill an order. Send its confirmation; verify Inbox delivery and the destination phone, not just the order timeline.
9. Repeat protected actions as VIEWER and with IDs from another tenant. Writes must fail and the other tenant's messages, stock and orders must remain inaccessible.

Automated regression tests use mocked databases/providers. Database migration execution, real concurrent PostgreSQL transactions, physical-phone delivery and browser acceptance against live data still require these checks; no real messages or customer data were used during implementation.

## Validation completed

- API: 398 tests passed across 21 files, including inbox pagination/visibility, confirmation queueing, stock accounting, cancellation/refund transitions, tenant access, role restrictions and media validation/provider dispatch.
- Dashboard: 44 tests passed, including history merging and draft retention. Shared types: 37 tests passed, including optional customer fields and media/stock input validation.
- API and dashboard TypeScript checks, dashboard lint, and Prisma schema validation passed. The generated Prisma client includes the new fields; the database migration has not been applied.
- Dashboard production build passed, generating all 50 static pages, in an isolated source copy with the same shared UI, styling and lint configuration. The original workspace build had completed compilation/page generation but hit a Windows permission error while copying standalone build files. The existing warning about the missing Next.js ESLint plugin remains.
- Docker was not running, so migration execution and live database acceptance were not performed. No database reset, seed, live WhatsApp message or paid provider call was used.
