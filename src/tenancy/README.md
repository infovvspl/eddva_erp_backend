# Tenancy (WP3a)

The ERP's own registry of institutes and branches, an optional check that only registered, active institutes may use the
ERP, and the internal endpoint that fills the registry. **Everything is off unless you switch it on.** With the defaults the
only visible change to the ERP is two empty tables and a nullable `branch_id` column on 27 Front Office and Admission tables.
Nothing about ERP logins, guards or SSO changes: no existing auth code was touched.

## What was added

| Piece | Where |
| --- | --- |
| `erp_tenants`, `erp_branches` (own ids; `platform_tenant_id` and `platform_branch_id` are nullable and unique) | migration `20261114000000_erp_tenancy_tables` |
| nullable `branch_id` + index `(institute_id, branch_id)` on the 27 Front Office / Admission tables that have an `institute_id` | migration `20261114000100_front_office_admission_branch_id` |
| the tenant check (an interceptor) | `tenant-check.interceptor.ts`, `tenant-registry.service.ts` |
| `POST /internal/platform/tenants` (upsert a tenant and its branches) | `platform-tenants.*`, `platform-service-key.guard.ts` |
| backfill and verify scripts | `prisma/backfill/erp-tenants-backfill.ts`, `erp-tenants-verify.ts` |

Why `ErpTenant` has its **own id** and not the platform tenant id: every institute that exists today has an `institute_id` and
no platform tenant, so the platform id cannot be the key. A school that joins the platform later gets `platform_tenant_id`
set, one column update; nothing else is rewritten. `institute_id` is the same string the other 190 columns already use. No
foreign keys are added from those tables (not expand-only, and legacy rows have NULLs).

## Settings (all off by default)

| Setting | Values | What it does |
| --- | --- | --- |
| `ERP_TENANT_CHECK` | `off` (default), `log`, `enforce` | off: nothing runs, no queries. log: looks every authenticated institute up, never blocks, logs and counts what *would* be refused. enforce: refuses. |
| `ERP_PLATFORM_SYNC` | `false` (default), `true` | whether `POST /internal/platform/tenants` exists. When false it answers 404. |
| `PLATFORM_SERVICE_KEY` | a secret of 24+ characters | what that endpoint wants in the `x-service-key` header. Required when `ERP_PLATFORM_SYNC=true`. Deliberately not `INTERNAL_API_KEY` (that is the ERP's key *to* the LMS). |

A value that is set but not understood (`ERP_TENANT_CHECK=enforced`) stops the application at start-up, so a typo can never
quietly turn the check off. There is no `.env.example` in this repo yet (WP3g adds one); these three are documented here.

## The tenant check

An authenticated request is allowed only if its institute is in `erp_tenants` and **not SUSPENDED** (`ACTIVE` and `TRIAL`
are both fine, like the platform, which issues tokens to both). Answers are cached for 60 seconds per institute (found or
not found). If the registry cannot be read and nothing is cached, `enforce` answers **503** (it fails closed); a database
error is never remembered.

It is one interceptor, not an edit of `requireInstituteId` (291 synchronous call sites in 68 files). Interceptors run after
every guard, so it sees the user the guard verified: `request.user` (core guard) or the property of whichever of the 13 module
auth islands authenticated the request (`frontOfficeUser`, `admissionUser`, `libUser`, ...). A test scans the guards so a
new module that does not follow that convention fails the build instead of being skipped silently.

### What it skips, on purpose

A request with **no authenticated user** is skipped in every mode and costs no query: nobody is logged in yet, so there is no
institute to check, and it must stay that way or nobody could log in. These are the routes that have no guard at all (read
from the real route table; a test fails when this list and the code disagree, so a new public route needs a decision):

<!-- open-routes:start -->
- `POST /api/accounts/auth/login` (AccountsAuthController)
- `GET /api/accounts/auth/sso` (AccountsAuthController)
- `POST /api/admission/auth/login` (AdmissionAuthController)
- `GET /api/admission/auth/sso` (AdmissionAuthController)
- `POST /api/admission/parent/auth/login` (ParentPortalController)
- `POST /api/admission/public/fees/:applicationId/create-order` (PublicPaymentController)
- `GET /api/admission/public/fees/:applicationId/summary` (PublicPaymentController)
- `POST /api/admission/public/fees/:applicationId/verify` (PublicPaymentController)
- `POST /api/alumni/auth/login` (AlumniAuthController)
- `GET /api/alumni/auth/sso` (AlumniAuthController)
- `GET /api/alumni/public/directory` (PublicDirectoryController)
- `POST /api/attendance/auth/login` (AttendanceAuthController)
- `GET /api/attendance/auth/sso` (AttendanceAuthController)
- `POST /api/auth/login` (AuthController)
- `POST /api/auth/set-password` (ErpSetPasswordController)
- `POST /api/canteen/auth/login` (CanteenAuthController)
- `GET /api/canteen/auth/sso` (CanteenAuthController)
- `POST /api/front-office/auth/login` (FrontOfficeAuthController)
- `GET /api/front-office/auth/sso` (FrontOfficeAuthController)
- `POST /api/front-office/kiosk/appointments/:id/check-in` (KioskController)
- `GET /api/front-office/kiosk/appointments/:id` (KioskController)
- `POST /api/hostel/auth/login` (HostelAuthController)
- `GET /api/hostel/auth/sso` (HostelAuthController)
- `POST /api/inventory/auth/login` (InventoryAuthController)
- `GET /api/inventory/auth/sso` (InventoryAuthController)
- `POST /api/library/auth/login` (LibAuthController)
- `GET /api/library/auth/me` (LibAuthController)
- `GET /api/library/auth/sso` (LibAuthController)
- `POST /api/sales-crm/auth/login` (CrmAuthController)
- `GET /api/sales-crm/auth/sso` (CrmAuthController)
- `POST /api/sales-crm/telephony/webhook` (TelephonyWebhookController)
- `POST /api/sales-purchase/auth/login` (SalesPurchaseAuthController)
- `GET /api/sales-purchase/auth/sso` (SalesPurchaseAuthController)
- `POST /api/sports/auth/login` (SportsAuthController)
- `GET /api/sports/auth/sso` (SportsAuthController)
- `POST /api/staff/auth/login` (StaffAuthController)
- `GET /api/staff/auth/sso` (StaffAuthController)
- `GET /api/staff/auth/teacher-sso` (StaffAuthController)
- `GET /api/student-fees/auth/sso` (StudentFeesAuthController)
- `POST /api/transport/auth/login` (TransportAuthController)
- `GET /api/transport/auth/sso` (TransportAuthController)
- `POST /api/transport/tracking/ingest/:vehicleId` (TrackingIngestController)
- `GET /` (AppController)
<!-- open-routes:end -->

Three more things are skipped, for the same reason or because another rule already covers them:

- `POST /internal/platform/tenants` has a guard (the service key) but no *user*, so it is skipped too. It is the way tenants
  get *into* the registry, so it must not depend on the registry.
- An authenticated user who has **no institute at all** (a global account) is skipped; the services refuse such a user with
  `requireInstituteId`, exactly as today. In `log` mode these are counted ("authenticated requests without an institute"),
  which is also how a module whose guard the check cannot see would show up.
- Public pages are skipped even when a stale token is sent along, because the institute is only ever read from a
  guard-verified user, never from the body, the query string or a header.

## Rollout

### Production ERP (`erp_db`): `log` until WP1d is deployed and verified, then `enforce`

`erp_db` starts **empty**, so there is nothing to backfill and no legacy school to lock out. What fills it is
`POST /internal/platform/tenants`, and **nothing calls that endpoint automatically yet**: `eddva-platform` only publishes
events to Redis. Delivering tenant changes to the ERP is **WP1d** (see `docs/development-plan.md` in eddva-contracts). Until
WP1d exists, `enforce` would refuse every tenant that was not registered by hand, and a tenant must be registered *before*
its first login.

So, in production:

1. Run `ERP_TENANT_CHECK=log` (not `enforce`) until WP1d is deployed. In `log` mode nothing is ever blocked, and the log shows
   which institutes are not registered yet.
2. When WP1d is deployed, run `npx ts-node prisma/backfill/erp-tenants-verify.ts` on the production database (it only
   reads; the database is not local, so it needs `--confirm=<database name>` and prints the host first). It must show
   **zero missing** (exit code 0).
3. **Only then** set `ERP_TENANT_CHECK=enforce`. Rollback is changing the variable and restarting.

Production settings meanwhile: `ERP_TENANT_CHECK=log`, `ERP_PLATFORM_SYNC=true` (so the endpoint exists for WP1d and for the
WP6 setup script, which keeps calling it directly as a fallback), `PLATFORM_SERVICE_KEY=<24+ characters>`.

### Dev ERP (`erp_demo`): backfill, verify, log mode, then enforce

The dev ERP already has data for schools, so it must be backfilled first. Run these **from a checkout, against the dev
database, after a backup** (see "Scripts" for the safety rules):

1. Migrate: `npx prisma migrate deploy` (additive; two new tables and 27 nullable columns).
2. **Dry run** the backfill and read the list. Demo or orphan institute ids will be in it; decide about them now.
   `npx ts-node prisma/backfill/erp-tenants-backfill.ts`
3. Apply: `... erp-tenants-backfill.ts --apply`. Run it twice: the second run must say "Nothing to do".
4. **Verify, zero missing:** `npx ts-node prisma/backfill/erp-tenants-verify.ts` must exit 0. Optionally add
   `--lms-list=institutes.txt` (ids exported from the LMS, one per line) to see ERP data the LMS does not know and LMS
   institutes with no registry row.
5. **Log mode:** set `ERP_TENANT_CHECK=log` and leave it on real use for an agreed window (suggested: 7 days). Every request that
   would be refused is logged as `tenant check WOULD DENY: institute "..." is not-registered (GET /route)` (at most once a
   minute per institute) and summarised every 5 minutes. The window ends with **zero** such lines.
6. Only then set `ERP_TENANT_CHECK=enforce`. Rollback is changing the variable and restarting; the tables can stay.

Why the table scan alone is not enough: a school that logged in but never created a row has no data to scan. Step 5 is what
catches it. A school that is added to the LMS **after** the backfill needs a registry row before its first ERP use under
`enforce`: register it through the endpoint, or re-run the (idempotent) backfill.

## `POST /internal/platform/tenants`

Header `x-service-key: <PLATFORM_SERVICE_KEY>`. Off (404) unless `ERP_PLATFORM_SYNC=true`. Body (the platform's
`tenant.provisioned` event plus the ERP institute id, which is the value of the tenant's `ERP` link):

```json
{
  "platformTenantId": "0b8e7a52-61d4-4c0f-8a3e-2f6d9c1b4e77",
  "instituteId": "edunet",
  "slug": "edunet",
  "name": "EduNet",
  "edition": "COACHING",
  "status": "TRIAL",
  "branches": [{ "platformBranchId": "a3f5c9d2-7e14-4b86-90ac-1d2e3f4a5b6c", "name": "Main branch", "code": "MAIN" }]
}
```

Idempotent: the same body twice changes nothing (`"changed": false`). A tenant is found by platform id, else by institute id;
an institute that exists without a platform tenant (a backfilled school) is **linked**, one already linked to a different
platform tenant is a 409. The institute id of a platform tenant and a slug never change (409). Branches are never deleted, a
branch missing from the body is left alone, and a CLOSED branch never reopens (409). All in one transaction.

## Scripts

Both live in `prisma/backfill/` and share the same rules (`cli-safety.ts`):

- They print `Database: <host>:<port>/<name>` **before** anything connects.
- A database that is **not local** is refused unless `--confirm=<that database's exact name>` is given.
- The backfill is a **dry run by default**; it writes only with `--apply`. Verify never writes.
- The backfill only adds rows (`INSERT ... ON CONFLICT DO NOTHING`), never changes or deletes one.
- The columns are discovered from `information_schema` every run (every `institute_id` / `instituteId` column, 190 today), so a
  table added later is covered without anyone updating a list.

They are never run against RDS by whoever wrote them; the rules are there so nobody does it by accident.

## Migrations and drift

The two migrations are hand-written (curated from Prisma's own diff) and expand-only: new enums and tables, then
`ADD COLUMN ... NULL` (a metadata-only change in PostgreSQL, no table rewrite) and plain indexes. Nothing runs at boot.

The migrations and `schema.prisma` already disagreed in **5 places** before WP3a (an index rename in `fee_structures_classwise`
and in `staff_salary_structures`, a foreign key on `staff_members.department_id`, and `library_categories.updated_at` has a
default in the database that the schema does not). WP3a leaves them alone. `prisma migrate diff` shows exactly these 5 statements
before and after, on an upgraded database and on one built from empty, and nothing new. A catch-up migration for them is a
separate piece of work.

## For WP3b and later

- `branch_id` holds an **`ErpBranch.id`**, not a platform branch id. The platform token's branch ids are platform ids, so
  WP3b's scope filter must translate them through `erp_branches.platform_branch_id` (a small per-tenant map, cached).
- `feat/platform-token` (Sangram) is untouched and not depended on. It also accepts RS256 platform tokens and creates
  ERP users from the platform side; it does not write `erp_tenants`. Reconcile in WP3b: that branch's institute upsert should
  also upsert the registry.
- The service-key guard here is minimal; WP3b may replace it with platform-token verification.

## Tests

Unit tests (`npm test`) cover the config, the registry cache, the interceptor in all three modes for every auth island, the
skipped routes, the endpoint (service and HTTP), the CLI safety rules and the coverage logic. A test fails if this README's
list of unguarded routes differs from the real route table. One more suite runs only when
`ERP_TEST_DATABASE_URL` points at a **local** database whose name ends in `_test` (it runs the migrations' tables, the
scripts as real processes, and the endpoint and interceptor against the real database):

```
createdb erp_wp3a_test; DATABASE_URL=<that url> npx prisma migrate deploy
ERP_TEST_DATABASE_URL=<that url> npx jest src/tenancy/tenancy.db.spec.ts
```
