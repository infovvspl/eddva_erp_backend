# Sales Tracking & CRM module

Spec section **13** — lead management, sales pipeline, sales tracking and task & follow-up management, for the
**admin web app** (`/sales-crm/*`) and the **salesperson mobile app** (`/sales-crm/m/*`, offline-capable).

API prefix: `/api/sales-crm` (Swagger: `/api/docs`). Frontend: `eddva_erp_frontend/src/features/sales-crm`.

## How it is wired

Same "island" pattern as the other modules:

- Own JWT signed with `CRM_JWT_SECRET` (`.env`, see `AUTH_ENV.md`). Sign in by SSO exchange (`GET /auth/sso`) or directly
  (`POST /auth/login`).
- `POST /auth/login` accepts `"client": "mobile"` → a **14-day token** instead of 24 hours. Disabling a person's login or
  changing their role takes effect immediately either way (permissions are re-read on every request).
- Dynamic RBAC (`{resource, actions[]}`), catalog seeded on boot from `roles-permissions/crm-permission-catalog.ts`.
- Every row carries `institute_id`; no foreign keys into other modules. Salespeople are this module's own users.
- Responses are wrapped `{ success, data }`; paginated ones also carry `pagination`.

### Who sees what

Without `team:view_all`, a user sees **their own** leads, follow-ups, activities, sales and commission **plus those of everybody who
reports to them** (the reporting tree is set on the Team page). With `team:view_all`, and for Institute Admins, everything.
Asking for someone outside your scope is `422 OUT_OF_SCOPE`; reading another person's record is `404`.

## Folder map

| Folder | What lives there |
| --- | --- |
| `auth/`, `roles-permissions/` | Sign-in, SSO, guards, roles and permission catalog |
| `setup/` | Branches, lead sources, categories, **configurable pipeline stages**, settings, team (login + profile), targets |
| `leads/` | Leads (create, duplicate detection, assign, stage moves, convert / lose / reopen, merge, import), contacts, customers |
| `activities/` | Activities (calls, meetings, visits…), tasks (follow-ups, reminders, meetings), reminders and escalation |
| `sales/` | Booked sales and payments (revenue), commission plans and statements |
| `reports/` | 16 reports with xlsx / csv / pdf export |
| `dashboard/` | Dashboard figures and the notification inbox |
| `mobile/` | `home`, `sync/pull`, `sync/push` for the mobile app |
| `field/` | Field tracking: consent, duty, route and live view, client sites, GPS visits, photo proof, telephony webhook (`field-geo.ts` holds the pure rules, unit tested) |
| `scheduler/` | Cron: reminders every minute; escalation and end-of-tracking-hours every 10 minutes |
| `common/` | Pure rules (`crm-logic.ts`, `crm-time.util.ts` — unit tested), scope / settings / numbering (`crm-core.service.ts`) |

## 13.1 Lead management

- **Creation**: phone or e-mail required; numbered `LD-000001…` per institute (prefix configurable); starts in the first active open
  stage, owned by the creator (admins create unassigned). Optional `first_follow_up_at` schedules a task in the same call.
- **Assignment**: `leads:assign`; also bulk assign and a whole-person transfer (`POST /team/:id/transfer`, for leavers).
  Pending follow-ups move with the lead.
- **Source / category / priority**: master lists (admin-editable) and `low | medium | high | urgent`.
- **Duplicate detection**: phone (last 10 digits, so `+91 98765-43210` = `9876543210`) and e-mail (case-insensitive), against leads
  **and customers**. `409 DUPLICATE_LEAD` with the matches unless `allow_duplicate: true` (then the match is recorded on the lead).
  Existing duplicates: `GET /leads/duplicates/groups`, merged with `POST /leads/:id/merge` (activities, tasks, contacts and sales
  move; the merged-away lead is archived).
- **Status**: `open | on_hold | won | lost`, driven by the stage kind. Won needs a deal value (books a sale), lost needs a reason
  (and cancels pending follow-ups). `reopen` needs `leads:reopen`; a converted lead can only be reopened after its sale is cancelled.
- **History**: every assignment, stage / priority change, edit, task event, merge, escalation… in `crm_lead_history` (append-only).
- **Customers and contacts**: a customer is created (or an existing one linked, by phone / e-mail) on conversion. Contacts hang off a
  lead or a customer; exactly one is primary (enforced in the database).

## 13.2 Sales pipeline

Default stages: New Lead → Contacted → Interested → Qualified → Meeting Scheduled → Proposal Sent → Negotiation →
**Converted / Closed Won** → **Lost**. Administrators add, rename, re-order, deactivate or delete stages
(`/pipeline/stages`). Each stage has a **kind** (`open`, `won`, `lost`) and, for open stages, a win probability that feeds the
weighted forecast. Rules: at least one active stage of each kind; a stage holding leads can be deactivated but not deleted, and its
kind cannot change; new open stages slot in before the closing stages. The board (`GET /leads/board`) is the kanban view.

## 13.3 Sales tracking

- **Activities** (`call | meeting | visit | email | whatsapp | sms | demo | note | other`): calls carry direction, outcome
  (`connected, no_answer, busy, voicemail, wrong_number, callback_requested`) and duration. Logging can schedule the next
  follow-up in the same request. Not in the future.
- **Targets**: per person, per month or year — revenue, conversions, leads, calls, meetings.
- **Sales / revenue**: a sale is the revenue unit (created by conversion, or booked directly for repeat business); payments are
  recorded against it and can never exceed it. Cancelling a sale removes it from revenue, targets and commission.
- **Commission**: plans are *flat %* or *slabs* (marginal brackets), with an optional minimum achievement and a target bonus.
  `POST /commissions/calculate` builds draft statements per salesperson-month; `approve` → `pay`. **Approving locks that
  person's sales for the month** (edit / add / cancel / convert → `409 COMMISSION_LOCKED`) until the statement is reopened.
  Nobody can approve their own. Thresholds use the exact ratio (99.999 % is not 100 %).
- **Reports** (`GET /reports`, `GET /reports/:key?format=json|xlsx|pdf|csv`): salesperson-performance, target-vs-achievement,
  daily-activity, call-tracking, call-log, meeting-tracking, followup-tracking, customer-interactions, lead-conversion
  (group by source / category / salesperson / branch / month), pipeline-funnel, stale-leads, monthly-sales, yearly-sales,
  branch-sales, revenue-tracking, commission-statement. Export needs `reports:export`; CSV cells that look like formulas are
  neutralised.
- Time zone: `crm_settings.timezone` (default `Asia/Kolkata`) decides "today", "this month" and "overdue" for everyone.

## 13.4 Tasks & follow-ups

- Types: `follow_up | call | meeting | reminder | demo | other`. Meetings have an end time and a venue; overlapping meetings for the
  same person are refused (`409 MEETING_CLASH`) unless `allow_overlap`.
- Assign (`tasks:assign`), reschedule (resets reminder and escalation), complete (atomic; logs the call / meeting activity and can
  schedule the next one), cancel.
- **Reminders**: sent once to the assignee `reminder_minutes` before the due time (default from settings).
- **Escalation**: overdue by `escalation_l1_hours` (24) → the owner's manager; by `escalation_l2_hours` (72) → the
  administrators. Each step raises a notification, a lead-history entry and an audit entry. `POST /tasks/sweep` runs the reminder
  and escalation sweeps for your institute immediately.
- **Notifications** are an in-app inbox (`GET /notifications`, `POST /notifications/read`) — rows in `crm_notifications`; no
  SMS / e-mail provider exists in this codebase.

## Salesperson mobile app

Built as a mobile-first web app at `/sales-crm/m`. In production builds it ships a web-app manifest and a small service worker
(`public/crm-sw.js`), so it can be added to the home screen and **opens with no connection** after its first use (browsers require HTTPS
for service workers, except on localhost). A native iOS / Android app can use exactly the
same API:

1. `POST /auth/login { username, password, client: "mobile" }` → `crm_token` (14 days).
2. `GET /mobile/home` — "my day": due and overdue follow-ups, month progress against targets, recent leads.
3. `GET /mobile/sync/pull?since=<server_time>` — my leads and tasks changed since the last pull, contacts included. The first call
   (no `since`) also returns lookups (stages, sources, categories, call outcomes). `active_lead_ids` / `active_task_ids` tell the
   device which cached items to drop (reassigned, closed, archived).
4. `POST /mobile/sync/push { items: [{ client_uuid, type, data }] }` — up to 100 things done offline:
   `lead`, `activity`, `task`, `task_complete`, `lead_stage`. **Every item is idempotent on `client_uuid`**: re-sending a batch after a
   dropped connection creates nothing twice (`status: "duplicate"`). Each item gets its own result, so one bad item never blocks
   the rest; a duplicate lead comes back as `error` / `DUPLICATE_LEAD` with its matches so the device can offer "add anyway".

The web app's mobile screens keep an offline queue in `localStorage`: changes show immediately, are marked "to upload", and upload
automatically when the connection returns.

## Field tracking

**Not branch-wise yet.** At the owner's request (2026-11-26) the branch-scope work was skipped; see `BRANCH-WISE-DESIGN.md`.

Admin: `/sales-crm/field` (live map, routes, visits, distance, rules) and a "Location & visits" card on each lead.
Salesperson: duty card, check-in / check-out and photo on the mobile screens. API under `/field`, `/field-rules`
and `/telephony/webhook`.

- **Consent**: nothing is recorded until the person accepts the exact wording (stored with its version). Changing the wording,
  hours or frequency raises the version and takes everyone off duty. Withdrawing stops recording at once.
- **When location is stored**: route points only inside the person's own duty period **and** the tracking hours (checked by the
  server; others are dropped). Visit and photo positions are recorded when the person takes that action, at any hour.
- **Visits**: GPS check-in / check-out at a lead or customer, one at a time. The server compares with the saved **site**:
  `inside` (needs an accurate fix), `outside`, `uncertain` or `no_site`. The site is copied onto the visit, so moving it later
  changes nothing. Doubts never block a check-in; they are flags (`low_accuracy, synced_late, impossible_travel,
  checkout_outside, short_visit, photo_reused, photo_old, photo_missing`). A visit is `confirmed` only when inside with no flag,
  otherwise `needs_review`; a manager accepts or rejects it, never their own. A finished visit also logs a `visit` activity.
  Visits cannot be edited or deleted.
- **Photos**: up to 5 per visit, JPEG / PNG / WebP up to 8 MB, stored on local disk under `uploads/sales-crm/` (git-ignored;
  **include it in backups, and use shared storage if you run more than one server**) and served only through the API.
- **Route and distance**: vague fixes and impossible jumps are ignored, standing still adds nothing, and silence longer than
  `gap_minutes` is a **gap**, reported apart from measured distance.
- **Who sees location**: others' needs `field_location:view` and the normal team scope. Viewing another person's route, a team
  summary or the live map is written to the audit log (live: at most once per viewer per 15 minutes).
- **Retention**: location records and photos are **not deleted automatically**. A retention period needs the owner's decision.
- **Maps**: Leaflet with OpenStreetMap's public tiles by default (light use only; that server sees which areas are viewed).
  Set `VITE_MAP_TILE_URL` and `VITE_MAP_ATTRIBUTION` in the frontend to use a chosen provider.

### What a web app cannot do

- **No background tracking.** Positions are recorded only while the app is open on screen. A locked phone or another app leaves a
  gap. Continuous tracking needs a native app (which can use this same API).
- **No reading of the phone's calls.** After tapping *Call* in the mobile screens the app asks whether to log the call. Calls are
  captured automatically only if the team calls through a cloud phone service that reports them to the webhook.
- **A phone's position can be faked** and a web page cannot detect it, nor fully stop an old picture being uploaded. Visits are
  evidence for review, not proof.
- Location needs HTTPS (or localhost).

### Telephony webhook

Create a token under *Field Tracking → Rules & phone system* (shown once; only its hash is stored). Then:

```
POST /api/sales-crm/telephony/webhook
x-crm-webhook-token: <token>
{ "call_id": "...", "direction": "outbound", "from": "...", "to": "...", "started_at": "2026-11-26T05:00:00Z",
  "duration_seconds": 125, "status": "completed", "agent_number": "(optional)", "recording_url": "https://(optional)" }
```

`status`: `completed | answered | no_answer | missed | busy | voicemail | failed`. Idempotent on `call_id`. A call is logged only when
the salesperson's number matches exactly one active team profile **and** the other number matches exactly one open lead (the
salesperson's own first) or one customer; otherwise it is kept as unmatched and never guessed. **No provider is connected or
tested**: each has its own payload, so expect to add a small adapter.

Offline sync (`/mobile/sync/push`) also accepts `duty_start`, `duty_stop`, `visit_checkin` and `visit_checkout`
(`visit_ref` = visit id or the check-in's `client_uuid`). Anything recorded more than 7 days ago is refused.

## Permissions (resources)

`dashboard`, `settings`, `branches`, `team` (`read`, `manage`, `view_all`), `targets`, `lead_sources`, `lead_categories`,
`pipeline_stages`, `leads` (`read, create, update, delete, assign, convert, reopen, merge, import`), `contacts`, `customers`,
`activities`, `field_visits` (`read, create, review, set_site`), `field_location` (`share, view`),
`field_rules` (`manage`), `tasks` (`…, assign, complete`), `sales` (`…, cancel`), `commission_plans`, `commissions`
(`read, calculate, approve, pay`), `reports` (`read, export`), `notifications`. Typical roles (created under Setup → Roles):
*Salesperson*, *Sales Manager*, *Regional Head (view all)* — the role editor offers them as starting points.
Creating sign-in accounts and resetting passwords stay Institute-Admin-only, as in every other module.
**Existing roles do not get the field permissions automatically**: salespeople need `field_visits` (read, create) and
`field_location` (share); managers need `field_visits` (read, review, set_site) and `field_location` (view).

## Database

Schema `erp`, migrations `20261125100000_sales_crm_module` and `20261125100100_crm_lead_client_uuid`: 22 `crm_*` tables plus CHECK
constraints and partial unique indexes that back the rules above (positive sale amounts, a lost lead has a reason, a won lead has
value / date / customer, one primary contact, commission total = commission + bonus, a meeting cannot end before it starts, one target
per person per period, …).

Field tracking adds migration `20261126100000_crm_field_tracking`: 8 new tables only, with CHECK constraints and one-open-duty /
one-open-visit partial unique indexes. No existing table is altered.

## Testing

```bash
npx jest src/sales-crm          # 40 unit tests: commission and escalation rules, time zones, geofence, routes, tracking hours
npx tsc --noEmit -p tsconfig.json
npx eslint src/sales-crm
```

An end-to-end API script (363 checks across leads, duplicates, merge, pipeline, activities, tasks, escalation, sales, payments,
targets, commission lock, all 16 reports and exports, mobile sync, RBAC, tenant isolation and database invariants) and a
headless-browser script that drives the real web and mobile screens (including going offline and back) were run during development
but are not checked in; they use their own test institutes, which a cleanup script removes. Field tracking has its own pair
(147 API checks, 46 browser checks with a simulated phone location). It has **not** been tried on a real phone outdoors.

## Known limits

- The mobile app is a web app, not a store-published native app. The API is ready for one.
- Notifications are an in-app inbox; nothing is sent by SMS, e-mail or push.
- Sales and payments here feed targets and commission; they are not invoices (no tax, no ledger posting).
- Commission is calculated per calendar month from sale dates, not from collections.
