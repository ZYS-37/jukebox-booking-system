# Slice 0 guide: build the UAT foundation

**Status:** Guided implementation
**Updated:** 18 December 2026
**Depends on:** [Product Workflows and Architecture](PRODUCT_WORKFLOWS_AND_ARCHITECTURE.md) and [Rough UAT implementation plan](ROUGH_UAT_IMPLEMENTATION_PLAN.md)

Slice 0 ends with an isolated UAT bot, website, API, and database; a fresh schema; a seeded administrator; a transaction/outbox writing primitive; and a health-only deployed API. Telegram authentication, approval buttons, bidding, and booking behavior belong to later slices.

## Before starting

Work against a new UAT database. The existing `server/schema.sql` is a legacy fresh-install schema and contains email/password/OTP, primary/extra, displacement, and band confirmation fields. The existing `server/index.js` mounts handlers that expect those columns. Do not deploy the new schema while those handlers remain mounted.

Record the UAT resource names and URLs in a local, ignored environment file or password manager. Never commit bot tokens, OIDC secrets, database URLs, private keys, webhook secrets, or real member data.

Recommended working order: repository changes first, then UAT resources, then the deployed smoke check. This lets the public URLs point to a working health-only app when they are registered with Telegram.

## Step 1 — Define the UAT boundary

Create a short `docs/UAT_OPERATIONS.md` as the operator runbook. It should identify, without secrets:

- UAT frontend URL and public API URL.
- UAT bot username and Main Mini App URL.
- Separate UAT database project and Google Calendar ID reference.
- Who holds BotFather, hosting, database, and Calendar access.
- Where secrets are stored and how to rotate them.
- The exact bootstrap, schema, health, and teardown commands once implemented.

Use distinct names and domains so testers cannot confuse UAT with production. The app must never connect a UAT bot to a production database or Calendar. If an isolated Google Calendar is not ready, leave Calendar delivery disabled for Slice 0; the dedicated calendar is required before the final UAT pass.

**Checkpoint:** A teammate can tell which resources are UAT and find their non-secret URLs without asking the implementer.

## Step 2 — Replace the schema for a fresh install

Treat `server/schema.sql` as the canonical baseline for an empty UAT database. Review it as one change; do not edit a live database by hand and then forget to update the file. Add a `server/scripts/checkSchema.js` or SQL check that verifies expected tables and constraints after installation.

Use these entities and minimum fields. Add details only when a later slice needs them:

| Table | Slice 0 fields and constraints |
| --- | --- |
| `users` | `id`, unique `telegram_user_id BIGINT`, separate nullable `telegram_private_chat_id BIGINT`, display name, role, status, MR certification, timestamps. Account states include `onboarding`, `pending`, `approved`, `rejected`, `suspended`. |
| `sessions` | Hashed opaque token, user FK, created/expiry/last-used/revoked timestamps. No plaintext token in the database. |
| `approval_requests`, `approval_events` | Applicant FK, status, decision actor/source/timestamp, optional reason; append-only decision history. |
| `bands`, `band_members` | Name, type, active flag, leader/member relationships. |
| `booking_weeks`, `bidding_windows` | Unique Monday date, normal/holiday mode, explicit release phase, actor and timestamps. Missing windows mean closed. |
| `bids`, `allocation_runs`, `allocation_results` | Band and slot choices; run snapshot and suggested/final winners; override and tie metadata. |
| `booking_requests` | Requester, optional band, slot, request status, admin decision, timestamps. Pending requests do not occupy slots. |
| `bookings`, `booking_events` | Confirmed booking owner/type/slot, later release/cancellation state and audit history. |
| `bot_action_tokens` | Hashed opaque action token, intended action/subject, expiry and consumed timestamp. |
| `outbox_events` | Event ID, type, JSON payload, deduplication key, status, attempts, next attempt time, timestamps, last error. |
| `system_settings` | Only settings still used by the new design; no global `holiday_mode` switch. |
| `schema_migrations` | Applied baseline version and timestamp, used by `/api/ready` and future migrations. |

Important SQL checks to include in the baseline:

```sql
-- Only a confirmed booking blocks a room slot.
CREATE UNIQUE INDEX bookings_one_confirmed_per_slot
ON bookings (slot_date, slot_time)
WHERE status = 'confirmed';
```

Inside `booking_weeks`, define `target_week_monday` with a named `booking_weeks_monday_unique` constraint. One Monday must identify one booking week.

Add checks for the eight valid two-hour start times and for one owner of each booking: a band booking references a band, while an individual booking references a user. Use `DATE` for slot dates and `TIME` for Singapore wall-clock slot starts; use `TIMESTAMPTZ` for event/deadline/audit instants. Timezone conversion belongs in the application and must be explicit.

If the database provider exposes a browser Data API, keep it closed: enable row-level security without public policies on application tables. Only the trusted API and setup scripts receive database credentials.

Do not add `email`, `password`, OTP tables, `slot_category`, displacement status, `band_confirmation_status`, or `band_confirmation_deadline`. The source-of-truth document defines request and booking states.

**Checkpoint:** An empty UAT database accepts the complete baseline once. The schema check finds every required table, unique Telegram ID, and partial confirmed-slot index. A duplicate Telegram ID or second confirmed booking for one slot is rejected by PostgreSQL.

After implementing the scripts, a repeatable local setup should look like this from the repository root (with credentials supplied through ignored environment settings):

```powershell
npm --prefix server run db:install-schema
npm --prefix server run db:check-schema
npm --prefix server run db:bootstrap-admin
npm --prefix server run db:seed-uat
```

The guarded installer reads `server/.env`, refuses a nonempty schema, and applies the baseline in a transaction. Alternatively, run the exact committed `server/schema.sql` in the UAT database SQL editor, then run the same checks and bootstrap scripts. The baseline records its version in `schema_migrations` as part of installation.

## Step 3 — Make the server start safely against the new schema

For the Slice 0 deployment, `server/index.js` should mount only `/api/ping`, `/api/ready`, and an error handler. Do not mount `authRoutes`, `bidRoutes`, `adminRoutes`, `individualRoutes`, or `bandRoutes` yet: they still depend on removed columns and old rules. Do not import `telebot.js` or `schedule.js` at startup yet. Add new route groups only when their slice is implemented.

`/api/ping` reports that the process is alive. `/api/ready` performs a short database query and confirms the baseline schema version exists; it returns a non-secret error on failure. Keep the readiness check read-only. Server startup should fail clearly if required configuration is missing, but disabled Slice 1–6 integrations must not be required to start Slice 0.

Keep `server/db.js` as the PostgreSQL pool, but remove reliance on its legacy callback result shape for new code. Do not globally coerce all PostgreSQL `BIGINT` values to JavaScript numbers; represent Telegram IDs as validated decimal strings at the application boundary and pass them as parameters to `BIGINT` columns. New repositories use parameterized `pg` queries directly.

For the initial UAT deployment, React may render a simple “UAT setup in progress” page. Do not expose the old login, signup, password reset, or booking routes as working screens against the new schema.

**Checkpoint:** The API starts with the new schema, `/api/ping` returns healthy, `/api/ready` verifies database readiness, and old `/api/auth/login` or `/api/individual/book` paths are not served.

## Step 4 — Add the transaction and outbox writing primitive

Create a small `withTransaction(work)` helper in the database layer. It checks out one client from the pool, begins a transaction, passes that same client to every repository call, commits on success, rolls back on error, and releases the client in `finally`. Never use `pool.query()` for one of the steps inside that transaction.

Add `appendOutboxEvent(client, event)` using the same checked-out client. Give each event an ID and a unique deduplication key chosen by the application service. Slice 0 does not need an event delivery worker; Slice 2 will start one for approval messages.

An illustrative service shape is:

```js
await withTransaction(async (client) => {
  await client.query('UPDATE users SET status = $1 WHERE id = $2', ['pending', userId])
  await appendOutboxEvent(client, {
    type: 'user.approval_requested',
    aggregateId: userId,
    deduplicationKey: `approval-request:${requestId}`,
    payload: { requestId }
  })
})
```

This example belongs to Slice 2 behavior; Slice 0 implements and verifies the primitive. Keep the outbox payload free of bot tokens, raw auth data, and roster details.

**Checkpoint:** A focused database test proves that a forced error after the outbox insert rolls back both the domain write and event. A successful transaction persists both. The same deduplication key cannot create two rows.

## Step 5 — Bootstrap the first administrator and test data

Add `server/scripts/bootstrapAdmin.js` with an `npm run db:bootstrap-admin` script. It accepts one numeric Telegram user ID from a one-time environment variable and upserts exactly that ID as an approved admin. The script prints the resulting internal user ID and status, never a secret. Running it twice is idempotent. Remove the bootstrap variable from the deployed service after use.

Do not add a public bootstrap or self-promotion HTTP endpoint. The UAT admin should open a private chat with the UAT bot before notification testing; Telegram user ID and private chat ID are separate concepts and must be stored separately after a verified bot interaction.

Add `server/scripts/seedUat.js` to create representative bands and future booking weeks. For users who will operate the app, seed only known test Telegram IDs supplied by the testers. Synthetic records may be useful for allocation tests but must not be represented as real Telegram recipients. Give the script an explicit UAT-only guard and deterministic, repeatable records.

**Checkpoint:** The bootstrap script yields exactly one approved admin for the chosen Telegram ID after two runs. The seed script can run twice without duplicating bands or weeks. The admin can be found by a read-only database query; actual sign-in is a Slice 1 gate.

## Step 6 — Prepare configuration and deployment

Replace `server/.env.example` entries tied to JWT/password/email flows with placeholders for the planned runtime. Keep the file free of real values. A practical UAT set is:

```text
NODE_ENV=production
PUBLIC_APP_URL=https://uat.example.com
API_PUBLIC_URL=https://api-uat.example.com
DATABASE_URL=postgresql://...
DB_SSL=true
DB_SSL_CA_BASE64=
TELEGRAM_BOT_TOKEN=
TELEGRAM_WEBHOOK_SECRET=
TELEGRAM_OIDC_CLIENT_ID=
TELEGRAM_OIDC_CLIENT_SECRET=
TELEGRAM_OIDC_REDIRECT_URI=https://uat.example.com/api/auth/telegram/callback
SESSION_SECRET=
GOOGLE_CALENDAR_ID=
GOOGLE_SERVICE_ACCOUNT_EMAIL=
GOOGLE_PRIVATE_KEY=
OUTBOX_WORKER_ENABLED=false
UAT_BOOTSTRAP_ADMIN_TELEGRAM_ID=
```

Only `DATABASE_URL`, app origin, and applicable database TLS settings need to be present for the Slice 0 health-only server. Document which later slice first requires each other variable. Do not put `UAT_BOOTSTRAP_ADMIN_TELEGRAM_ID` in a long-lived service setting.

Configure the frontend host to proxy `/api/*` to the Express API before its SPA catch-all rewrite. Update `client/vercel.json` or the chosen equivalent and test both `/api/ready` and a deep frontend route on the public origin. The Mini App and browser should use the same public frontend origin; the webhook may use the API origin.

Use the UAT PostgreSQL connection details supplied by Neon, with TLS verification enabled. For a serverless API, set `DB_POOL_MAX=1` per function instance and use Neon's pooled endpoint. See [Neon's connection guidance](https://neon.com/docs/connect/connection-pooling).

Create a UAT bot in BotFather. Register the Main Mini App URL and the web login allowed origin/callback URL; save the bot token and OIDC credentials in the hosting secret store. Telegram documents [Main Mini App configuration](https://core.telegram.org/bots/webapps#launching-the-main-mini-app) and [login URL registration](https://core.telegram.org/bots/telegram-login). The webhook is configured in Slice 2; when enabled, use a separate webhook secret header as described in the [Bot API](https://core.telegram.org/bots/api#setwebhook).

**Checkpoint:** The public frontend loads in a browser and from the UAT bot's **Open App** button. `/api/ping` and `/api/ready` work through the frontend origin. No login is expected yet; no legacy route is publicly usable.

## Step 7 — Run the Slice 0 gate

The implementer records the evidence in `docs/UAT_OPERATIONS.md`:

1. Fresh schema installation command and schema check result.
2. API process and database readiness responses.
3. A successful admin bootstrap and idempotent rerun.
4. One transaction rollback test and one successful outbox write.
5. Public frontend and Mini App opening on a real Telegram client.
6. Confirmation that old auth and booking endpoints are unmounted.
7. The commit or deployment version and non-secret UAT URLs.

Automate the schema constraint and transaction tests; manually check the BotFather and public URL setup. Stop at this gate before implementing Slice 1. A green `/api/ping` alone is insufficient because it does not prove database readiness or route isolation.

Run those automated checks in CI against a disposable PostgreSQL instance, installing the committed baseline from scratch. CI must not require the UAT bot token or production credentials for Slice 0 checks.

## Files expected from Slice 0

| File or area | Expected change |
| --- | --- |
| `server/schema.sql` | Fresh UAT baseline schema and constraints. |
| `server/db.js` and new transaction/outbox modules | Native `pg` transaction helper and outbox writer. |
| `server/index.js` | Health-only route mounting and readiness check. |
| `server/scripts/installSchema.js`, `server/scripts/bootstrapAdmin.js`, `server/scripts/seedUat.js`, `server/scripts/checkSchema.js` | Guarded installation, repeatable setup, and verification. |
| `server/package.json`, `server/.env.example` | Setup commands and secret-free configuration placeholders. |
| `client/vercel.json` and minimal React entry screen | API proxy before SPA rewrite; clear UAT placeholder. |
| `docs/UAT_OPERATIONS.md` | Resource inventory, commands, verification evidence, and recovery notes. |

Slice 1 can begin when all Step 7 evidence exists. The first Slice 1 task is authenticating the seeded Telegram admin from both the Mini App and the website; it should not require changing the Slice 0 schema or bootstrap mechanism.
