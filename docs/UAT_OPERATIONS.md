# UAT operations

**Status:** Slices 0–6 rough UAT verified on 20 December 2026. Browser OIDC, Telegram Mini App, booking decisions, Calendar sync and deletion, and the admin recovery path were exercised; the final data audit found no unexplained integration mismatch.

## Resource inventory

| Resource | Value | Status |
| --- | --- | --- |
| Frontend URL | `https://rvrc-mr-booking-system-uat-frontend.vercel.app` | HTTP 200; API rewrite and deep link passed |
| API URL | `https://jukebox-booking-system-pq8b.vercel.app` | `/api/ping` and `/api/ready` passed |
| Telegram UAT bot username | `@RVRCMRBookingUATBot` | Created; token stored only in ignored local env |
| First UAT admin Telegram ID | `355977029` | Approved and private chat verified |
| Main Mini App URL | Same as frontend URL | Set in BotFather; launch confirmed by the first admin |
| Telegram Login trusted origin and redirect URI | UAT frontend origin and `/api/auth/telegram/callback` | Configured in BotFather OIDC settings; browser login passed |
| PostgreSQL project | Neon `neondb`; direct endpoint configured locally | Schema v1 ready |
| Google Calendar | New isolated UAT calendar | Pending for Slice 6 |

Store credentials in each provider's secret store or a local ignored `.env` file. Never record them here. The UAT bot must not point to a production API or database.

## Local setup after a UAT database exists

1. Create a separate Neon Free project named `jukebox-uat`. Leave Neon Realtime disabled; booking conflicts are enforced by PostgreSQL constraints and application transactions. In Neon **Connect**, turn connection pooling off and copy the **direct** connection URL for installation. Put it in the ignored `server/.env` as `DATABASE_URL`; this local file already has `APP_ENV=uat` and TLS verification enabled. Use `sslmode=verify-full` in the URL. Keep the URL and password out of this document and chat. [Neon's connection guide](https://neon.com/docs/connect/connection-pooling) recommends direct connections for schema installation; [node-postgres documents SSL URL behavior](https://node-postgres.com/features/ssl).
2. Install `server/schema.sql` once into the **empty UAT database** from the repository root:

   ```powershell
   npm --prefix server run db:install-schema
   ```

   The installer requires `APP_ENV=uat` and `DATABASE_URL`, refuses a nonempty schema, and runs the baseline in one database transaction. It reads `server/.env` automatically. A provider's SQL editor can also run the exact same committed file, but use only one installation method.
3. Run the schema check:

   ```powershell
   npm --prefix server run db:check-schema
   npm --prefix server run db:verify-constraints
   npm --prefix server run db:verify-outbox
   ```

4. Once the UAT bot and testers exist, add six distinct numeric Telegram IDs and a future Monday to `server/.env` using the variable names in `server/.env.example`. Then run the bootstrap and seed scripts:

   ```powershell
   npm --prefix server run db:bootstrap-admin
   npm --prefix server run db:seed-uat
   ```

   To identify the first admin without using a third-party ID bot, put the UAT token in ignored `server/.env` as `TELEGRAM_BOT_TOKEN`, send `/start` to the bot from the intended admin account, and run `npm --prefix server run bot:inspect-uat`. Match the returned username to that account before setting `UAT_BOOTSTRAP_ADMIN_TELEGRAM_ID` and `UAT_BOOTSTRAP_ADMIN_PRIVATE_CHAT_ID` from the returned values. The script reads recent private `/start` updates and never prints the bot token.

5. Remove `UAT_BOOTSTRAP_ADMIN_TELEGRAM_ID` and the other one-time seed IDs from the long-running service configuration. Keep `APP_ENV=uat` for later UAT-only maintenance scripts. When deploying the API, use Neon's **pooled** connection URL in the hosting secret store.

The bootstrap is idempotent and only operates when `APP_ENV=uat` and `DATABASE_URL` are set. The seed script requires five distinct test Telegram IDs plus the admin ID, and a valid future Monday in `UAT_TARGET_WEEK_MONDAY`.

The `.github/workflows/slice-0.yml` check installs the schema into a disposable PostgreSQL service, reruns bootstrap and seed using synthetic IDs, checks the seeded row counts, runs the server tests, and builds React. These synthetic IDs exist only inside CI; use real tester IDs for interactive UAT.

## Health and route checks

- `GET /api/ping` verifies the process.
- `GET /api/ready` verifies database access and schema version 1.
- Legacy `/api/auth/login`, `/api/individual/book`, and `/api/band/confirm-booking` must return 404 in Slice 0.
- The frontend placeholder should load in the browser and through the bot's **Open App** button. Login is not implemented until Slice 1.

For local development, the React dev server proxies `/api/*` to `http://localhost:3001`. Before public deployment, set the Vercel `/api/*` rewrite destination to the real UAT API hostname and keep it ahead of the SPA catch-all. Verify both an API path and a deep frontend path after deployment.

## Public UAT deployment

Keep the live Vercel project on `main`. Publish only the isolated `uat/telegram-slice-0` branch; Vercel treats other branches as Preview on the live project. Create separate UAT projects for the `server` and `client` directories. [Vercel monorepos](https://vercel.com/docs/monorepos), [Git branch tracking](https://vercel.com/docs/git#production-branch).

1. Create the **API** Vercel project from this repository with Root Directory `server`. If Vercel requires an initial deployment from `main`, leave UAT secrets unset for that initial deployment. Immediately open **Settings → Environments → Production → Branch Tracking**, change it to `uat/telegram-slice-0`, and save. In **Settings → Functions → Function Regions**, choose Singapore (`sin1`) so the API runs near the Neon database in Singapore. Set these Production environment variables: `APP_ENV=uat`, `DATABASE_URL` (Neon's **pooled** URL with `sslmode=verify-full`), `DB_SSL=true`, `DB_SSL_REJECT_UNAUTHORIZED=true`, and `DB_POOL_MAX=1`. Keep values out of Git. The bot token is not needed by the health-only Slice 0 API. Create a deployment from Git reference `uat/telegram-slice-0` after the settings are saved. [Express on Vercel](https://vercel.com/docs/frameworks/backend/express), [Vercel function regions](https://vercel.com/docs/functions/configuring-functions/region), [deploy from Git reference](https://vercel.com/docs/git#creating-a-deployment-from-a-git-reference).
2. Record the API's assigned `https://...vercel.app` URL. Verify `/api/ping` and `/api/ready` there; readiness must report schema version 1.
3. Add an `/api/:path*` rewrite in `client/vercel.json` to `https://<UAT-API-HOST>/api/:path*`, before the existing SPA catch-all. Commit and push that change on the same UAT branch. [Vercel external rewrites](https://vercel.com/docs/routing/rewrites).
4. Create the **frontend** Vercel project from the same repository with Root Directory `client`. Set Production Branch Tracking to `uat/telegram-slice-0` after its initial import, then deploy that Git reference. Build with `npm run build`, output directory `build`. Record its assigned public URL and verify its page reports **API and database ready**, including when opened at a deep path.
5. In `@BotFather`, select `@RVRCMRBookingUATBot` and configure its Main Mini App URL to the frontend URL. Open the bot profile in Telegram and use **Launch app** to verify the placeholder loads. The bot webhook and account login belong to later slices. [Telegram Mini App setup](https://core.telegram.org/bots/webapps#launching-the-main-mini-app).

## Evidence record

Fill this in after external UAT resources are available:

| Gate | Result / evidence |
| --- | --- |
| Schema installed and checked | Passed on Neon: version 1, 18 tables |
| Duplicate Telegram ID rejected | Passed on Neon in rollback-only check |
| Second confirmed booking for one slot rejected | Passed on Neon in rollback-only check |
| Admin bootstrap rerun idempotent | Passed on Neon; first admin remains approved |
| Seed rerun idempotent | Synthetic seed passed in disposable CI database; real tester seed pending on Neon |
| Transaction and outbox rollback test | Passed on Neon; verification rows removed |
| Local `/api/ping` and `/api/ready` | 200; readiness reported schema version 1 |
| Public `/api/ping` and `/api/ready` | HTTP 200; `{"ok":true}` and `{"ready":true,"schema_version":1}` |
| Legacy routes unavailable | Local API and public `/api/auth/login` returned 404 |
| React production build | Passed locally |
| Server automated tests | 8 passed locally |
| CI fresh install and repeatable synthetic seed | GitHub Actions run passed after lockfile fix; reported by project owner |
| Frontend opens in browser and Telegram | Public page and deep link returned HTTP 200; first admin confirmed Telegram launch |
| Git revision and deployment ID | Slice 0 CI fix at `bdb6213`; deployment IDs not recorded |

## Slice 1 authentication rollout

Slice 1 keeps Mini App and browser sessions on the same frontend origin. The browser callback URL registered in BotFather is `https://rvrc-mr-booking-system-uat-frontend.vercel.app/api/auth/telegram/callback`; Vercel forwards `/api/*` to the UAT API. Keep BotFather's OIDC signing algorithm at its default `RS256`.

Before deploying Slice 1, set these **Production** variables on the **API** Vercel project: `TELEGRAM_BOT_TOKEN`, `TELEGRAM_OIDC_CLIENT_ID`, `TELEGRAM_OIDC_CLIENT_SECRET`, `TELEGRAM_OIDC_REDIRECT_URI`, `SESSION_SECRET`, and `PUBLIC_APP_URL`. The two URL values must match the callback and frontend origin above exactly. Copy credentials from the ignored `server/.env`, never from this document. A new Vercel deployment is required after changing environment variables.

The local `auth:smoke-uat` command verified the approved admin's Mini App signature exchange, database session, logout, and OIDC start redirect against Neon. It removes the test session. Automated tests cover tampered and expired Mini App data, invalid OIDC claims and signatures, and tampered flow cookies. The updated GitHub Actions workflow passed for commit `dad8522`, including new-user onboarding and one pending approval request in a disposable database. The first admin confirmed successful browser OIDC and Telegram Mini App sign-ins on the public UAT frontend; a read-only Neon check found two active sessions on that seeded admin account. A separate real tester confirmed the pending roster-check screen after onboarding; read-only Neon counts found one pending account, one pending approval request, and one queued approval event. Delivery and admin decisions begin in Slice 2.

## Slice 2 approval rollout

The trusted roster lookup uses the applicant's last-seen Telegram `@username`. The numeric Telegram ID remains the account key after approval. A later username change does not revoke the account. Applicants without a username must set one in Telegram and reopen the app before submitting for approval. The admin queue shows the handle and numeric ID; approving requires the admin to confirm the roster match. Rejecting does not require a match.

1. In the **API** Vercel project's Production environment, set `TELEGRAM_WEBHOOK_SECRET` and `CRON_SECRET` to the random values in the ignored local `server/.env`. Set `OUTBOX_WORKER_ENABLED=false` until the webhook and deployment checks pass. Redeploy after changing variables. The frontend project does not need these values.
2. Deploy the UAT branch. Check `/api/ping`, `/api/ready`, and that a request to `/api/telegram/webhook` without the secret header returns 403. Sign in as the approved admin to check the pending account queue. Do not approve an applicant until the trusted roster has been checked.
3. Register `https://jukebox-booking-system-pq8b.vercel.app/api/telegram/webhook` with BotFather's UAT bot using Telegram `setWebhook`, passing the `secret_token` from `TELEGRAM_WEBHOOK_SECRET`. Verify `getWebhookInfo` reports this URL and no error. The webhook accepts private `/start` messages to save a notification chat ID; users should send `/start` to the bot if they want status messages. Once registered, `getUpdates` and `bot:inspect-uat` cannot read updates until the webhook is removed.
4. Set `OUTBOX_WORKER_ENABLED=true` in the API Production environment and redeploy. An onboarding request immediately dispatches its approval message; the Vercel Schedule in `server/vercel.json` retries due failures every 15 minutes. `CRON_SECRET` protects the internal retry route. The worker limits each run and stops retrying an event after eight failed attempts. Review `outbox_events` for `failed` or `dead` rows if a message is missing.
5. Check one account through the web admin queue and another through the Telegram buttons. The pending request must be decided once, with an audit event identifying the actor and source. For an account without a private chat, the web status still updates; a direct bot message requires `/start`.

No bot token, database URL, webhook secret, or scheduler secret belongs in this document or chat. [Telegram webhook setup](https://core.telegram.org/bots/api#setwebhook), [Vercel Schedules](https://vercel.com/docs/schedules).

Slice 2 deployment evidence: commit `7e3e666` passed the disposable PostgreSQL GitHub Actions run, including web and Telegram approval decisions, audit records, and non-admin callback rejection. The public API returned 403 for an unsigned webhook request and for the internal outbox route without its bearer secret. Telegram accepted the webhook URL and reported no delivery error after processing queued updates. A protected outbox run delivered the approval request and admin prompt. The first admin checked the applicant's handle against the trusted roster and approved with MR certification through Telegram. A read-only Neon check found one `approved` request, an `approved` and certified account, two audit entries with `telegram` as source and the deciding admin as actor, and all five related outbox events marked `delivered`.

The tester reopened the Mini App and confirmed the approved account screen. The web admin view also includes account suspension and restoration controls; suspension ends existing sessions, restoration requires a fresh Telegram login, and both changes create audit and notification events. The CI approval smoke checks these transitions against disposable PostgreSQL. Do not suspend the only active admin; the API blocks that action.

## Slice 3 band cycle rollout

The current UAT database initially has no bands or booking weeks. An approved admin creates bands in the web app, assigning each to an approved Telegram account. A leader can then submit three distinct ranked slots for an explicitly opened future Monday-to-Sunday week. Bidding closes at Thursday 12:00 Singapore time before the target Monday; an absent window or a past cutoff is closed. The server derives points from rank and band type, ignoring any client point value.

The admin closes bidding, saves an allocation preview, reviews its seeded tie draw and loss reasons, and may override a slot to another bidding band with a written reason. Finalization is a single database transaction: it confirms band bookings, records booking events, marks Week 0 individual requests open, opens Week 1 band bidding, and writes notification outbox events. Once a band wins a normal-week slot, it is excluded from later slot decisions for that week. Each band receives at most one confirmed allocation slot. Leaders do not confirm allocations again. Calendar synchronization remains `not_synced` until Slice 6; Slice 4 will add the individual request path for the open Week 0 phase.

The disposable PostgreSQL CI smoke exercises both leaders' bids, rejection of a nonleader bid, bid cutoff after closure, preview, override, finalization, one-slot band cap, and the next-week handoff. For the live test, choose a Monday whose preceding Thursday noon has not passed. Use approved test accounts as leaders and avoid finalizing a real room schedule without checking the preview.

The live UAT cycle for Monday 2026-12-28 used `UAT Admin Band` and `UAT Test Band 2`. Both submitted three identical ranked slots. The first preview was superseded after the one-slot rule correction. Run #2 was finalized: `UAT Admin Band` received Monday 09:00, `UAT Test Band 2` received Monday 11:00, and Monday 13:00 remained unallocated. Read-only Neon checks confirmed two `confirmed` bookings, Week 0 in `individual_open`, Week 1 (2027-01-04) in `band_bidding` with an open window, and delivered booking and week-handoff Telegram events. The bookings remain `not_synced` with Google Calendar pending Slice 6.

## Approval-only individual eligibility

Approved accounts, including admins, may request individual slots. The separate certification field and approval choice have been removed. For an existing UAT database, deploy the updated API first, then run `npm --prefix server run db:remove-certification` with the UAT environment configured in the ignored `server/.env`. This idempotent migration checks schema version 1 and drops only `users.is_mr_certified`. Do not reinstall `server/schema.sql` on Neon. Verify `/api/ready` and the calendar after the migration.

The column removal was applied to UAT after commit `1ae9261` passed disposable PostgreSQL CI and Vercel reported successful API and frontend deployments. `db:check-schema` verified all 18 tables and absence of the old column; the API and frontend proxy `/api/ready` endpoints both returned HTTP 200.

A leader can release their own future confirmed band slot from the calendar. The API locks the booking, records the actor and reason, frees the slot, and queues Telegram confirmation plus a slot-availability event. Slot availability notifications and individual request controls are added in Slice 4. Do not release either live UAT booking merely to test the button; CI verifies the release and idempotency paths against disposable PostgreSQL.

Slice 3 closeout: commit `dd34c3f` passed the disposable PostgreSQL CI flow, including nonleader release rejection, leader release, and repeat-release idempotency. Both UAT Vercel projects deployed successfully. The two leaders refreshed the calendar and confirmed that the 09:00 and 11:00 bookings are visible and that each account sees **Release slot** only on its own band booking. Both live bookings remain `confirmed`. The earlier `UAT Tester Band` has no bids; `UAT Test Band 2` was the second band used in this cycle.

## Slice 4 and 5 booking requests

The live Slice 4 check used two approved accounts requesting the same unallocated Thursday `2026-12-31` 11:00 Singapore time slot. The user approved request #4 on the web. Read-only database checks found request #4 `approved`, request #3 `unavailable`, and one confirmed booking for that slot. The separate disposable PostgreSQL smoke exercised the Telegram admin decision callback. The shared schedule shows pending requester names and count, as well as confirmed booking holder names; long names truncate in the grid and remain visible in slot details.

For Slice 5, an admin chooses one to twelve exact future Monday dates in **Holiday booking weeks** and releases them. The API rejects any selected week with normal bidding, allocation, or booking activity. A released holiday week accepts approved individual requests at least 72 hours before the slot and active band leader requests before slot start. Both are pending until an admin approves one in the shared queue or Telegram; approval makes competitors unavailable. Closing the week stops new requests and preserves confirmed bookings and pending admin decisions. The admin can reopen a closed holiday week by releasing it again. Review the exact live week dates before release because this changes the booking mode for those weeks. At this checkpoint, no live holiday week had been released. Disposable PostgreSQL CI run [50499748909](https://github.com/ZYS-37/jukebox-booking-system/actions/runs/50499748909) passed.

Live holiday release (20 December 2026): the user selected `2027-01-18` through `2027-01-24`. Preflight found no normal-week activity or active blocks; the week is now `holiday_released`, with release actor/time recorded. The release outbox event delivered. At that checkpoint, the live request/decision gate was awaiting two real-client submissions.

Slice 5 live gate: holiday band request #6 and individual request #7 were submitted by different approved accounts for Wednesday `2027-01-20` 13:00 Singapore time. The user approved #6 via Telegram. Request #7 became `unavailable`, exactly one band booking (#7) was confirmed, the Telegram decision token was consumed, the related notification outbox events delivered, and the booking synced to Google Calendar. The shared schedule shows `UAT Admin Band` as holder with no pending competitor. Separate individual request #5 for Thursday `2027-01-21` 09:00 was pending at this checkpoint.

Cleanup closeout: the requester withdrew #5 through the app and its status notification delivered. The user chose to keep the confirmed holiday band booking #7.

The user visually confirmed the `2027-01-20` 13:00 `UAT Admin Band` booking in both the app and Google Calendar at the correct Singapore time.

## Slice 6 Calendar and event blocks

Before deploying the Slice 6 API, run the additive `npm --prefix server run db:install-slot-blocks` script against the guarded UAT environment, then `db:check-schema`. Do not rerun the baseline schema. The admin can block one or more future two-hour slots on one date with an event label. The API rejects a block if any selected slot has a confirmed booking; the operation is atomic. Active blocks prevent requests and bids, appear on the shared schedule, and can be removed by an admin. Pending requests for newly blocked slots become unavailable.

For Google Calendar, use a dedicated UAT calendar. Share it with the service account email using **Make changes to events** access. Configure `ENABLE_GOOGLE_CALENDAR=true`, `GOOGLE_CALENDAR_ID`, `GOOGLE_SERVICE_ACCOUNT_EMAIL`, and `GOOGLE_PRIVATE_KEY` only in the API hosting secrets. The worker leaves `calendar.*` outbox events pending while these values are absent. After connecting the calendar, run `npm --prefix server run calendar:queue-backfill` against UAT and trigger the protected outbox worker. Confirm that booking events have correct Singapore times, released/cancelled bookings have no event, and admin event blocks appear with their labels. The admin **Integration delivery** view shows outstanding work and can retry failed/dead events without changing booking decisions. Never paste the private key into chat or documentation.

Slice 6 deployment checkpoint: commit `8f04d00` passed disposable PostgreSQL [CI run 50506080581](https://github.com/ZYS-37/jukebox-booking-system/actions/runs/50506080581). The additive slot-block migration completed on live UAT and `db:check-schema` found 19 tables. The API and frontend readiness endpoints returned 200, and the frontend served the new build. Reconciliation queued four existing bookings; a read-only UAT query found four `calendar.*` events pending because the Calendar credentials are not configured yet. The user chose their Google account to own the dedicated UAT Calendar.

Calendar connection closeout: the user created and shared the dedicated UAT Calendar and redeployed the API with its service account settings. A protected worker run delivered the four queued booking sync jobs. Read-only UAT checks found four bookings `synced` and no failed Calendar events. A reversible live test used `2027-02-01` 07:00, which had no booking, pending request, or block: `calendar:smoke-live-block` created an event block, observed successful Calendar creation, removed the block, and observed successful Calendar deletion. No active test block remains; six Calendar jobs are delivered. Use the script only with explicit `UAT_CALENDAR_TEST_DATE` and `UAT_CALENDAR_TEST_TIME` values for an unused slot at least 72 hours ahead. The full cross-client UAT script remains open.

The user visually confirmed that the `2026-12-31` 11:00 booking appears at the correct Singapore time in Google Calendar and that the temporary test block is absent.

Slice 6 live transition checkpoint: individual request #8 for Tuesday `2027-01-19` 11:00 Singapore time was approved on the web, then cancelled by the owner after they saw the Calendar event. Booking #8 is `cancelled`, its Calendar sync is `deleted`, and the slot is free. Band request #9 for Tuesday `2027-01-19` 13:00 was approved on the web, then released by the leader after Calendar creation. Booking #9 is `released`, its Calendar sync is `deleted`, the slot is free, and the Telegram release message delivered. The user's retained Wednesday `2027-01-20` 13:00 band booking remains `confirmed` and `synced`. Disposable PostgreSQL [CI run 50572402701](https://github.com/ZYS-37/jukebox-booking-system/actions/runs/50572402701) passed a failed-outbox/admin-retry check.

The user visually confirmed both temporary 19 January Calendar events are absent and the retained 20 January event remains. Final read-only UAT audit: no pending, processing, failed, or dead outbox events; five confirmed bookings synced; one cancelled and one released booking both deleted from Calendar; no active slot blocks. At this checkpoint, the final sign-off check was usability of the latest calendar and admin queue build in Telegram's narrow WebView and on desktop.

Rough UAT sign-off (20 December 2026): the calendar dates and time labels were made sticky within the two-direction scroll pane in commit `75e6977`. A phone-width rendered preview and [CI run 50573521312](https://github.com/ZYS-37/jukebox-booking-system/actions/runs/50573521312) passed; the user refreshed the Telegram Mini App and found the layout acceptable. The final API and frontend proxy readiness checks returned 200. The final data audit had no outstanding outbox events or active blocks, and booking/Calendar states matched. Further visual styling can be improved without blocking rough UAT.

## Recovery notes

- A failed schema installation should be investigated against the **new UAT database**. Do not run the baseline against an existing production database.
- If readiness fails, check database connectivity, TLS configuration, and the `schema_migrations` row. Do not expose connection strings in API responses or logs.
- If bootstrap is pointed at the wrong environment, stop before retrying. The setup scripts require `APP_ENV=uat`; verify the actual database project separately.
- Rotating a bot token, OIDC secret, or database credential requires updating the hosting secret store and redeploying the affected service. Do not place replacement values in this document.
