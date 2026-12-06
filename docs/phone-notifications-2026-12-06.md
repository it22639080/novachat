# Phone notification setup

NovaChat can deliver browser Web Push notifications to Android and supported iPhone/iPad Home Screen apps. Open `/notifications` from the sidebar or notification bell. Users explicitly enable notifications; opening the page never prompts automatically.

## What is connected

- New personal workspace notification records are picked up by the standalone worker every 15 seconds when configured. Incoming messages (Cloud API, WhatsApp Web and simulator), new/updated/cancelled bookings and internal appointment reminders now create personal alerts, alongside existing order and usage alerts. Records commit in the same database transaction as the message/booking and use stable per-event recipient IDs.
- Active owners/admins/managers receive incoming-message and booking alerts. The assigned non-viewer member also receives them; unassigned incoming conversations notify active agents. Unassigned bookings/reminders still reach owners/admins/managers. Tenant-wide/admin-only records without a user recipient are excluded from phone delivery.
- Lock-screen text is generic. Customer names, phone numbers, message text, order values and API keys are never placed in the push payload. Tap to open `/notifications`; authentication and current workspace access still apply. If the alert belongs to another workspace, select that workspace from the workspace menu.
- One browser installation receives alerts for one selected workspace/account. Enabling a different workspace moves its subscription. Different phones can select different workspaces. Up to ten devices per user/workspace are supported.
- Turn off disables the device subscription. Sign out also removes the backend binding and unsubscribes the browser. Removed memberships, suspended/deleted workspaces and deleted users are checked before background delivery. Expired subscriptions can still receive personal renewal/usage notifications; push does not grant access to paid automation.
- Push permission, phone focus/battery settings, network availability and browser/OS support affect delivery. This is not a guarantee of immediate delivery.

## One-time server setup

The application database migration and real push delivery were **not** executed during development. An isolated PostgreSQL test cluster verified event records/booking concurrency without touching the application database. No VAPID keys were created in the real environment. The API and worker need the same keys and database schema.

1. Stop old API/worker/Prisma Studio terminals. Start the existing local database and Redis if needed:

   ```powershell
   docker compose up -d postgres redis
   corepack pnpm --filter @novachat/database exec prisma migrate status
   corepack pnpm --filter @novachat/database exec prisma migrate deploy
   ```

   Review pending migration names first. This feature adds `20261206160000_web_push`; the earlier business-platform migration may also be pending. Do not reset the database. The generated Prisma client already expects the new tables.

2. Generate the keys with your real support email address. Replace the example email below:

   ```powershell
   corepack pnpm --filter @novachat/api setup:web-push mailto:you@your-domain.com
   ```

   This saves `WEB_PUSH_PUBLIC_KEY`, `WEB_PUSH_PRIVATE_KEY` and `WEB_PUSH_SUBJECT` privately in `apps/api/.env`, without printing keys or replacing existing Web Push configuration. Do not commit that file. On hosting, set the same three values privately in both API and worker environment settings. Rotating keys requires users to enable notifications again.

3. Start the applications and the separate worker:

   ```powershell
   corepack pnpm dev
   ```

   In another terminal:

   ```powershell
   corepack pnpm dev:worker
   ```

4. For a real phone, serve the dashboard and its API over HTTPS with the existing production API URL, CORS and cookie settings configured. A phone's `localhost` points to the phone, not your computer. Plain `http://192.168...` does not support this feature. Desktop localhost can be used for development. No deployment or tunnel was created by this change.

The existing WhatsApp Web outbound queue ownership is unchanged. Phone push runs in the standalone worker, regardless of the selected WhatsApp provider. No customer WhatsApp message is sent by this feature.

## Android

1. Open the HTTPS dashboard in a supported browser such as Chrome and sign in.
2. Select your workspace, then open Notifications.
3. Tap **Enable on this phone**, then allow the browser permission prompt. Installing the dashboard using Add to Home Screen is optional where the browser supports background push.
4. Tap **Test on this phone**. This tests the phone's permission/display only; it does not test the backend delivery service.
5. Tap **Test server delivery**, then minimize NovaChat. This queues a personal test alert for this user's enabled devices in the selected workspace. Check the phone panel; a queued result alone does not confirm delivery. Repeated clicks within one minute normally reuse the recent test notification.

## iPhone / iPad

1. Use iOS/iPadOS 16.4 or later.
2. Open the HTTPS dashboard in Safari. Use **Share → Add to Home Screen**.
3. Open NovaChat using the new Home Screen icon, sign in and select the workspace.
4. Open Notifications → **Enable on this phone** → Allow.
5. Check phone notification/Focus settings if the notification does not appear.

Apple's [Home Screen and permission requirements](https://developer.apple.com/documentation/usernotifications/sending-web-push-notifications-in-web-apps-and-browsers). Use **Test server delivery** after enabling, as on Android.

## End-to-end acceptance test

1. Enable a phone for an active workspace as its owner/admin. Keep the API, worker, PostgreSQL and Redis running with matching configuration.
2. First queue **Test server delivery**. Then test a new incoming message from a separate WhatsApp number, a booking, a reschedule, a cancellation, a scheduled internal reminder and an order. Confirm each personal notification is visible in the dashboard bell. Older notifications from before enabling are not replayed.
3. Close/minimize the dashboard and check the phone notification panel. The worker scans every 15 seconds; browser provider/network scheduling can add delay.
4. Tap the alert, verify login/workspace access and check the matching notification. No private order/customer details should appear on the lock screen.
5. Repeat with two users/workspaces. An alert must not be delivered to another user's device. VIEWER users can manage their own device preference but cannot change workspace settings or other people's subscriptions.
6. Turn off or sign out, create another order, and verify no new alerts arrive on that device. Already accepted/in-flight alerts may still appear; OS notification history is not erased by sign-out.
7. Remove membership/suspend the workspace and verify delivery stops. Restore access and explicitly enable notifications again.

## Delivery behavior and validation limits

Device leases prevent concurrent workers from claiming the same device. Provider acceptance is recorded per notification/device, so late-committing records are not skipped by a timestamp cursor. A process crash after provider acceptance but before saving the receipt can retry; the stable notification tag replaces an existing panel entry where supported. Exactly-once delivery is not claimed.

HTTP 404/410 removes an expired endpoint; permanent provider rejection disables it; transient failures back off. Notifications are eligible for 24 hours after creation and only after the device was enabled. Provider TTL is one hour. Receipt metadata is cleaned after seven days without deleting the original business notifications. There is no offline page/API caching.

Automated tests mock push providers and databases and cover endpoint restrictions, user/workspace binding, opt-out, removed memberships, retries, notification click targets and private lock-screen content. Passing those tests does not verify an actual Android/iPhone push. Apply the migration, configure keys and complete the phone acceptance steps before announcing live support.

As of this implementation, the user has an Android phone ready but the application is **localhost only**. Neither an Android nor an iPhone background delivery test has been completed. A phone-accessible HTTPS dashboard/API is the next prerequisite; no public tunnel or deployment was created.
