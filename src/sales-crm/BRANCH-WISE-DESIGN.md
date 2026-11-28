# Sales CRM: branch-wise retrofit and field tracking (design checklist, before coding)

Status: **the branch-wise retrofit is still a proposal; none of it is built.** On 2026-11-26 the user asked to skip the
branching part for now and build the missing features. Field tracking has since been built **without** branch scoping (see
the README; the tables in section 4 differ from what was built, which also added consents, tracking settings and call events).
When the retrofit is done, `crm_duty_sessions`, `crm_visits`, `crm_location_consents` and `crm_call_events` will need a
`branch_id`; points, photos and sites follow their parents; tracking settings stay institute-wide. These tables are in a
migration of their own, so the columns can be added without touching data.

This note answers section 3 of the branch-wise standard. The retrofit is blocked on the items in section 1.

## 1. Blocked on

| # | Needed | Why | What was checked (2026-11-26) |
| --- | --- | --- | --- |
| 1 | `feature/erp-branch-scope` (backend, frontend) | Module examples to copy (`tr-actor.ts`, routes and DB specs) and the helpers `branchForCreate` / `branchReachOf`, which must not be re-implemented | Not among the backend's remote branches; the helpers appear on no fetched branch |
| 2 | `eddva-contracts` checkout | New `erp.sales_crm.*` keys and role templates. `contract/permission-modules.ts` is generated from it and must not be hand-edited | Not on this machine; GitHub asks for credentials |
| 3 | `eddva-platform` + rehearsal stack | Test layers 3 and 4 (real platform tokens, browser proof) and recipe step 9 | No checkout, no `eddva/*` images |
| 4 | e2e helpers (`logs/erp-branch-lib.cjs`, `logs/tr-branch-e2e.cjs`, `ui-erp-platform-login.cjs`) | To copy for layers 3 and 4 | Not on the pushed branches |
| 5 | Frontend remote access | Recipe step 8 (`platformSession.ts`, `platformNav.ts`) | GitHub asks for credentials |
| 6 | Approval to merge the foundation locally | `platform-auth` is only on `origin/integration/foundation` / `origin/feature/onboarding-v2` (31 / 38 commits ahead of local `main`) | Overlaps local uncommitted work in `package.json`, `package-lock.json`, `schema.prisma`, `app.module.ts` |

The foundation's six migrations contain no destructive statements (searched for DROP, DELETE, UPDATE, TRUNCATE, ALTER COLUMN
and INSERT). They have not been applied or reviewed line by line.

## 2. Decision needed first: how do salespeople sign in?

The standard says a module's old login stays whole-institute, unfiltered, and what it creates has no branch. It also says that
naming a team member from the module's own login table must be refused on a platform sign-in (`ASSIGN_NOT_AVAILABLE`).

In this CRM, salespeople **are** the module's own logins, including on the mobile app, and leads, follow-ups, targets, sales and
commission are all assigned to them. Applied literally:

- A salesperson on the mobile app sees every branch's leads, and what they create has no branch.
- A Centre Head would not see those leads.
- A Centre Head could not assign a lead, set a target or reassign a follow-up.

That would not give real branch segregation. Options:

| Option | What changes | Trade-off |
| --- | --- | --- |
| **A. Bind CRM logins to a branch** (recommended) | Each salesperson profile has an ERP branch; CRM-token requests are filtered to it and new records are filed in it. Logins without a branch keep whole-institute behaviour | Departs from "old login unchanged", so needs the owner's written OK. The CRM has never been released, so no existing user's behaviour changes. Salespeople and the mobile app keep working |
| B. Follow the standard literally | CRM logins stay whole-institute; assignment is refused on platform sign-in | No branch segregation for the people who use the CRM most |
| C. Move salespeople to platform sign-in | Needs platform users to be assignable (not supported yet) and a platform sign-in for the mobile app | The cleanest end state, but depends on work outside this module |

## 3. Existing tables

The CRM currently has its own `crm_branches` table and integer `branch_id` columns. The standard needs `branch_id TEXT` holding
an ERP branch id (`erp_branches.id`), registered in `MODEL_SCOPES`.

All CRM business tables are empty in the dev database (only default stages, sources, categories, settings and one SSO session
exist), and the CRM migrations are uncommitted and unreleased. **Proposal:** rewrite those two unreleased migrations so the
columns are `branch_id TEXT` from the start and `crm_branches` is not created, instead of stacking a second set of columns on top.
This changes the schema of tables in the dev database, so it needs an OK, a `pg_dump -Fc` backup and before/after row counts.
If the migrations have been applied anywhere else, keep them and add new columns instead.

| Table | Kind | Branch handling |
| --- | --- | --- |
| `crm_leads` | Anchor (has `created_by` → `withOwner`) | own `branch_id` |
| `crm_customers` | Anchor (`withOwner`) | own `branch_id`. A branch's duplicate check sees only that branch (see section 5) |
| `crm_sales` | Anchor (`withOwner`) | own `branch_id`, taken from the lead or customer; must match both |
| `crm_salespeople` | Anchor (`withoutOwner`) | own `branch_id` |
| `crm_activities`, `crm_tasks` | Anchor (`created_by` only on tasks) | own `branch_id`: they can exist against a customer, or neither, and drive reports. When linked, it must equal the parent's |
| `crm_targets`, `crm_commissions` | Anchor (`withoutOwner`) | `branch_id` of the salesperson at the time, so history stays with the branch if they move |
| `crm_contacts` | Child of lead or customer | none |
| `crm_lead_history` | Child of lead | none |
| `crm_sale_payments` | Child of sale | none |
| `crm_stages`, `crm_lead_sources`, `crm_lead_categories`, `crm_commission_plans`, `crm_settings` | Institute-wide set-up | none; read by any branch, changed only with scope `all` |
| `crm_dynamic_roles`, `crm_user_dynamic_roles`, `crm_permissions_catalog`, `crm_sso_sessions` | Module sign-in and RBAC | old login only; listed in the routes spec |
| `crm_notifications` | Per-recipient outbox | no branch; a platform user sees none until notifications can address a platform reference (open item) |

**Joins (both sides in the same branch; branch user gets 404, whole-institute caller 422 `BRANCH_MISMATCH`):** lead ↔
salesperson, lead ↔ customer, task or activity ↔ lead / customer, sale ↔ lead / customer / credited salesperson, salesperson ↔
manager (to decide: may a regional manager sit above several branches?), merging two leads.

**Reports and dashboard:** all 16 reports, the dashboard, board, duplicate groups, import, exports and the mobile `home` / `pull` /
`push` must take the scope. `branch-sales` shows only reachable branches.

**Money:** the CRM posts nothing to Accounts. **Numbering:** `LD-` / `SL-` sequences stay institute-wide so numbers are unique.

**Background jobs:** reminders and escalation run across the institute. An escalation must only go to a manager, or the
administrators, entitled to see that branch. The on-demand sweep route is institute-wide (scope `all`).

## 4. New tables for field tracking (all new, so add-only)

| Table | Purpose | Kind |
| --- | --- | --- |
| `crm_duty_sessions` | A salesperson's "on duty" period: consent version, start, stop | Anchor |
| `crm_location_points` | Points recorded during a duty session (live position, route, distance) | Child of duty session |
| `crm_visits` | Check-in / check-out at a lead or customer: time, position, accuracy, distance from site, inside geofence, reason if outside | Anchor (must equal the lead's / customer's branch) |
| `crm_visit_photos` | Photo proof for a visit | Child of visit |
| `crm_sites` | Saved coordinates and allowed radius for a lead or customer | Child of lead / customer |
| `crm_settings` new columns | Default radius, tracking hours, retention days, photo required | Institute-wide |

Proposed new sensitive keys, apart from view / manage: `erp.sales_crm.location.view` (see where people are) and
`erp.sales_crm.location.manage` (geofences and tracking rules). Names to be confirmed in `eddva-contracts`.

What each requested feature can honestly do:

| Feature | In the current web / PWA app | Limit |
| --- | --- | --- |
| GPS check-in / check-out | Yes, including offline | Accuracy varies indoors; a phone's location can be faked |
| Geofence check | Yes, decided by the server from the saved site | Flags a doubtful visit; it cannot prove presence |
| Photo proof | Yes: camera capture, queued when offline | A web page cannot fully prevent choosing an old picture |
| Route history and distance | Only while the app is open on screen | Gaps whenever the phone locks or the app is in the background; distance is then an under-estimate |
| Live location on a map | Only while the app is open on screen | Not continuous. A map tile provider has to be chosen (it receives the viewed map areas) |
| Reliable background tracking | **No** | Needs a native app |
| Automatic call capture | **No** | A web page cannot read calls. iOS does not give apps the call log, and app stores heavily restrict that permission on Android. A cloud-telephony provider (calls placed through their number, results sent back by webhook) is the usual route and needs an account and a budget |

**Privacy rules to agree before building:** tracking only while the salesperson has switched duty on and can see that it is on;
consent recorded with its version; no tracking outside the agreed hours; points deleted after the retention period (the only
automatic deletion in this module, so it needs the owner's written OK under the data rules); access to location and photos
limited by the keys above and logged.

## 5. Open questions

1. Sign-in option A, B or C (section 2)?
2. OK to rewrite the two unreleased CRM migrations (section 3)?
3. Duplicate leads across branches: a branch user must not see another branch's lead. Warn "this number exists in another
   branch" without any details, or stay silent?
4. Map provider, location retention period and tracking hours?
5. Is a native app, or a cloud-telephony account, in scope for background tracking and call capture?
