# Smart Business Digitalization Platform first release

NovaChat now supports a shared starting point for retail and service businesses: a public business website, WhatsApp product and booking inquiries, private business management, and daily reports. The existing tenant accounts, AI agents, inbox, orders, appointments, and manual bank-transfer subscription renewals remain the foundation.

## Available pages

| Path | Purpose |
| --- | --- |
| `/business` | Business name, logo, description, contact details, opening hours, policies, connected WhatsApp account, colour theme, and publication controls. Choose products, services, or both. |
| `/store/<workspace-slug>` | Public mobile-friendly website with product availability, prices, size/colour details, services, search, pagination, and WhatsApp inquiry links. Use the exact address shown on `/business`. |
| `/products` | Add or edit products, SKU, colour, size, price, and stock. Each size/colour combination is a separate stock record and should have its own SKU. |
| `/orders` | Review customer-confirmed drafts, confirm stock reservations, record payment, and manage delivery. |
| `/appointments` | Configure services, staff availability, bookings, and reminders. |
| `/business-reports` | Daily orders, paid order value by currency, appointments, unanswered inquiries, popular paid order items, and current low-stock/pending-order lists. Copy the report or open WhatsApp to send it yourself. |
| Header notification bell | Latest personal workspace notifications. New orders create notifications for active owners and administrators in the same transaction as the order. |
| `/ai-agents`, `/ai-assistant`, `/knowledge-base`, `/chatbot-builder` | Existing tools to configure the conversation, business knowledge, permitted actions, and handover. |
| `/settings` | Connect the business WhatsApp account. |
| `/simulator` | Test the conversation before using a real customer WhatsApp number. |

Website links open WhatsApp with an editable inquiry. Opening a link does not submit an order, book a time, or send a message automatically. The customer sends the inquiry, and the existing AI/flow confirmation process creates the actual record after confirmation. Orders remain drafts until staff confirmation reserves stock.

## Database update and startup

The new migration `20261206120000_business_platform` adds a BusinessProfile table and nullable colour/size fields to Product. It does not remove existing records or reset stock. New websites are unpublished by default.

At implementation time, the configured local PostgreSQL port `127.0.0.1:55432` was unavailable. The migration has **not** been applied. Apply it before using the updated API; its generated Prisma client now expects the new schema.

Stop previous API, worker and Prisma Studio processes in their terminals, then run from `C:\Users\MSI\Documents\saas`:

```powershell
docker compose up -d postgres redis
corepack pnpm --filter @novachat/database exec prisma migrate status
corepack pnpm --filter @novachat/database exec prisma migrate deploy
corepack pnpm dev
```

Pending migrations make `migrate status` report that an update is required. Review the names before `migrate deploy`, which applies pending migration files. Do not use database reset commands. Database ports and credentials must match the existing environment configuration.

For SMTP delivery, knowledge processing, reminders and other existing background jobs, use another terminal:

```powershell
corepack pnpm dev:worker
```

The existing WhatsApp Web outbound worker ownership is preserved: experimental sessions deliver from the API process; the standalone worker handles the other scheduled jobs.

## Retail acceptance test

1. Use an approved workspace with an active subscription or trial. Renew through the admin side after verifying the bank transfer when necessary.
2. In `/products`, create a test T-shirt with a distinct SKU, colour Black, size L, a test LKR price, and stock 3. Create a different size with a separate SKU and stock count.
3. Configure an AI agent for Sinhala and English. Enable `search_products`, `check_product_availability`, and `create_draft_order`, and allow draft-order creation. The agent must ask which variant is wanted when it is ambiguous.
4. Connect the correct WhatsApp account in `/settings`. In `/business`, select that account, fill in approved public information, choose the product or mixed layout, select Publish, and save. An unconnected or foreign-workspace account must not publish.
5. Open the generated `/store/<slug>` address in a private browser window. No login should be required. Only published workspace information and listed products/services should appear. Exact stock counts are hidden unless the owner explicitly enables them.
6. Click the Black/L product's WhatsApp button. Verify its name, size, colour and SKU are in the message. Send from another WhatsApp account, or test the equivalent conversation in Simulator first.
7. Ask for availability and then order. Cancel the first confirmation and verify no order is created. Repeat and confirm: exactly one draft order should appear, with the customer's real conversation details and the correct variant label/price. The owner notification bell should show the new order.
8. Staff confirmation must reduce that SKU's stock once. A second confirmation must not reduce it again. Requesting more than available stock must fail. Direct draft-to-paid/fulfilled changes must not bypass confirmation.
9. Confirmed item quantities cannot be edited, and cancelled/refunded orders cannot be reopened. The subsequent [inbox and commerce update](inbox-commerce-fixes-2026-12-06.md) adds stock history, automatic restoration for unshipped cancellations, and explicit partial receipt/restock for dispatched returns. Apply its migration before testing those workflows.

## Service acceptance test

1. In `/appointments`, create an active service with duration and price, set the business/staff timezone, and add staff availability.
2. Use the services or mixed website layout. The service should appear with its actual duration and price; a missing price displays as an inquiry rather than zero.
3. Enable the agent's service listing, availability, and booking tools and booking action. Add business policies to Knowledge Base and configure the existing assistant/agent. Website policy text is not automatically imported into the AI knowledge base.
4. Use Request a booking on the public website. The conversation must check real availability, ask for required details, and ask for confirmation before saving a booking.
5. Confirm the appointment in `/appointments`, then test an existing reminder through the normal worker. A second overlapping booking must fail. Cancelling or changing an appointment before its reminder must stop stale delivery.

## Reports and access checks

- `/business-reports` uses the workspace timezone for date boundaries. Paid order value uses the current payment status of orders created on that date, includes PAID and SUCCEEDED, excludes cancelled/refunded orders, and keeps currencies separate. It is not a cash-receipts report.
- Pending orders and low stock are current totals. Unanswered inquiries count currently open/pending conversations whose latest message is inbound and belongs to the selected reporting day.
- Automatic scheduled owner WhatsApp reports are not enabled. Share on WhatsApp opens a prepared message; the user chooses a recipient and sends it.
- Switch between two workspaces and verify profiles, products, reports, and notifications remain separate. VIEWER users must not change business publication or product stock. A tampered WhatsApp account ID from another tenant must fail.
- Unpublish the site and confirm a private browser receives Website unavailable. The same public read must be unavailable for suspended/unapproved workspaces and expired subscriptions.
- Draft/private product records, customer lists, orders, staff identities, credentials, and account tokens must not appear in public API responses.

## Later releases

1. Custom domains with domain ownership verification, HTTPS provisioning and correct tenant resolution; richer template/content editing and image uploads.
2. Scheduled owner WhatsApp reports with explicit recipient configuration, template support where required, delivery receipts, retries and idempotency.
3. Reservation expiry, grouped variant presentation, and supplier/purchase records. Stock history and cancellation/return/restock workflows are covered by the subsequent inbox and commerce update.
4. One-time setup-fee invoices and bank-transfer reconciliation, separate from monthly SaaS entitlement. Online payments are not part of the current billing model.
5. Customer-requested modules, production deployment/backups/monitoring, and live end-to-end WhatsApp and SMTP acceptance tests.

The first release adds these capabilities to the existing monorepo; it does not establish production readiness. Real provider delivery and a deployed/custom-domain website still require configuration and acceptance testing.

## Validation completed

- API regression tests exercised tenant access, public data filtering, publication/subscription checks, variant availability, transactional order notifications, and stock confirmation. The final affected suites passed 72 tests after updating the existing product-search expectation to include listed out-of-stock items.
- Dashboard tests passed 32 tests; shared contract/timezone tests passed 28 tests.
- API and dashboard TypeScript checks, dashboard lint, Prisma schema validation, and the dashboard production build passed. The production build used a temporary source copy to avoid replacing an existing development build.
- Database migration execution, browser acceptance against real data, live WhatsApp delivery, paid AI calls, and SMTP delivery were not performed. Follow the acceptance steps above after applying the migration and configuring the services.
