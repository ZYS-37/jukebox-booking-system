# Rough UAT implementation plan

**Status:** Implementation plan
**Updated:** 18 December 2026
**Authority:** [Product Workflows and Architecture](PRODUCT_WORKFLOWS_AND_ARCHITECTURE.md) defines behavior. This plan defines an order of work and a testable UAT slice; it does not change the product rules.

## 1. UAT outcome

An invited group can use a separate UAT bot and website to complete these journeys against disposable UAT data:

1. A resident opens the Telegram Mini App, creates a Telegram ID based account, and waits for roster approval.
2. An admin approves one account in Telegram and another in the web app. Both decisions are visible in both places.
3. The same person signs in on the website with Telegram Login and sees the same account and bookings.
4. A band leader bids for Week 0; an admin reviews and finalizes allocation; the resulting band slots are confirmed immediately.
5. Finalization opens Week 0 individual requests and Week 1 band bidding in one operation. Before finalization, Week 0 individual requests fail on the server.
6. A certified individual requests a remaining Week 0 slot at least 72 hours ahead; an admin approves or rejects it. A second request for an occupied slot cannot also become a booking.
7. A leader releases a confirmed band slot. The slot becomes requestable again if the Week 0 window is open and the 72-hour cutoff has not passed.
8. An admin releases chosen holiday weeks; band leaders and certified individuals submit requests; an admin confirms or rejects them.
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

## 4. Slice 0: UAT foundation

### Environment and bootstrap

- Create a dedicated Telegram bot through BotFather, a separate PostgreSQL database/project, a dedicated Google Calendar, and UAT web/API domains. Keep all credentials outside Git.
- Have each UAT tester start a private chat with the UAT bot before testing notifications. Record the verified Telegram user ID and private chat ID separately; a website login alone must not be assumed to give the bot an addressable chat.
- Configure the bot's Main Mini App and web login allowed URLs for the UAT domain. Telegram's [Mini App launch and initialization guide](https://core.telegram.org/bots/webapps) and [Login/OIDC guide](https://core.telegram.org/bots/telegram-login) are the protocol references.
- Serve `/api/*` through the frontend origin or a same-site proxy so browser and Telegram WebView sessions use secure HTTP-only cookies. Verify cookie behavior on actual Telegram mobile clients before building the remaining UI.
- Seed the first administrator by their numeric Telegram user ID through a one-time, documented database bootstrap. Do not create a public self-promotion endpoint.
- Add a seed script for at least two bands, two leaders, two certified residents, one non-certified resident, and representative booking weeks. Use test Telegram accounts where bot interaction is required.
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

- Create one `UserApprovalService` for approve, approve-and-certify, reject, suspend, and restore. It checks the actor's current admin status, locks the request, writes the decision and audit entry once, and queues notifications in the same transaction.
- Start outbox dispatch for approval and bot-message events, with a scheduled retry trigger. Keep delivery failures retryable from this slice onward without keeping the free database compute awake through constant polling.
- Rework the web admin pending-users view to display Telegram ID, Telegram display details, supplied roster fields, and certification choice. Admins compare these with their trusted roster outside the application.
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

- Replace `individualRoutes.js` primary/extra direct booking and displacement paths with a `BookingRequestService`. A certified, approved user may submit a pending request only for an open normal or released holiday week, an unoccupied future slot, and at least 72 hours before slot start.
- Build a simple admin queue showing competing pending requests per slot. Approve or reject from the web or Telegram buttons through the same service.
- Approval locks the slot and request, verifies that the slot has not started and is still open, creates a confirmed booking, and marks competing pending requests unavailable in one transaction. A unique confirmed-slot index is the final conflict guard. Rejection records a reason and leaves the slot open.
- Let users withdraw pending requests. Expire undecided requests at slot start. Let owners cancel confirmed individual bookings; mark cancellations within 72 hours as late.
- Put leader release, individual cancellation, admin cancellation, and allocation reset through one `BookingService` transition path. Each transition records actor/reason and emits Calendar and Telegram cleanup events. A leader release makes the slot requestable only while Week 0 is open and the individual 72-hour cutoff has not passed.
- Remove `slot_category`, primary/extra controls, displacement UI, and all client messages that imply immediate individual confirmation.

## 9. Slice 5: admin-released holiday weeks

- Replace the global `holiday_mode` setting with admin selection of exact future Monday-to-Sunday weeks. Reject weeks with active normal bidding, allocations, or bookings. Record who released or closed each week.
- Show released weeks and selectable slots in the existing calendar. No normal bidding or weekly allocation runs for a holiday week.
- Certified individuals submit pending requests at least 72 hours ahead. Band leaders submit pending requests for their active band before the slot starts. Both enter the same admin queue and require approval; neither reserves the slot while pending.
- An admin confirms the chosen request into one booking and marks competitors unavailable. A holiday band booking is confirmed by the admin, with no leader confirmation step.
- Reuse cancellation, leader release, Calendar sync, and notifications from slice 4.

## 10. Slice 6: integration and deployed UAT pass

- Extend the outbox dispatcher to Calendar creation/deletion, request decisions, allocation notifications, and release events. For rough UAT, bounded retries are sufficient; show pending/failed events to admins or in an operator query.
- Update `calendarService.js` to create events only for confirmed bookings and delete them on release/cancellation. Key retries by booking ID so duplicate events are not created. Use a dedicated UAT calendar and verify event times in Singapore time.
- Refactor `notifications.js` to address Telegram private chat IDs obtained from authenticated bot interaction. Send approval, allocation, request decision, release, and reminder messages. A bot delivery failure must not reverse a booking decision.
- Remove obsolete email delivery, OTP jobs, Friday-opening reminders, leader-confirmation reminders, and the old auto-release job.
- Polish the calendar, bid selector, request status, and admin queue for narrow Telegram screens. Keep the same React routes functional on desktop.
- Run the UAT script in section 11 on the deployed domains, using actual Telegram clients and the website. Record defects and fix those affecting core journeys before inviting users.

## 11. UAT script and pass criteria

Use distinct Telegram identities for one admin, one leader, two certified residents, and one unapproved/non-certified resident. Use a future Week 0 with slots more than 72 hours away so timing cases can be tested. Capture the API response, database state, UI state, bot message, and Calendar state for each decision.

| Case | Expected result |
| --- | --- |
| Mini App then web login for the same Telegram user | One account ID and one set of bookings. |
| Tampered or expired Mini App data | No session or account access. |
| Pending or non-certified resident attempts an individual request | API denies it. |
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
| `server/routes/individualRoutes.js`, `server/routes/bandRoutes.js` | Pending requests, admin decisions, cancellation and leader release; remove displacement and leader confirmation. |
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
