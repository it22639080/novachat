# Bank transfer subscriptions and manual admin renewal

Updated: 27 November 2026. This supersedes the earlier pending-checkout workflow in this document. Online payments are intentionally deferred at the owner's request.

## Operating workflow

1. The customer contacts you for bank details and pays outside NovaChat.
2. You verify the transfer in your bank.
3. Sign in as a platform administrator and open **Subscriptions** in either the dashboard admin area (/admin/subscriptions) or the separate super-admin app.
4. In **Renew after bank transfer**, search for the business and select it explicitly. Choose an active plan and a monthly/yearly renewal period.
5. Review the expiry in your local timezone. The suggested date extends remaining active/trial access by one calendar month/year, or starts from now for expired access. You may edit it; the server rejects past dates and shortening existing active access.
6. Optionally enter the bank transfer reference, confirm that you received the transfer, and click **Renew subscription**.
7. The customer's subscription becomes ACTIVE with the selected plan and exact expiry. Refresh the customer's Billing page to see the result.

No bank account details or support contact details were invented. Provide those directly to customers until you configure a published contact/payment instruction page.

## Behavior and safeguards

- Both admin interfaces use the same shared renewal form and platform-admin API. Tenant owners/admins cannot call the renewal endpoint; the service also checks the current platform-admin record, including after a role is revoked.
- The business must already be ACTIVE or APPROVED. Renewal does not bypass account approval or suspension controls.
- Renewals are scoped to the explicitly selected business. The legacy user-plan endpoint also requires a tenant ID, ownership match, expiry and payment confirmation, so it cannot silently renew the first business owned by a user.
- Customer Billing displays subscription dates, usage, plan information, bank transfer instructions and existing invoices. Checkout/provider selectors and self-service plan activation are removed. Subscribe/upgrade API calls reject all providers without creating payments or changing access.
- Existing registration trials remain in place. Customers cannot restart a trial through billing endpoints.
- Renewal clears trial/cancellation fields and disables automatic renewal. Other active/pending subscriptions for that business are superseded. Old open checkout invoices on cancelled subscriptions are voided and their pending payments cancelled.
- A serializable database transaction updates subscription, usage settings and audit history together. Repeating the same active plan/cycle/expiry is a no-op; it does not add another month or duplicate the audit entry.
- Existing usage consumption and extra credits are preserved. Legacy admin plan limits are normalized for customer display/enforcement; admin edits write compatible AI, team and storage limit names. Aggregate WhatsApp limits are retained separately from conversation/campaign counts. A legacy plan without explicit AI cost caps preserves existing tenant caps (new limit records use database defaults).
- The audit entry records the administrator, business, previous/new expiry, plan, billing cycle and optional bank reference. This is an admin confirmation, not automated bank verification. Direct renewal does not create a new invoice or payment receipt and therefore does not add to invoice/payment revenue totals; keep bank-transfer bookkeeping separately at this stage.
- Previously recorded manual invoices/payments remain reviewable for compatibility. Online provider callbacks remain unavailable; they cannot grant access.
- API/worker WhatsApp queue ownership and tenant access controls are preserved. No migration is required.

## Verification

Backend regression tests cover admin and customer permissions, explicit tenant ownership, expired/new/trial/cancelled subscriptions, preserved active time, rejected past/stale expiries, duplicate submissions, legacy plan limits, preserved usage/credits/cost caps, audit history, pending-payment compatibility, transaction retry and blocked unpaid resource usage. Database/provider interactions are mocked; no real subscription, bank payment or WhatsApp message was changed for verification.

Validation passed: 133 tests (API 104, dashboard 10, shared types 19); the 79 payment/user-flow regression cases were rerun after final backend changes. Shared types/UI builds, API build/typecheck, dashboard/super-admin typechecks and lint, and git whitespace checks passed. Both Next.js production builds passed in the existing isolated source snapshot, using installed dependency links and without overwriting running development build directories. Next reported the existing missing ESLint plugin warning and the dashboard reported non-fatal cache snapshot warnings. A browser-only demo preview could not be bundled because of a local file-access restriction, so no browser interaction or live bank/subscription renewal is claimed. Existing unrelated audit findings remain separate work. This change enables the requested manual operating model; it does not assert that every part of the SaaS is ready for production.
