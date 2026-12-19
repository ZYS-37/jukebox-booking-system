# Jukebox Booking System: Product Workflows and Architecture

**Status:** Source of truth  
**Version:** 1.1  
**Last updated:** 18 December 2026  
**Scope:** Clean deployment of the Telegram-first Jukebox Booking System

## 1. Purpose and authority

This document defines the intended product behavior, user workflows, system architecture, security model, and booking lifecycle for the Jukebox Booking System.

When this document conflicts with older README files, diagrams, prototypes, or implementation details, this document takes precedence. Code and tests must be updated to conform to it. Proposed changes to a workflow or business rule must update this document before, or in the same change as, the implementation.

The application will be deployed as a new system. No migration of accounts, passwords, sessions, or Telegram links from the existing deployment is required.

## 2. Product decisions

The following decisions are settled for the initial production release:

1. **Telegram is the identity provider.** Every account is linked to one immutable Telegram user ID.
2. **There are no application passwords.** Password login, password resets, and password storage are not part of the new system.
3. **Accounts use Telegram IDs only.** No email address is collected, stored, matched, or used in any account, approval, booking, or notification process.
4. **Admins verify eligibility against a trusted roster.** Admin approval is the authoritative check that a Telegram user is an eligible RVRC member. Every approved account, including an administrator, may request an individual slot. There is no separate certification state.
5. **The same React application serves both access paths.** It runs as a Telegram Mini App and as a conventional website.
6. **Mini App users authenticate from signed Telegram initialization data.** Website users authenticate with Telegram Login/OIDC.
7. **Admin approval is available in Telegram and on the web.** Both surfaces invoke the same backend approval service and produce the same audit record.
8. **The server is authoritative.** The frontend never determines roles, permissions, booking eligibility, or state transitions by itself.
9. **Telegram is the notification channel.** Operational notifications are addressed using Telegram IDs.
10. **Booking side effects are asynchronous and retryable.** Calendar synchronization and Telegram notifications are driven by durable outbox events after the booking transaction commits.
11. **Individuals request slots for admin confirmation.** There are no primary or extra categories and no displacement of another person's booking.
12. **Normal weeks follow an allocation handoff.** Finalizing Week 0 band allocation opens Week 0 individual requests and Week 1 band bidding.
13. **Admins release holiday booking weeks.** Eligible users may request slots in released weeks without waiting for the normal band allocation cycle. Both request types require admin confirmation; individual requests retain the 72-hour lead time.
14. **Admin allocation confirms band slots.** No second band-leader confirmation or confirmation deadline is required.

## 3. Goals and non-goals

### 3.1 Goals

- Let eligible residents access the system through Telegram or a web browser without a password.
- Let admins approve users quickly from Telegram while retaining the full web administration interface.
- Automate weekly band bidding and produce explainable allocation suggestions.
- Let admins review and override allocation suggestions before finalization.
- Let band leaders release confirmed slots they will not use.
- Let approved individuals request available slots and receive an admin decision.
- Keep the database, Telegram messages, and Google Calendar eventually consistent without losing booking state when an integration fails.
- Preserve an auditable history of approvals, allocations, booking changes, and administrative actions.

### 3.2 Non-goals for the initial release

- Supporting users without Telegram.
- Email collection, email verification, or email-based login and notifications.
- Primary/extra individual booking categories and displacement.
- Reproducing the calendar and bidding experience as chat-only bot conversations.
- Migrating legacy accounts or sessions.
- Allowing clients to connect directly to PostgreSQL.
- Accepting booking state changes directly from Telegram callback data without server-side authorization.
- Durable humidifier photo or video uploads until an object-storage design is approved.

## 4. Actors and access model

### 4.1 Resident user

An approved resident may:

- View the shared booking calendar.
- Request available individual practice slots and track admin decisions.
- Withdraw a pending request or cancel an approved booking.
- View bands of which they are a member.
- View their booking and cancellation history.

### 4.2 Band leader

A band leader has all applicable resident capabilities and may additionally:

- Submit and edit three ranked weekly bids for each band they lead.
- View allocation results and loss explanations.
- View and release confirmed band bookings.
- Request band slots in admin-released holiday weeks for bands they lead, subject to admin confirmation.

Authorization depends on the leader relationship stored in the database, not solely on a global user role.

### 4.3 Administrator

An administrator may:

- Approve, reject, suspend, and restore users.
- Create and manage bands and membership.
- Assign band leaders and band types.
- Open and close bidding windows.
- Run allocation and review its explanations.
- Override an allocation suggestion before finalization.
- Approve or reject individual booking requests.
- Cancel bookings and reset an allocation week.
- Release a chosen set of weeks for holiday booking.
- Block selected future practice slots for an event with a visible label when no confirmed booking occupies them, and remove blocks when the event no longer needs the room.
- Perform approvals from Telegram or the web application.
- Review audit history and integration failures.

### 4.4 System worker

The system worker may:

- Expire undecided booking requests when their slots start.
- Deliver Telegram notifications.
- Create and delete Google Calendar events.
- Retry failed outbox events.
- Reconcile integration state without changing booking ownership decisions.

## 5. Account lifecycle

### 5.1 Account states

| State | Meaning | Permitted access |
| --- | --- | --- |
| `onboarding` | Telegram identity is known, but required profile details are incomplete. | Onboarding screens only. |
| `pending` | Profile is complete and waiting for roster review. | Pending-status screen only. |
| `approved` | Admin verified the user against the trusted roster. | Role-appropriate application access. |
| `rejected` | Admin rejected the application. | Rejection status and support instructions only. |
| `suspended` | A previously approved account has lost access. | Suspension status only; active sessions are revoked. |

### 5.2 State transitions

```mermaid
stateDiagram-v2
    [*] --> onboarding: First Telegram authentication
    onboarding --> pending: Submit profile
    pending --> approved: Admin approves
    pending --> rejected: Admin rejects
    rejected --> pending: Admin reopens application
    approved --> suspended: Admin suspends
    suspended --> approved: Admin restores
```

### 5.3 Required onboarding profile

The user must provide:

- Preferred display name.
- Any roster-matching information selected by the club, such as room or cohort, if configured.

The verified Telegram user ID is the sole account key. Admins match the Telegram handle supplied by verified Telegram authentication against their trusted roster. The handle is a mutable, last-seen lookup aid; the numeric Telegram ID remains authoritative after approval. A changed handle does not change or revoke the account. If no handle is available, approval waits until the applicant sets one and opens the app again. The application does not import or require an email address.

## 6. Authentication and session workflows

### 6.1 First access through the Telegram Mini App

1. The user opens the Mini App from the bot's menu, profile, message button, or `startapp` deep link.
2. React reads the raw `Telegram.WebApp.initData` value.
3. React sends it to `POST /api/auth/telegram/miniapp`.
4. The API validates the Telegram signature and rejects stale authentication data.
5. The API identifies the user by `telegram_user_id`.
6. If no account exists, the API creates an `onboarding` account.
7. The API establishes an HTTP-only application session.
8. React routes the user according to account state:
   - `onboarding` to profile setup.
   - `pending`, `rejected`, or `suspended` to the matching status page.
   - `approved` to the role-appropriate dashboard.

The frontend must never trust `initDataUnsafe` as proof of identity. Only server-validated raw initialization data can create a session. See [Telegram's Mini App validation specification](https://core.telegram.org/bots/webapps#validating-data-received-via-the-mini-app).

### 6.2 First access through a web browser

1. The user opens the public website.
2. React requests `GET /api/session`.
3. If no valid session exists, React displays **Log in with Telegram**.
4. The user starts `GET /api/auth/telegram/login`.
5. The API generates and stores OIDC `state`, `nonce`, and PKCE data.
6. The user authenticates with Telegram.
7. Telegram redirects to the registered callback URL.
8. The API validates the authorization response and consumes the one-time login state.
9. The API finds or creates the account by `telegram_user_id` and establishes the same application session used by the Mini App.
10. The user continues to onboarding, a status page, or the dashboard.

Only pre-registered origins and callback URLs may participate in the web login flow. See [Telegram Login/OIDC](https://core.telegram.org/bots/telegram-login).

### 6.3 Returning user

1. The client requests the current session.
2. The API loads the current user from the database instead of relying on stale role data in the client.
3. If the user is approved, access continues.
4. If the user was suspended, rejected, or deleted, the API revokes the session and returns the appropriate status.

### 6.4 Logout and session revocation

- Logout revokes the current server-side session and clears its cookie.
- Suspension, Telegram identity relinking, or an administrator's **log out all devices** action revokes all sessions for the user.
- Sessions expire after a configurable period of inactivity and an absolute maximum lifetime.
- Authentication cookies must be `HttpOnly`, `Secure`, and scoped to the application.

## 7. User approval workflows

### 7.1 Approval through Telegram

1. A user completes onboarding and becomes `pending`.
2. The API creates an approval request and emits `user.approval_requested`.
3. The notification worker sends each configured admin a private Telegram message containing:
   - Display name.
   - Telegram user ID.
   - Telegram display information.
   - Last-seen Telegram handle for roster matching.
4. The message offers these actions:
   - **Approve**.
   - **Reject**.
   - **Open in Mini App**.
5. Telegram sends the button callback to the bot webhook.
6. The webhook identifies the actor by Telegram user ID.
7. The API verifies that the actor is currently an approved administrator.
8. The API consumes the opaque, single-use action token and performs the decision transaction.
9. The API records the actor, decision, source `telegram`, and timestamp.
10. The bot edits the original message to show the final result and sends the applicant a status notification.

If another admin has already processed the request, the callback returns the existing outcome and updates the message without repeating side effects.

### 7.2 Approval through the web application

1. An administrator opens the pending-users view.
2. The page requests pending approval records from the API.
3. The administrator matches the last-seen Telegram handle against the trusted roster outside the application. The interface also shows the immutable Telegram ID for audit.
4. The administrator approves or rejects the applicant.
5. The web endpoint invokes the same approval service used by the Telegram callback.
6. The API records the action with source `web` and emits the same notification event.
7. Any outstanding Telegram approval messages are edited to show the result.

### 7.3 Approval invariants

- Telegram and web approvals use one backend service and one transaction boundary.
- Approval is idempotent.
- The browser and Telegram callback never supply the authoritative admin identity; it comes from the authenticated session or verified Telegram sender.
- A user cannot approve themselves.
- The last active administrator cannot demote or suspend themselves without first assigning another administrator.
- Every approval, rejection, suspension, and restoration is audited.

## 8. Band bidding workflow

### 8.1 Normal-week handoff

`Week 0` means the Monday-to-Sunday week whose slots are being allocated. `Week -1` is the preceding week and `Week 1` is the following week. The sequence is based on an admin finalization event, not a client-side date calculation:

| Stage | Band bidding | Individual requests |
| --- | --- | --- |
| Week -1, before Week 0 allocation is finalized | Leaders bid for Week 0. | Week 0 requests are closed. |
| Admin finalizes Week 0 allocation | Week 0 bidding closes. Week 1 bidding opens. | Week 0 requests open for remaining slots. |
| Week 0 | Leaders bid for Week 1. | Members request Week 0 slots; admins confirm or reject them. |

The API stores a per-week phase. Week 0 individual requests cannot open before Week 0 allocation is finalized. Opening Week 1 bidding and releasing Week 0 individual requests are one auditable handoff operation. A leader's later release of a Week 0 band slot adds that slot to the Week 0 requestable pool only while the slot is at least 72 hours away. This is distinct from releasing an entire holiday week for booking.

For the first cycle after deployment, an admin explicitly opens the initial band bidding week. Later normal-week bidding windows open through the allocation handoff. A missing window is closed by default.

### 8.2 Weekly bidding rules

- The target week runs Monday through Sunday in `Asia/Singapore`.
- A day contains eight two-hour slots starting at `07:00`, `09:00`, `11:00`, `13:00`, `15:00`, `17:00`, `19:00`, and `21:00`.
- An admin may open the first or an exceptional future bidding window; the normal next window opens at the allocation handoff.
- Bidding closes no later than Thursday at 12:00 before the target week.
- A leader submits exactly three distinct slots with unique ranks 1, 2, and 3.
- All three choices must fall in the same target week.
- A leader may edit the submission while the bidding window is open and the week has not been finalized.
- Only a current leader of an active band may submit bids for that band.

### 8.3 Bid values

| Rank | Standard band | Performance or CBTR band | Low-priority band |
| ---: | ---: | ---: | ---: |
| 1 | 3 | 4 | 2 |
| 2 | 2 | 3 | 1 |
| 3 | 1 | 2 | 0 |

The backend derives bid values from rank and band type. Clients do not submit authoritative point values.

### 8.4 Submission flow

1. A band leader opens the bidding screen for a band.
2. The client loads the target week's bidding status, existing bookings, demand summary, and the band's current bids.
3. The leader selects three distinct slots and orders them.
4. The client performs usability checks and submits the ranked choices.
5. The API revalidates the leader, window, deadline, week, ranks, times, and duplicates.
6. The API replaces the band's weekly bid set in one transaction.
7. The application confirms the submission and records an audit event.

## 9. Allocation workflow

### 9.1 Allocation principles

- Each slot has at most one winning band.
- Once a band wins one normal-week allocation slot, it is excluded from all later slot decisions for that target week. Each band receives at most one allocated slot per week.
- Higher effective bid value wins.
- Lower preference rank wins when effective values differ only through other configured factors.
- Equal-score, equal-rank ties are resolved randomly using a recorded random seed or recorded draw result.
- The algorithm records why each losing bid lost.
- Allocation output is a suggestion until an admin finalizes it.
- An admin may override a suggested winner with another band that bid for that slot, or leave the slot unallocated, but must provide an override reason.

### 9.2 Admin allocation flow

1. The admin closes the bidding window.
2. The admin starts an allocation run for one target week.
3. The API takes a consistent snapshot of eligible bids and band types.
4. The allocation service calculates suggested winners and loss explanations.
5. The service saves an immutable allocation-run record and its results.
6. The admin reviews the grid, ties, one-slot band cap, and loss explanations.
7. The admin may replace a suggested winner with another eligible bidder, or leave the slot unallocated, and records a reason.
8. The admin finalizes the week.
9. Finalization creates one `confirmed` band booking for each accepted slot.
10. In the same transaction, Week 0 individual requests open and Week 1 band bidding opens.
11. The transaction emits Calendar creation and allocation notification events for confirmed band bookings.
12. Leaders and members receive allocation and window-opening notifications.

Running the allocation produces suggestions and does not create a Calendar event. Finalizing the allocation confirms band slots and queues Calendar creation; no leader confirmation step exists.

## 10. Band booking workflow

### 10.1 Booking states

| State | Occupies slot | Meaning |
| --- | --- | --- |
| `confirmed` | Yes | Admin finalized a band allocation or approved a booking request. |
| `released` | No | Leader voluntarily returned the slot. |
| `cancelled` | No | Admin cancelled the booking, reset the allocation, or an individual cancelled early. |
| `late_cancelled` | No | Individual cancelled within 72 hours of the slot. |

### 10.2 Confirmed band allocation

1. The admin finalizes the reviewed band allocation.
2. Each accepted slot becomes a `confirmed` band booking immediately.
3. The transaction emits `booking.confirmed` for each booking.
4. Workers create Google Calendar events and send Telegram notifications.
5. Leaders see confirmed slots in the Mini App or website and may release them if they will not use them.
6. Integration failures are retried without reverting the confirmed bookings.

### 10.3 Leader release

1. The leader selects **Release slot** and may enter a reason.
2. The API verifies the leader relationship and locks the booking.
3. A `confirmed` band booking transitions to `released`.
4. The release transaction records actor, timestamp, and reason.
5. The transaction emits `booking.released` and `slot.availability_changed`.
6. Workers delete any Calendar event, notify the band, and notify eligible residents when Week 0 requests are open and the slot remains requestable.

## 11. Individual booking workflow

### 11.1 Eligibility and timing

- The user must be `approved`; approval automatically grants individual request eligibility, including to admins.
- For a normal target week, requests open when that week's band allocation is finalized by an admin.
- For an admin-released holiday week, requests open when the admin releases that week.
- A request must be submitted at least 72 hours before the slot starts in either mode.
- The selected slot must be unoccupied by a `confirmed` booking at submission and approval time.
- Time calculations use `Asia/Singapore` explicitly.

### 11.2 Request and decision states

| State | Meaning | Occupies slot |
| --- | --- | --- |
| `pending` | User submitted a request; admin has not decided. | No |
| `approved` | Admin confirmed the request and created a `confirmed` booking. | Booking occupies slot. |
| `rejected` | Admin declined the request. | No |
| `withdrawn` | User withdrew the request before a decision. | No |
| `unavailable` | Another booking took the slot before this request was approved. | No |
| `expired` | The slot started before an admin decided. | No |

Multiple pending requests may target one slot. They are visible to the admin as competing requests; submitting first does not guarantee approval. A user may have multiple pending requests and confirmed bookings. There are no primary/extra categories or displacement rights.

The shared calendar shows the band or individual named on each confirmed booking. For a slot with pending requests, it shows the requester names and count with a clear pending label; those requests do not hold the slot. Long names may be truncated in the grid, with full names available when the slot is selected and to assistive technology.

### 11.3 Requesting an individual slot

1. The user selects a slot in a released week.
2. The client shows availability and explains that admin confirmation is required.
3. The API verifies user status, week release state, 72-hour lead time, and slot availability.
4. The API creates a `pending` booking request, not an occupied booking.
5. The transaction emits `booking_request.submitted` and notifies admins.
6. The user sees the request as pending until an admin decides.

### 11.4 Admin decision on an individual request

1. The admin reviews pending requests for a slot in the web app or Telegram.
2. On approval, the API locks the slot and request, rechecks the released week and availability, and creates one `confirmed` booking in the same transaction as the decision.
3. Other pending requests for that slot become `unavailable` and their requesters are notified.
4. The transaction emits booking confirmation and Calendar creation events.
5. On rejection, the API records an optional reason and notifies the requester; the slot remains available for other requests.
6. Pending requests that reach slot start without a decision become `expired` and cannot be approved.

Admin approval must happen before the slot starts. The 72-hour rule is checked when the request is submitted; approval does not require a fresh 72-hour interval.

### 11.5 Withdrawal and cancellation

1. The user may withdraw their own `pending` request without admin approval.
2. The owner of a `confirmed` individual booking may cancel it without admin approval.
3. A cancellation at least 72 hours before the slot becomes `cancelled`; a later cancellation becomes `late_cancelled` and is recorded as late.
4. Both cancellation states free the slot and emit Calendar deletion and owner-notification events.
5. Availability notifications are sent only while the week is released and the slot remains at least 72 hours away.

Request and cancellation history is retained. There is no displacement of another person's booking.

## 12. Administrative booking actions

### 12.1 Cancel one booking

An admin may cancel any `confirmed` booking. The admin must provide a reason. The unified booking service performs the state transition and emits the same cleanup and notification events as a user-initiated release. Admins can also approve or reject pending individual and holiday booking requests.

### 12.2 Reset a week's allocation

1. The admin chooses **Reset allocation** for a target week and confirms the destructive action.
2. The API locks the allocation run and affected active band bookings.
3. The API cancels each active booking with reason `allocation_reset`.
4. The API marks the allocation run as superseded rather than deleting history.
5. The API returns bids to a state eligible for a new allocation run.
6. Outbox events remove Calendar entries and notify affected bands.
7. The admin may run and finalize a replacement allocation.

### 12.3 Admin-released holiday weeks

1. The admin selects a number of future Monday-to-Sunday weeks to release for holiday booking and confirms the exact dates shown in the UI.
2. The API rejects any selected week that already has an active normal bidding window, allocation, or booking. It marks the remaining selected weeks as `holiday_released`; it does not open normal band bidding or run weekly allocation for those weeks.
3. From release until each slot's 72-hour request cutoff, approved individuals may request that slot. Band leaders may request a future slot for an active band they lead until the slot starts.
4. Both types of request enter the same `pending` admin queue. No request occupies the slot until an admin confirms it.
5. Admin approval locks the slot, rechecks availability, and creates a `confirmed` individual or band booking. Competing pending requests become `unavailable`.
6. Both normal and holiday band bookings are confirmed by an admin decision; no leader confirmation step applies.
7. The admin may close a released holiday week to new requests. Existing confirmed bookings remain in force unless separately cancelled.

“At any time” means no fixed weekday opening or weekly allocation handoff. Individual requests still need 72 hours' notice. Band requests must precede slot start. The released-week boundary, role eligibility, and admin confirmation apply to both. Holiday bookings use the same slot-conflict constraint, Calendar synchronization, release service, and audit log as normal bookings.

## 13. Notification workflows

Telegram notifications are produced from domain events, not directly from HTTP route handlers.

Initial notification types include:

- Account application submitted.
- Account approved, rejected, suspended, or restored.
- Bidding opened.
- Bidding deadline approaching.
- Allocation finalized.
- Bid lost with reason.
- Band booking confirmed by allocation, released, or cancelled.
- Individual request submitted, approved, rejected, withdrawn, or cancelled.
- Eligible slot became available.
- Upcoming booking reminder.
- Administrative integration failure requiring attention.

Notifications that invite action should deep-link to the relevant Mini App screen. Callback buttons may be used for small, unambiguous actions such as approval or release, but the backend must revalidate permissions and state.

## 14. Target system architecture

```mermaid
flowchart LR
    TG[Telegram client] --> BOT[Telegram Bot API]
    TG --> MINI[React Mini App]
    WEB[Web browser] --> SPA[React web app]
    MINI --> API[Express API]
    SPA --> API
    BOT --> HOOK[Verified bot webhook]
    HOOK --> API
    API --> DB[(PostgreSQL)]
    API --> OUTBOX[(Outbox events)]
    WORKER[Background worker] --> OUTBOX
    WORKER --> BOT
    WORKER --> GCAL[Google Calendar API]
    WORKER --> DB
```

### 14.1 React application

The React application contains:

- **Telegram bridge:** Mini App detection, initialization data, theme, viewport, safe areas, BackButton, MainButton, and deep-link parameters.
- **Authentication provider:** Session initialization and state-aware routing.
- **API client:** Same-origin requests, normalized errors, CSRF handling, and session-expiry behavior.
- **Role dashboards:** Resident, leader, and administrator experiences.
- **Feature modules:** Calendar, bidding, allocations, bookings, bands, users, settings, and audit history.
- **Responsive UI:** The same features work in Telegram's mobile WebView and a conventional browser.

The React client may hide actions for usability, but API authorization remains mandatory.

### 14.2 Express API

The API is a modular monolith with explicit layers:

```text
HTTP routes and webhook handlers
        ↓
Authentication and authorization policies
        ↓
Application services
        ↓
Domain rules and state transitions
        ↓
Repositories and PostgreSQL transactions
        ↓
Outbox events
```

Routes must not contain allocation algorithms, multi-step booking transitions, raw notification delivery, or repeated authorization logic. Those responsibilities belong in services and policies.

Primary services:

- `TelegramAuthService`
- `SessionService`
- `UserOnboardingService`
- `UserApprovalService`
- `BandService`
- `BiddingService`
- `AllocationService`
- `BookingService`
- `NotificationService`
- `CalendarSyncService`
- `AuditService`

### 14.3 Background worker

The worker is responsible for:

- Consuming outbox events.
- Delivering Telegram notifications.
- Creating and deleting Calendar events.
- Retrying failures with bounded exponential backoff.
- Moving repeatedly failing events to a reviewable dead-letter state.
- Expiring undecided requests when their slots start.
- Sending scheduled reminders.

Only one logical scheduler should claim a scheduled task. Database locks or a job queue must prevent duplicate processing when multiple server instances run.

### 14.4 PostgreSQL

PostgreSQL is the authoritative store for identity mapping, authorization, bids, allocations, bookings, sessions, audit records, and integration state.

The browser and Mini App never receive database credentials and never connect directly to PostgreSQL.

## 15. Deployment topology

The free UAT deployment should use:

| Component | Initial host | Responsibility |
| --- | --- | --- |
| React application | Vercel | Website and Telegram Mini App UI. |
| Express API and bot webhook | Vercel Function | Authentication, authorization, application services, and webhooks. Deploy the exported Express app separately or route it under the frontend origin. |
| Outbox delivery and scheduler | Short-lived dispatcher with scheduled retries | Telegram and Calendar delivery, reminders, and request expiry. Avoid an always-on poller on free database compute. Select and test the trigger mechanism by Slice 2. |
| PostgreSQL | Neon Free | Trusted server-side persistence only. |

Neon is the free UAT database choice because this application uses its own Telegram authentication and only needs managed PostgreSQL. [Neon Free compute](https://neon.com/docs/introduction/plans) scales to zero; a continuous polling worker would consume its monthly compute allowance. [Supabase Free](https://supabase.com/docs/guides/platform/free-project-pausing) remains a valid alternative when its other services are needed, but it can pause after a week of low activity. [Render's Free web service](https://render.com/docs/free) sleeps after inactivity and takes about a minute to wake, so it is a poor fit for a responsive Telegram webhook. [Vercel supports exported Express apps](https://vercel.com/docs/frameworks/backend/express) as Functions.

The public frontend should expose `/api/*` as a same-origin proxy to the Express service where practical. This simplifies secure HTTP-only cookies and avoids depending on third-party cookies inside Telegram WebViews.

Required public endpoints include:

```text
https://jukebox.example.com/               React application
https://jukebox.example.com/api/*          Proxied API
https://api.jukebox.example.com/telegram/webhook
```

The logical architecture does not depend on these specific hosting vendors.

## 16. Core data model

### 16.1 Identity and administration

- `users`: Unique Telegram user ID, Telegram private chat ID, display/profile fields, role, and status; no email or certification field.
- `sessions`: Hashed opaque session tokens, expiry, usage, and revocation.
- `approval_requests`: Current approval request and decision state.
- `approval_events`: Append-only approval history, including historical certification entries.
- `bot_action_tokens`: Opaque, expiring, single-use Telegram actions.

### 16.2 Bands and bidding

- `bands`: Name, type, active state, and leader.
- `band_members`: Membership and band-specific role.
- `bidding_windows`: Target week, status, and timestamps.
- `booking_weeks`: Target week, normal or holiday mode, release phase, released timestamp, and releasing administrator.
- `bids`: Band, slot, rank, derived value, and result explanation.
- `allocation_runs`: Immutable run metadata, configuration snapshot, and random seed.
- `allocation_results`: Suggested winner, final winner, override actor, and override reason.

### 16.3 Bookings

- `booking_requests`: Individual or holiday request, requester, target slot, request status, admin decision, and timestamps.
- `bookings`: Owner, type, slot, status, cancellation metadata, and integration state; no primary/extra category or band confirmation deadline.
- `booking_events`: Append-only state transition history.
- `outbox_events`: Durable integration work emitted in the same transaction as domain changes.

### 16.4 Settings

- `system_settings`: Operational feature flags. Holiday access is controlled by released `booking_weeks`, not one global boolean.
- Configuration that affects historical allocation interpretation must be snapshotted on the relevant allocation run rather than read only from mutable settings.

## 17. Booking consistency and release architecture

### 17.1 Slot occupancy

A slot is occupied only by a `confirmed` booking. A pending request does not occupy a slot.

PostgreSQL must enforce one occupying booking per slot with a partial unique index equivalent to:

```sql
CREATE UNIQUE INDEX bookings_one_active_per_slot
ON bookings (slot_date, slot_time)
WHERE status = 'confirmed';
```

Application availability checks improve error messages but do not replace this database constraint.

### 17.2 Unified release operation

All manual cancellation, leader release, and allocation-reset paths use `BookingService` rather than issuing independent status updates. Request approval uses the same slot-locking and conflict checks.

The service must:

1. Begin a database transaction.
2. Lock the booking or target slot.
3. Revalidate actor permission and current state.
4. Apply exactly one legal state transition.
5. Record an append-only booking event.
6. Add integration events to the outbox.
7. Commit atomically.

The service returns success when the requested final state already exists, provided the caller is authorized. This makes retries idempotent.

### 17.3 Transactional outbox

The database transaction writes both the state change and the event describing its side effects. A worker later performs Telegram and Calendar operations.

This guarantees that:

- A Calendar failure cannot undo a valid booking decision.
- A server crash after commit cannot permanently skip notifications.
- Retries do not repeat booking transitions.
- Bulk allocation reset produces cleanup for every affected booking.

Integration handlers must be idempotent. Calendar events should use the booking ID as application metadata, and notification events should have deduplication keys.

## 18. API boundaries

The exact URL structure may evolve, but these capability boundaries are normative.

### 18.1 Authentication and session

```text
POST /api/auth/telegram/miniapp
GET  /api/auth/telegram/login
GET  /api/auth/telegram/callback
GET  /api/session
POST /api/logout
POST /api/sessions/revoke-all
```

### 18.2 Onboarding and profile

```text
GET   /api/me
PATCH /api/me/onboarding
PATCH /api/me/profile
```

### 18.3 Approvals and administration

```text
GET  /api/admin/approval-requests
POST /api/admin/approval-requests/:id/decision
GET  /api/admin/users?status=approved|suspended
POST /api/admin/users/:id/status
```

### 18.4 Bidding and allocation

```text
POST /api/admin/bidding-windows/:week/open
POST /api/admin/bidding-windows/:week/close
GET  /api/bands/mine
GET  /api/admin/bands
POST /api/admin/bands
GET  /api/bands/:bandId/bids/:week
PUT  /api/bands/:bandId/bids/:week
POST /api/admin/allocation-runs
GET  /api/admin/allocation-runs/:id
PUT  /api/admin/allocation-runs/:id/results/:resultId
POST /api/admin/allocation-runs/:id/finalize
POST /api/admin/allocation-runs/:id/reset
GET  /api/booking-weeks
POST /api/admin/booking-weeks/holiday-release
POST /api/admin/booking-weeks/:week/close
```

### 18.5 Bookings

```text
GET  /api/bookings
POST /api/individual-booking-requests
POST /api/holiday-booking-requests
GET  /api/admin/booking-requests
POST /api/admin/booking-requests/:id/approve
POST /api/admin/booking-requests/:id/reject
POST /api/booking-requests/:id/withdraw
POST /api/bookings/:id/release
POST /api/bookings/:id/cancel
GET  /api/slot-blocks?week=
POST /api/admin/slot-blocks
POST /api/admin/slot-blocks/:id/remove
```

The server derives the acting user from the authenticated session. Request bodies must not contain authoritative `user_id` or `admin_user_id` fields.
An active event block prevents individual requests, holiday band requests, band bids, and allocation confirmation for its slot. Placing a block resolves pending requests for that slot as unavailable and does not alter confirmed bookings. The schedule shows the label to approved members.

### 18.6 Telegram webhook

```text
POST /telegram/webhook
```

The webhook must verify Telegram's configured secret-token header before processing an update. Approval and booking callbacks must resolve opaque server-side action records and then pass through the same authorization policies and application services used by web requests.

## 19. Security requirements

### 19.1 Authentication

- Verify Mini App signatures exactly as specified by Telegram.
- Reject Mini App authentication data older than the configured maximum age.
- Validate OIDC issuer, audience, signature, state, nonce, redirect URI, and PKCE values.
- Store OIDC client secrets and bot tokens only on the server.
- Rotate and revoke sessions after security-sensitive account changes.

### 19.2 Authorization

- Load current account status and permissions on protected requests.
- Check band leadership against database relationships.
- Require approved-admin authorization for every administrative mutation, including bot callbacks.
- Never trust role, user ID, band ID ownership, or approval status supplied by the client.

### 19.3 Telegram bot

- Validate the webhook secret header.
- Use opaque, expiring, single-use callback tokens.
- Do not place profile details, roles, or decisions directly in trusted callback data.
- Store `telegram_user_id` separately from private chat ID.
- Treat Telegram username and display name as untrusted presentation data.
- Escape user-controlled values in Telegram HTML messages.

### 19.4 Web application

- Prefer same-origin API requests and HTTP-only cookies.
- Protect state-changing cookie-authenticated requests against CSRF.
- Apply Content Security Policy, Helmet, request-size limits, and endpoint-specific rate limits.
- Do not store session credentials in `localStorage`.

### 19.5 Data and audit

- Preserve approval, historical certification, allocation override, booking transition, and admin-action history.
- Avoid logging bot tokens, session tokens, OIDC authorization codes, raw Mini App initialization data, or roster details unnecessarily.
- Restrict production database access to trusted server roles.

## 20. Reliability and observability

The production system must expose:

- API health and readiness checks.
- Worker health and oldest-pending-outbox age.
- Structured request, job, and domain-event logs.
- Correlation IDs across API transaction, outbox event, Telegram delivery, and Calendar operation.
- Metrics for authentication failures, pending approvals, allocation runs, booking transitions, webhook failures, outbox retries, and dead-letter events.
- Admin-visible integration status for bookings.

Alerts should cover:

- Bot webhook failures.
- Repeated authentication signature failures.
- Outbox backlog growth.
- Calendar synchronization dead letters.
- Scheduler inactivity.
- Database connection exhaustion.

## 21. Testing requirements

### 21.1 Authentication tests

- Valid and forged Mini App initialization data.
- Expired and replayed initialization data.
- OIDC state, nonce, callback, and account-linking failures.
- Pending, rejected, suspended, and approved account behavior.
- Session revocation after suspension or relinking.

### 21.2 Approval tests

- Telegram and web approval produce the same final state.
- Non-admin Telegram users cannot process approval callbacks.
- Two admins acting concurrently produce one decision and one notification set.
- Expired or reused callback tokens are rejected safely.
- Approval audit entries identify the correct actor and source; historical certification entries remain available.

### 21.3 Booking tests

- Database constraint prevents two active bookings for one slot.
- Admin-finalized band allocation, leader release, and admin cancellation transitions.
- Individual request submission, admin approval/rejection, withdrawal, and cancellation rules.
- Competing requests for one slot result in at most one confirmed booking.
- Week 0 requests remain closed until allocation finalization, which also opens Week 1 band bidding.
- Missing bidding windows are closed by default.
- Holiday access is limited to the weeks selected by an admin.
- Holiday band and individual requests both require admin confirmation; the 72-hour lead time applies to individual requests.
- Allocation reset emits cleanup for every affected booking.
- Repeated release and integration events are idempotent.
- Timing behavior around Thursday noon, allocation handoff, Singapore time, and the 72-hour boundary.

### 21.4 Allocation tests

- Band-type scoring.
- Unique ranks and slots.
- One-slot weekly allocation cap.
- Tie recording and reproducibility.
- Admin override audit trail.
- Loss explanation categories.

### 21.5 End-to-end journeys

- New user joins through Telegram, is approved by bot, requests an individual slot, and receives admin confirmation.
- New user joins through the web, is approved on the web, and later opens the Mini App as the same account.
- Leader bids, admin finalizes allocation, and the confirmed band booking synchronizes to Calendar.
- Leader releases a confirmed booking and an eligible resident requests the slot for admin confirmation.
- A pending individual request expires at slot start without admin approval.

## 22. Definition of done for the clean deployment

The initial deployment is ready when:

- Mini App and browser login resolve the same Telegram user to the same account.
- No password or email collection route or field is exposed.
- Pending users cannot access protected member features.
- Admin approval works through both Telegram and the web application.
- Approval actions are authorized, idempotent, and audited.
- The React calendar, bidding, leader, resident, and admin workflows are usable in Telegram's mobile viewport and a desktop browser.
- Core booking rules are enforced by the API and database constraints.
- All release paths use the unified booking service.
- Calendar and Telegram side effects use the transactional outbox and can be retried.
- Automated tests cover the critical authentication, approval, allocation, booking, and release paths.
- Production monitoring can detect webhook, worker, scheduler, database, and integration failures.

## 23. Change control

Changes to any of the following require an update to this document:

- Identity provider or login method.
- Roster approval policy.
- Roles and permissions.
- Bidding values, deadlines, or allocation rules.
- Booking timing, admin confirmation, cancellation, or release rules.
- Booking states or slot-occupancy semantics.
- Integration delivery guarantees.
- Trust boundaries, session storage, or webhook authorization.

Implementation-only details that do not change externally visible behavior or architectural boundaries may be documented closer to the code.
