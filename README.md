# NovaChat AI

Enterprise-grade multi-tenant SaaS foundation for AI-powered business messaging.

Phase 1 created the project foundation. Phase 2 added the complete Prisma schema foundation for the multi-tenant SaaS core. Phase 3 adds authentication, tenant switching, RBAC, and team access control. WhatsApp connection flows, chatbot runtime logic, billing provider integration, and production workflows are intentionally not implemented yet.

## Monorepo Structure

```text
novachat-ai/
  apps/
    api/            Express API foundation
    dashboard/      Business dashboard app
    super-admin/    Platform operator app
  packages/
    config/         Shared lint, format, and Tailwind config
    database/       Prisma schema, generated client setup, database scripts
    shared-types/   Shared Zod schemas and TypeScript contracts
    ui/             Shared Shadcn-style UI primitives
  docs/
  docker-compose.yml
  README.md
  .env.example
```

## Architecture

- `apps/api` uses modular clean architecture folders: `domain`, `application`, `infrastructure`, `presentation`, and `shared`.
- `packages/database` owns Prisma and PostgreSQL schema access.
- `packages/shared-types` owns shared API contracts, auth roles, tenant DTOs, and pagination schemas.
- `packages/ui` owns reusable UI components consumed by both Next.js apps.
- `packages/config` owns shared ESLint, Prettier, and Tailwind foundation config.

## Phase 2 Database Core

The database schema now includes the multi-tenant foundations for:

- Platform identity: `User`, `Tenant`, `TenantMember`, `Role`, `Permission`, `RolePermission`
- Billing and usage: `Plan`, `Subscription`, `UsageMetric`, `Invoice`, `Payment`
- Security tokens: `ApiKey`, `RefreshToken`, `PasswordResetToken`, `EmailVerificationToken`
- WhatsApp and messaging: `WhatsAppAccount`, `Customer`, `Conversation`, `Message`
- CRM and commerce: `Lead`, `LeadStage`, `Tag`, `Note`, `Product`, `ProductCategory`, `Order`, `OrderItem`
- Scheduling and growth: `Appointment`, `Campaign`, `CampaignRecipient`, `Notification`
- AI/RAG: `Chatbot`, `ChatbotFlow`, `KnowledgeBaseDocument`, `KnowledgeBaseChunk`, `AiAssistant`, `AiLog`

Every tenant-owned model includes `tenantId`. RAG chunks use pgvector with `vector(1536)` and a cosine index for future tenant-filtered retrieval.

## Phase 3 Auth And Access

Implemented backend endpoints:

- `POST /api/auth/register`
- `POST /api/auth/login`
- `POST /api/auth/logout`
- `POST /api/auth/refresh`
- `POST /api/auth/forgot-password`
- `POST /api/auth/reset-password`
- `GET /api/auth/me`
- `GET /api/tenants/my-tenants`
- `POST /api/tenants/switch`
- `POST /api/team/invite`
- `GET /api/team/members`
- `PATCH /api/team/members/:id/role`
- `DELETE /api/team/members/:id`

Authentication uses httpOnly cookies for access and refresh tokens. Passwords are hashed with the bcrypt algorithm through `bcryptjs`, avoiding native build fragility while producing bcrypt-compatible hashes. Refresh tokens are stored only as SHA-256 hashes and rotate on refresh.

Dashboard auth pages now include register, login, forgot password, reset password, tenant selector, protected dashboard routes, token refresh, logout, and a profile area in the topbar.

## Phase 1 Backend Foundation

Included:

- Node.js + Express + TypeScript.
- Prisma-ready PostgreSQL access through `@novachat/database`.
- Redis and BullMQ-ready infrastructure adapters.
- Socket.IO-ready HTTP server.
- Zod validation.
- Central error handling.
- Central API response helper.
- Pino logger with secret redaction.
- Environment variable validation.
- Modular route/controller/service/repository layout.

Current API routes:

- `GET /api/v1/health`
- `GET /api/v1/me/tenants`
- `GET /api/v1/tenants/:tenantId/audit-logs`

## Phase 1 Frontend Foundation

Dashboard app:

- Next.js 15 App Router.
- TypeScript + Tailwind CSS.
- Shadcn-style shared UI package.
- Framer Motion dashboard shell.
- Auth placeholder pages.
- Sidebar, topbar, responsive layout.
- Empty overview states.
- Dark mode support.

Super Admin app:

- Next.js 15 App Router.
- Basic platform admin shell.
- Shared UI package.
- Dark mode-ready styling.

## Local Setup

Copy environment files:

```bash
cp .env.example .env
cp apps/api/.env.example apps/api/.env
cp apps/dashboard/.env.example apps/dashboard/.env.local
cp apps/super-admin/.env.example apps/super-admin/.env.local
```

Database commands read `DATABASE_URL` from the workspace `.env` first, with package-level database env files available for overrides. Keep real secrets in ignored `.env` files only.

Install dependencies:

```bash
pnpm install
pnpm approve-builds --all
```

Start PostgreSQL and Redis:

```bash
docker compose up -d postgres redis
```

Generate Prisma client:

```bash
pnpm db:generate
```

Create a local migration:

```bash
pnpm db:migrate
```

Seed demo data:

```bash
pnpm db:seed
```

Reset local database:

```bash
pnpm db:reset
```

Run all apps:

```bash
pnpm dev
```

Run apps individually:

```bash
pnpm dev:api
pnpm dev:worker
pnpm dev:dashboard
pnpm dev:super-admin
```

Run `pnpm dev:worker` in a separate terminal when you need background queue processing for Knowledge Base documents and scheduled usage jobs. The API process intentionally does not run heavy workers, so login and dashboard requests stay responsive.

### Testing dashboard navigation speed

`pnpm dev` runs development servers. A page's first visit can wait for compilation; automatic Next.js link prefetching is enabled in production. Internet signal strength does not determine local compilation time.

To test the dashboard without per-page development compilation, stop its development server first (`Ctrl+C` in that terminal), then run from the repository root:

```powershell
corepack pnpm build:dashboard
corepack pnpm start:dashboard
```

Open [the dashboard](http://localhost:3000). The build command builds only the dashboard and its shared UI/contracts; it does not generate Prisma, migrate, or seed the database. The start command serves the existing standalone build, including its static assets. Keep PostgreSQL, Redis, the API, and any required workers running separately. If you stopped the combined `pnpm dev` command, restart `corepack pnpm dev:api` and `corepack pnpm dev:worker` in separate terminals. Do not run `dev:dashboard` alongside `start:dashboard`: they share port 3000 and the `.next` directory. Rebuild after code or public environment configuration changes. For editing with hot reload, stop the production dashboard and return to `corepack pnpm dev:dashboard`.

Customer routes have a shared loading boundary and sidebar pending indicators. Charts on Overview, Analytics, and Usage load separately from their forms and metrics. API data still reloads with the existing tenant and permission checks; no customer data cache bypasses those checks.

### Keeping a QR-linked WhatsApp session connected

The experimental WhatsApp Web connection runs in the API process, independently of the dashboard browser tab. Credentials and Signal keys are saved encrypted in PostgreSQL. Keep the database and `WHATSAPP_SESSION_ENCRYPTION_KEY` unchanged across restarts; do not regenerate the key or reset the database to resolve a connection problem.

Temporary disconnects retry with increasing delays. `WHATSAPP_WEB_MAX_RECONNECT_ATTEMPTS` sets the number of quick retries (default five), after which retries continue every five minutes. The API also checks for eligible saved sessions every 30 seconds, including sessions interrupted during startup. A crashed API's Redis ownership lease can take up to 90 seconds to expire before another process can resume that session.

Explicit Disconnect/Logout, invalid authentication, and a connection replaced by another session stop automatic reconnect. Reconnect resumes a manually disconnected session; if WhatsApp invalidated the link, use Logout and Delete Session and scan a new QR. Keep only one intended API owner for a linked session. The existing worker ownership rule is unchanged.

For continuous service, the API, PostgreSQL and Redis must stay running on an always-on host. Closing the dashboard is fine; stopping the API or putting the host to sleep interrupts delivery. Saved credentials allow recovery after restart, but cannot prevent WhatsApp from revoking a linked device.

Manual checks using your own test account:

1. Link the QR in Settings and wait for `CONNECTED`. Close and reopen the dashboard; the session should remain connected.
2. Restart only the API without changing its database or encryption key. The existing session should reconnect without a new QR.
3. Temporarily disconnect the host's network, restore it, and allow for the retry delay (up to five minutes after repeated failures).
4. Click Disconnect and wait; it must stay disconnected until Reconnect is selected.
5. Log out the device from the phone; automatic reconnect must stop and a fresh QR link will be required.

Automated session tests use simulated sockets and storage failures. They do not send real WhatsApp messages or replace an extended live-device stability test.

For a hosted QR deployment:

- Run a persistent API process with sleep/scale-to-zero disabled. Keep one API replica for this deployment; it owns both the QR sockets and their outbound queue. The separate worker handles the other jobs.
- Configure the host to restart crashed processes. `start:railway` runs the API and worker together and now treats either child's unexpected exit as a failure so that the host can restart the service. Allow at least 45 seconds of termination grace when using this launcher.
- Keep PostgreSQL data on persistent storage with backups and retain the same session encryption key. Redis ownership commands use a separate connection with five-second timeouts; BullMQ's existing retry behavior is unchanged.
- The session heartbeat also checks the transport: a silently closed socket or a handshake stuck for two minutes is recovered. Healthy idle connections and an active QR waiting to be scanned are left alone. Baileys' own 30-second keepalive remains enabled.
- WhatsApp version lookups are shared and cached for six hours after a successful lookup, avoiding a fresh external metadata request for each reconnect. A fallback version is cached for only a minute.
- API shutdown closes dashboard WebSocket transports, drains outbound work, then saves and closes QR sessions. A browser left open must not block credential saving during a hosting restart.

After deploying, repeat the restart/network/manual-disconnect checks above and run a 24–48-hour test with your own linked number. Hosting has not been deployed or live-device stability verified by these code changes. QR logout/revocation still requires linking again; no code change can guarantee that WhatsApp will never invalidate the session.

## Docker

Infrastructure only:

```bash
docker compose up -d postgres redis
```

Application placeholders:

```bash
docker compose --profile app up --build
```

## Validation

```bash
pnpm build:packages
pnpm typecheck
pnpm test
pnpm build
```

## Next Step

Phase 2 should implement authentication and tenant onboarding:

- User registration/login.
- Tenant creation transaction.
- Owner membership creation.
- JWT issuance.
- RBAC enforcement tests.
- Dashboard onboarding flow.
