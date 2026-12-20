# Rough UAT implementation plan

**Status:** Slices 0–6 rough UAT verified; further visual polish is optional follow-up
**Updated:** 20 December 2026
**Authority:** [Product Workflows and Architecture](PRODUCT_WORKFLOWS_AND_ARCHITECTURE.md) defines behavior. This plan defines an order of work and a testable UAT slice; it does not change the product rules.

## 1. UAT outcome

An invited group can use a separate UAT bot and website to complete these journeys against disposable UAT data:

1. A resident opens the Telegram Mini App, creates a Telegram ID based account, and waits for roster approval.
2. An admin approves one account in Telegram and another in the web app. Both decisions are visible in both places.
3. The same person signs in on the website with Telegram Login and sees the same account and bookings.
4. A band leader bids for Week 0; an admin reviews and finalizes allocation; the resulting band slots are confirmed immediately.
5. Finalization opens Week 0 individual requests and Week 1 band bidding in one operation. Before finalization, Week 0 individual requests fail on the server.
6. An approved individual requests a remaining Week 0 slot at least 72 hours ahead; an admin approves or rejects it. A second request for an occupied slot cannot also become a booking.
7. A leader releases a confirmed band slot. The slot becomes requestable again if the Week 0 window is open and the 72-hour cutoff has not passed.
8. An admin releases chosen holiday weeks; band leaders and approved individuals submit requests; an admin confirms or rejects them.
9. Confirmed bookings appear in the app and on a dedicated UAT Google Calendar; cancellation and release remove their Calendar events. Telegram notifications reflect the decisions.

The UAT should demonstrate these flows on a narrow phone screen inside Telegram and in a desktop browser. It does not require production traffic, migration of old accounts, photo uploads, or a complete redesign of every secondary admin screen.

## 2. Starting point and implementation stance

The current React and Express applications are useful starting points, but the existing database schema and route behavior do not match the accepted rules. In particular, the code still has email/password/OTP flows, email-based Telegram linking, primary/extra bookings and displacement, Friday-based individual opening, a global holiday switch, and band leader confirmation deadlines.

Use a fresh UAT database and evolve the code in vertical slices. Preserve reusable calendar UI, band management, bid scoring, and Google Calendar integration where they pass the new tests. Remove old endpoints from the served router as replacements land; do not leave legacy booking or login paths callable in UAT.

The first implementation checkpoint is a runnable, documented UAT environment with a seeded administrator. Each later checkpoint has a browser and/or bot journey that can be manually verified.

## 3. Delivery sequence

| Slice | Build | Demonstration gate |
| --- | --- | --- |
| 0. UAT foundation | Isolated bot, database, domain, configuration, schema, outbox writer, admin bootstrap, CI smoke checks. | API starts against fresh schema; seeded Telegram admin is recognized. |
| 1. Telegram identity | Mini App authentication, website OIDC login, shared server session, onboarding, route guards. | One Telegram ID opens both clients as one account; forged or stale Mini App data fails. |
| 2. User approval | Shared approval service, audit log, web queue, bot buttons and webhook. | Two accounts approved through different surfaces; non-admin callback fails. |
| 3. Normal weekly cycle | Week state, band bids, allocation suggestions and finalization, atomic handoff. | Week 0 individual requests are closed before finalization; Week 1 bids and Week 0 requests open together afterward. |
| 4. Individual requests and release | Pending request queue, admin decisions, 72-hour rule, cancellation, leader release. | Competing requests yield one confirmed booking; release makes a valid slot requestable. |
| 5. Holiday weeks | Admin selection of weeks, per-week release state, band and individual request path. | Only selected weeks accept requests; both request types need admin approval. |
| 6. Integrations and UAT pass | Calendar sync, retry handling, bot message coverage, responsive polish, scripted test journeys. | The nine journeys in section 1 pass in the deployed UAT environment. |

Slices 3–5 can share UI components and booking services, but each gate should pass before the next slice is considered complete. Add targeted automated tests with the slice that introduces each domain rule.

### Current handoff state

- Continue on branch `uat/telegram-slice-0` in `jukebox-booking-system`. Slice 5 implementation commit `31a5e19` is deployed. Check `git status` before further work.
- The deployed UAT uses one React app as both the Telegram Mini App and website, with an Express API, Neon PostgreSQL, and `@RVRCMRBookingUATBot`. Frontend: `https://rvrc-mr-booking-system-uat-frontend.vercel.app/`; API: `https://jukebox-booking-system-pq8b.vercel.app/`. The frontend proxies `/api/*` to the API. The GitHub Actions workflow `.github/workflows/slice-0.yml` installs a disposable database, runs smoke checks, and builds the client.
- Telegram Mini App and website OIDC login, roster approval by Telegram or web, and the normal band bidding/allocation cycle work in deployed UAT. The approved admin and tester have verified the same calendar from their own accounts. The UAT bot webhook and scheduled outbox dispatcher are active. Keep all tokens, database URLs, and secrets in ignored `server/.env` and hosting secrets; never copy them into docs or chat.
- Live normal Week 0 is Monday `2026-12-28` through Sunday `2027-01-03`, phase `individual_open`. Allocation run #2 created two confirmed band bookings: `UAT Admin Band` on Monday 09:00 and `UAT Test Band 2` on Monday 11:00. Monday 13:00 was unallocated. Individual request #4 was approved for Thursday `2026-12-31` 11:00 Singapore time and competing request #3 became `unavailable`; the slot has exactly one confirmed booking. Week 1 starting `2027-01-04` is in `band_bidding` with an open bidding window. Do not release or cancel those live bookings as a test. The unused `UAT Tester Band` has no bids. A finalized normal allocation gives each band at most one slot, and that slot is confirmed without leader action.
- Leaders can release their own future confirmed band slot through the shared `server/booking/service.js` transition and `client/src/WeekCalendar.jsx`. Google Calendar events are still `not_synced`; actual sync is Slice 6.
- The old booking pages under `client/src/pages/Calendar.js` and `Individual.js` are **not mounted** in the UAT app and still contain old email, primary/extra, displacement, and local storage assumptions. Reuse their visual ideas and reusable `client/src/components/Slotgrid.jsx`, `calendarstyle.js`, and `UI.jsx`, adapted to the UAT API and session. Do not revive their old booking logic. The user explicitly wants the previous booking UI incorporated during Slice 4, starting with the week calendar and slot selection; keep it usable in Telegram's narrow WebView and on desktop.

### Slice 4 implementation handoff

Eligibility update: every approved account, including admins, may request individual slots. There is no separate certification check or database field. The guarded `npm --prefix server run db:remove-certification` migration has been applied to the existing UAT database; do not reinstall the baseline.

Slice 4 closeout (19 December 2026): request submission, own requests and withdrawal, admin queue and decisions, expiry worker, individual and admin cancellation, shared leader release, Telegram request buttons and status delivery, and the responsive slot grid are deployed. Two approved accounts submitted competing requests #3 and #4 for `2026-12-31` 11:00 Singapore time. The user approved #4 on the web; read-only verification found #4 `approved`, #3 `unavailable`, and one confirmed booking. The bot callback path passed disposable PostgreSQL CI run [50499074940](https://github.com/ZYS-37/jukebox-booking-system/actions/runs/50499074940). The calendar displays pending request count and requester names, and confirmed holder names, truncating long names in the grid while preserving full names in details and accessible labels.

Slice 5 checkpoint (19 December 2026): commit `31a5e19` implements exact future holiday-week release and closure, holiday band requests, individual requests through the existing path, one shared admin queue and decision service, and the calendar/admin controls. Disposable PostgreSQL [CI run 50499748909](https://github.com/ZYS-37/jukebox-booking-system/actions/runs/50499748909) passed holiday conflict, timing, leadership, competition, release, and closure checks. Both UAT Vercel deployments report success. The guided live release test remained pending at this checkpoint.

Live holiday checkpoint (20 December 2026): the user chose the Monday `2027-01-18` week. A read-only preflight found no week record, bidding window, bids, allocation run, bookings, or active blocks for 18–24 January. The approved admin actor released that exact week; read-only verification found `mode=holiday`, `phase=holiday_released`, and release actor/time recorded. Both UAT readiness endpoints returned 200 and the release outbox event delivered. At that checkpoint, the guided individual-versus-band request and decision test was pending.

Slice 5 live gate (20 December 2026): an approved account submitted holiday band request #6 for Wednesday `2027-01-20` 13:00 Singapore time, and a different approved account submitted individual request #7 for the same slot. Both were pending, their names appeared on the shared schedule, and no booking or block occupied the slot. The user approved #6 with the Telegram admin button. Read-only verification found #6 `approved`, #7 `unavailable`, one `confirmed` band booking (#7) for the slot, a consumed Telegram approval token, delivered requester/admin notifications, and a delivered Calendar sync event with the booking marked `synced`. The schedule now shows `UAT Admin Band` as holder and no pending competitors. A separate individual request #5 for Thursday `2027-01-21` 09:00 remained pending at this checkpoint; cleanup was awaiting the requester's choice.

Cleanup closeout: the requester withdrew #5 in the app; read-only verification found `withdrawn` and a delivered Telegram status message. The user chose to keep the confirmed #6 band booking. Booking #7 remains `confirmed`.

The user visually confirmed that the `2027-01-20` 13:00 `UAT Admin Band` booking appears in both the app and Google Calendar at the correct Singapore time.

Implement the normal-week individual journey before the holiday-week controls in Slice 5. The current `server/schema.sql` already includes `booking_requests`, `bookings`, `booking_events`, `bot_action_tokens`, `outbox_events`, the one-confirmed-booking-per-slot partial unique index, and the necessary request statuses. Check the deployed schema before adding a migration; do not reinstall the baseline on Neon.

1. **Request service and routes.** Add one transactional individual-request service and authenticated routes for submission, own request list, withdrawal, admin pending queue, and admin approve/reject. Suggested API paths are `POST /api/individual-booking-requests`, `GET /api/booking-requests/mine?week=`, `POST /api/booking-requests/:id/withdraw`, `GET /api/admin/booking-requests`, and `POST /api/admin/booking-requests/:id/decision`. Use the current `sameOrigin`, `requireApproved`, and `requireAdmin` guards. Never accept a caller-supplied actor/user ID. Return clear 403/409 responses for eligibility and slot conflicts.
2. **Submission rules.** Require an approved account. Require a normal week in `individual_open` (or, once Slice 5 exists, a selected holiday week in `holiday_released`). Validate the eight two-hour slot starts, Monday-to-Sunday membership, and the Singapore slot instant. Accept requests only when slot start is at least 72 hours away and there is no confirmed booking. A pending request does not hold the slot; multiple users may request it. Avoid duplicate pending requests by the same user for the same slot. There is no primary/extra category, displacement, per-user booking cap, or immediate confirmation.
3. **Admin decision and concurrency.** Approve and reject through the same service for web and bot. Lock the request and serialize decisions on the slot; recheck week state, slot start, and confirmed occupancy inside the transaction. Approval creates one `confirmed` individual booking, links the winning request, and changes all other pending requests for that slot to `unavailable`, with audit/outbox entries committed together. The unique confirmed-slot index is the final guard. Rejection records admin and reason while leaving the slot open. The 72-hour cutoff is checked at **submission**, not at approval; an admin may decide after that cutoff but before slot start. Repeated or competing decisions must report the existing outcome without a second booking.
4. **Withdrawal, expiry, and cancellation.** The requester may withdraw only a pending request. Expire pending requests at slot start via the protected scheduled worker, in bounded batches; the UI should not present elapsed requests as actionable while waiting for that job. An individual may cancel their own confirmed future booking; mark it `late_cancelled` if fewer than 72 hours remain and `cancelled` otherwise. An admin may cancel a confirmed booking with a reason. Centralize these transitions and the existing leader release in a booking service; write `booking_events` and outbox events in the same transaction. A freed normal-week slot becomes requestable only if its week is still `individual_open` and the 72-hour submission cutoff remains. Define and guard allocation reset before exposing it, so resetting a run cannot silently erase subsequent individual decisions.
5. **Telegram and outbox.** Extend the existing worker, webhook, and opaque `bot_action_tokens` pattern for admin request buttons. The webhook must identify and reauthorize the admin from the Telegram callback sender, then call the same decision service as web. Send the requester a submitted/approved/rejected/unavailable/expired/withdrawn status as applicable, and notify relevant admins of pending requests. Bot delivery failure must not roll back the booking transaction. Preserve retry and idempotence behavior. Calendar create/delete outbox events may be recorded now; their delivery is Slice 6.
6. **React calendar and admin queue.** Turn `client/src/WeekCalendar.jsx` into a visual 7-day × 8-slot grid using the old component styling with the actual starts `07:00`–`21:00`. Show confirmed bookings, own pending requests, unavailable/closed slots, and an accessible slot selection followed by an explicit **Request slot** action. Show own request statuses and a **Withdraw** action; show **Cancel booking** on the user's confirmed individual booking and **Release slot** only on the leader's own confirmed band booking. Add an admin queue grouped by slot with competing requesters, approval/rejection actions, reasons, and refresh. Source all state from the API and current session. Keep responsive phone and desktop layouts.
7. **Verification and rollout.** Extend the disposable PostgreSQL smoke flow with approval guards, the 72-hour boundary, week phase, two pending requests on one slot, simultaneous admin decisions yielding exactly one confirmed booking, idempotent repeats, withdrawal, expiry, cancellation classification, and leader release regression. Run server tests and client build, push only the UAT branch, confirm GitHub Actions and both Vercel deployments, then perform a guided live test. Use an unallocated slot in the finalized Week 0 that is still at least 72 hours away; the 2026-12-28 Monday 13:00 example is valid only while its cutoff has not passed. Have two approved accounts request the same slot, compare the web queue and Telegram prompt, approve one via a chosen surface, and verify exactly one confirmed booking plus one `unavailable` request. Do not approve a live request or cancel a live booking without the user's review.

## 4. Slice 0: UAT foundation

### Environment and bootstrap

- Create a dedicated Telegram bot through BotFather, a separate PostgreSQL database/project, a dedicated Google Calendar, and UAT web/API domains. Keep all credentials outside Git.
- Have each UAT tester start a private chat with the UAT bot before testing notifications. Record the verified Telegram user ID and private chat ID separately; a website login alone must not be assumed to give the bot an addressable chat.
- Configure the bot's Main Mini App and web login allowed URLs for the UAT domain. Telegram's [Mini App launch and initialization guide](https://core.telegram.org/bots/webapps) and [Login/OIDC guide](https://core.telegram.org/bots/telegram-login) are the protocol references.
- Serve `/api/*` through the frontend origin or a same-site proxy so browser and Telegram WebView sessions use secure HTTP-only cookies. Verify cookie behavior on actual Telegram mobile clients before building the remaining UI.
- Seed the first administrator by their numeric Telegram user ID through a one-time, documented database bootstrap. Do not create a public self-promotion endpoint.
- Add a seed script for at least two bands, two leaders, three approved residents, and representative booking weeks. Use test Telegram accounts where bot interaction is required.
- Update `.env.example`, deployment instructions, and health checks for the new bot token, OIDC client credentials, webhook secret, session secret, database URL, worker configuration, Calendar credentials, and app origin. Remove email and password settings.

### Schema baseline

Replace the fresh-install `server/schema.sql` with tables for `users`, `sessions`, `approval_requests`, `approval_events`, `bands`, `band_members`, `bidding_windows`, `booking_weeks`, `bids`, `allocation_runs`, `allocation_results`, `booking_requests`, `bookings`, `booking_events`, `bot_action_tokens`, `outbox_events`, and settings. Add only columns required by the agreed workflows, then add later fields through reviewed migrations.

Minimum constraints:

- Unique `users.telegram_user_id`; store private chat ID separately.
- One week record per Monday with an explicit normal/holiday mode and release phase.
- One active band bid set per band and target week, with unique ranks and slots.
- One confirmed booking per date and time using a partial unique index.
- Multiple pending requests may point at the same slot; pending requests do not occupy it.
- Foreign keys and audit timestamps on decisions, releases, and outbox records.
- No email, password, OTP, primary/extra, displacement, or band confirmation deadline columns.
- Add a small shared transaction helper that writes domain changes and outbox events together. Slice 2 introduces short-lived outbox dispatch and scheduled retries for the first Telegram delivery job.

## 5. Slice 1: authentication and account onboarding

### Backend

- Implement `POST /api/auth/telegram/miniapp`: validate raw `initData` on the server using Telegram's signature algorithm and a short `auth_date` limit; identify the numeric Telegram user ID. Never authenticate from `initDataUnsafe`. See [Telegram's validation procedure](https://core.telegram.org/bots/webapps#validating-data-received-via-the-mini-app).
- Implement website login using Telegram's OIDC authorization code flow with `openid profile` scopes, state, nonce, PKCE, token signature and claim validation, and registered callback URL. Map the verified numeric Telegram `id` claim to the same user row as the Mini App's verified user ID; test that mapping with a real Telegram account. See [Telegram Login/OIDC](https://core.telegram.org/bots/telegram-login).
- Establish an opaque database-backed session in an HTTP-only, Secure cookie. Provide `/api/session`, `/api/me`, and logout. Enforce current account status and role on every protected request.
- First authentication creates an `onboarding` user. Profile submission moves the account to `pending`; no email field or email step appears.
- Replace request-body `user_id` and `admin_user_id` trust with authenticated server identity. Keep a short compatibility adapter only if required to bridge untouched routes; remove it before UAT sign-off.

### Frontend

- Add a Telegram bridge and an `AuthProvider`: Mini App startup exchanges `initData`; browser startup checks the session and offers **Log in with Telegram** when absent.
- Replace the global `window.fetch` override and `localStorage` JWT/user checks with a central API client and session-based route guards.
- Replace `Login`, `Signup`, and `ResetPassword` screens with Telegram login, onboarding, pending/rejected/suspended status, and logout screens.
- Keep one React app and make its first-run layout usable in the Telegram WebView.

## 6. Slice 2: shared admin approval

- Create one `UserApprovalService` for approve, reject, suspend, and restore. It checks the actor's current admin status, locks the request, writes the decision and audit entry once, and queues notifications in the same transaction.
- Start outbox dispatch for approval and bot-message events, with a scheduled retry trigger. Keep delivery failures retryable from this slice onward without keeping the free database compute awake through constant polling.
- Rework the web admin pending-users view to display Telegram ID, Telegram display details, and supplied roster fields. Admins compare these with their trusted roster outside the application.
- Replace the current email-message linking in `server/telebot.js` with a webhook handler. Register a `secret_token` and validate Telegram's `X-Telegram-Bot-Api-Secret-Token` header before processing updates. See [Telegram Bot API `setWebhook`](https://core.telegram.org/bots/api#setwebhook).
- Send admins a private approval message with opaque, expiring button action IDs. Resolve the actor from the callback sender's Telegram ID, authorize again, invoke the shared service, answer the callback, and edit the message with the final outcome.
- Make concurrent web/bot decisions idempotent. A second admin sees the first outcome; the applicant receives one decision notification.

## 7. Slice 3: normal weekly band cycle

- Model `booking_weeks` and `bidding_windows` explicitly. A missing bidding window is closed. An admin opens the first UAT target week; subsequent windows open through finalization.
- Retain the useful bid validation and band-type scoring from `bidRoutes.js`, but move week calculations and business rules to a `BiddingService`. All dates and cutoffs use `Asia/Singapore`.
- Extract the allocation algorithm from `adminRoutes.js` into `AllocationService`; save a run, bid snapshot, tie result/seed, suggestions, loss reasons, and override reasons. Re-running a preview must not silently change a finalized week.
- Implement one finalization transaction for target Week 0: check admin and week state, create `confirmed` band bookings, record booking events, mark Week 0 individual requests open, open Week 1 band bidding, and write outbox events. If any step fails, none of the handoff is visible. Calendar rows remain `not_synced` until the Slice 6 Calendar worker is connected.
- Remove the leader confirmation button, deadline fields, expiry scheduler, and related notification paths. Band leaders see confirmed bookings immediately and retain a release action.
- Refactor `Bidding`, `Admin`, `Leader`, and `Calendar` pages to load server week state rather than deriving permissions from the date or local storage.

## 8. Slice 4: individual requests, admin decisions, and release

- Keep the unmounted legacy `individualRoutes.js` out of the served router and add a `BookingRequestService` for the new API. An approved user may submit a pending request only for an open normal or released holiday week, an unoccupied future slot, and at least 72 hours before slot start.
- Build a simple admin queue showing competing pending requests per slot. Approve or reject from the web or Telegram buttons through the same service.
- Approval locks the slot and request, verifies that the slot has not started and is still open, creates a confirmed booking, and marks competing pending requests unavailable in one transaction. A unique confirmed-slot index is the final conflict guard. Rejection records a reason and leaves the slot open.
- Let users withdraw pending requests. Expire undecided requests at slot start. Let owners cancel confirmed individual bookings; mark cancellations within 72 hours as late.
- Put leader release, individual cancellation, admin cancellation, and allocation reset through one `BookingService` transition path. Each transition records actor/reason and emits Calendar and Telegram cleanup events. A leader release makes the slot requestable only while Week 0 is open and the individual 72-hour cutoff has not passed.
- Remove `slot_category`, primary/extra controls, displacement UI, and all client messages that imply immediate individual confirmation.

## 9. Slice 5: admin-released holiday weeks

- Replace the global `holiday_mode` setting with admin selection of exact future Monday-to-Sunday weeks. Reject weeks with active normal bidding, allocations, or bookings. Record who released or closed each week.
- Show released weeks and selectable slots in the existing calendar. No normal bidding or weekly allocation runs for a holiday week.
- Approved individuals submit pending requests at least 72 hours ahead. Band leaders submit pending requests for their active band before the slot starts. Both enter the same admin queue and require approval; neither reserves the slot while pending.
- An admin confirms the chosen request into one booking and marks competitors unavailable. A holiday band booking is confirmed by the admin, with no leader confirmation step.
- Reuse cancellation, leader release, Calendar sync, and notifications from slice 4.

## 10. Slice 6: integration and deployed UAT pass

Implementation checkpoint (19 December 2026): commit `8f04d00` deployed queued Calendar sync for confirmed bookings, cancellations, releases, and admin event blocks; deterministic event IDs protect retries. The admin integration view lists outstanding and failed outbox events with retry. The additive `db:install-slot-blocks` migration is applied to live UAT (19 tables verified). Disposable PostgreSQL [CI run 50506080581](https://github.com/ZYS-37/jukebox-booking-system/actions/runs/50506080581) passed block conflict, atomicity, visibility, request, and bid checks; [CI run 50506529870](https://github.com/ZYS-37/jukebox-booking-system/actions/runs/50506529870) passed Calendar retry tests. The user created a dedicated UAT Calendar under their Google account, shared it with the service account, and configured/redeployed the API. The protected worker delivered all four queued booking events; live database checks found four `synced` bookings and no Calendar errors. A temporary `2027-02-01` 07:00 event block was created and removed; both Calendar create and delete jobs delivered, and no active test block remains. The remaining gate is the full cross-client UAT script in section 11.

- Extend the outbox dispatcher to Calendar creation/deletion, request decisions, allocation notifications, and release events. For rough UAT, bounded retries are sufficient; show pending/failed events to admins or in an operator query.
- Update `calendarService.js` to create events only for confirmed bookings and delete them on release/cancellation. Key retries by booking ID so duplicate events are not created. Use a dedicated UAT calendar and verify event times in Singapore time.
- Refactor `notifications.js` to address Telegram private chat IDs obtained from authenticated bot interaction. Send approval, allocation, request decision, release, and reminder messages. A bot delivery failure must not reverse a booking decision.
- Remove obsolete email delivery, OTP jobs, Friday-opening reminders, leader-confirmation reminders, and the old auto-release job.
- Polish the calendar, bid selector, request status, and admin queue for narrow Telegram screens. Keep the same React routes functional on desktop.
- Run the UAT script in section 11 on the deployed domains, using actual Telegram clients and the website. Record defects and fix those affecting core journeys before inviting users.

The user visually confirmed that the `2026-12-31` 11:00 booking appears at the correct Singapore time in Google Calendar and that the temporary test block is absent.

Slice 6 transition checkpoint (20 December 2026): approved individual request #8 for holiday Tuesday `2027-01-19` 11:00 Singapore time was approved on the web. The requester saw the Calendar event and cancelled through their account. Read-only checks found booking #8 `cancelled`, `calendar_sync_status=deleted`, no confirmed occupancy, and delivered cancellation and Calendar outbox events. Holiday band request #9 for Tuesday `2027-01-19` 13:00 was approved on the web, then released through the band leader's **Release slot** action after Calendar creation. Booking #9 is `released`, Calendar sync is `deleted`, the slot is free, and the release Telegram event delivered. The retained Wednesday `2027-01-20` 13:00 band booking remains `confirmed` and `synced`. Disposable PostgreSQL [CI run 50572402701](https://github.com/ZYS-37/jukebox-booking-system/actions/runs/50572402701) passed a failed-outbox/admin-retry check without changing confirmed bookings. The UI now shows the final booking state in request history, distinguishes band from individual requests in the admin queue, and hints at horizontal calendar scrolling on narrow screens.

The user visually confirmed both temporary 19 January Calendar events are gone and the retained 20 January band event remains. A read-only live audit found no pending, processing, failed, or dead outbox events; five confirmed bookings synced; one cancelled and one released booking both deleted from Calendar; and no active slot blocks. At this checkpoint, the remaining Slice 6 check was visual usability of the latest calendar and admin queue build in Telegram's narrow WebView and on desktop.

Slice 6 sign-off (20 December 2026): commit `75e6977` added frozen date and time panes to the scrollable calendar after the user identified them as important on a narrow screen. A phone-width rendered preview showed dates visible while scrolling vertically and times visible while scrolling horizontally. The deployed frontend served the new CSS, [CI run 50573521312](https://github.com/ZYS-37/jukebox-booking-system/actions/runs/50573521312) passed, and the user refreshed the Telegram Mini App and found the result acceptable. A final read-only audit again found no outstanding outbox events, five confirmed/synced bookings, one cancelled/deleted booking, one released/deleted booking, and no active blocks. API and frontend readiness both returned 200. The served-code search found no reachable obsolete email/OTP, primary/extra, displacement, global holiday switch, or leader-confirmation flow. Further calendar styling may be refined later; it is not a rough UAT blocker.

## 11. UAT script and pass criteria

Use distinct Telegram identities for one admin, one leader, two approved residents, and one unapproved resident. Use a future Week 0 with slots more than 72 hours away so timing cases can be tested. Capture the API response, database state, UI state, bot message, and Calendar state for each decision.

| Case | Expected result |
| --- | --- |
| Mini App then web login for the same Telegram user | One account ID and one set of bookings. |
| Tampered or expired Mini App data | No session or account access. |
| Pending resident attempts an individual request | API denies it. |
| Admin approves accounts through Telegram and web | Both paths update the same state and audit log; duplicate decision is harmless. |
| Week 0 individual request before finalization | API denies it even if the client is bypassed. |
| Band submits three ranked bids; admin finalizes Week 0 | Confirmed band slots exist; Week 0 requests and Week 1 bids open together. |
| Two individuals request one remaining slot | Both may be pending; approving one confirms exactly one booking and resolves the other as unavailable. |
| Individual request at 71 hours 59 minutes | API denies it in normal and holiday weeks. |
| Leader releases a confirmed band slot | Calendar event is removed and the slot can receive eligible requests while still in time. |
| Admin releases selected holiday weeks | Only those weeks accept requests; both band and individual approvals create confirmed bookings. |
| User cancels a confirmed booking | Slot frees, late status is recorded when applicable, and Calendar event is removed. |
| Telegram or Calendar is temporarily unavailable | Domain decision persists and outbox retry completes later without duplicate booking/event. |

Automate the server-side boundary and concurrency cases. Run the full cross-client journeys manually in UAT. Sign-off requires no unexplained data mismatch among booking state, calendar, and Telegram messages for the scripted journeys, plus a documented way for the operator to retry integration failures.

## 12. Code map and cleanup checklist

| Current area | UAT change |
| --- | --- |
| `server/schema.sql`, `server/db.js` | Fresh schema and transactional repository functions; retain PostgreSQL pool. |
| `server/routes/authRoutes.js`, `server/middleware/auth.js`, `server/mailer.js` | Telegram Mini App/OIDC, server sessions and role policies; remove email/password/OTP routes and mailer. |
| `server/telebot.js`, `server/notifications.js`, `server/index.js` | Verified webhook, admin callbacks, ID-based notifications, and bot initialization. |
| `server/routes/bidRoutes.js`, `server/routes/adminRoutes.js` | Week state, allocation service, atomic finalization, approval queues, holiday release. |
| New booking request routes/service, `server/bidding/bookingRelease.js` | Pending requests, admin decisions, shared booking transitions, cancellation and leader release; keep legacy individual and band routes unmounted. |
| `server/schedule.js`, `server/calendarService.js` | Request expiry, reminder and outbox worker, idempotent Calendar operations; remove band confirmation expiry. |
| `client/src/App.js`, `client/src/index.js`, `client/src/pages/*` | Shared session and Telegram bridge, onboarding/status pages, request states, responsive calendar/admin views. |
| `client/vercel.json`, `.env.example`, deployment guide | Same-origin API proxy, Telegram/OIDC callback and webhook setup, UAT environment instructions. |

Before UAT sign-off, search the served code and schema for reachable email/OTP/password login, primary/extra, displacement, global holiday mode, and leader-confirmation behavior. Remove or disable every such path. The old README is historical; the source-of-truth document governs behavior.

## 13. Delivery artifacts

The UAT implementation should leave the repository with:

- A fresh-install schema and repeatable seed/bootstrap procedure.
- Environment examples and a UAT deployment runbook without secrets.
- Automated tests for authentication, approval, week handoff, allocation, request approval, 72-hour cutoff, and release.
- A short manual UAT checklist with test identities and expected outcomes.
- An operator procedure for viewing/retrying failed outbox work and revoking sessions.
- Updated source-of-truth documentation whenever an accepted workflow changes during UAT.
