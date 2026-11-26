# Known issues

Things found while working on the ERP that are **not fixed**, written down so they are not forgotten and so nobody is
surprised by them. Each entry says what it is, why it matters, and what needs deciding. Found on `main` / `dev`
(`863c01f`, 2026-11-13). Fixing any of these is a separate piece of work.

## 1. Two routes have no guard: confirm that is intended

Both are in the list of routes with no authenticated user in `src/tenancy/README.md` (36 routes in all; most are logins and
SSO exchanges, which must be open). These two deserve a decision:

**`GET /api/library/auth/me`** (`src/library/auth/lib-auth.controller.ts`)

- It has no guard decorator. It reads the Library token from the query string (`?token=...`), verifies it itself
  (`verifyLibraryToken`) and returns the user. Its comment says "from Bearer token", but it does not read the
  `Authorization` header.
- So the check is real, but a token in a URL ends up in access logs, proxy logs and browser history, which an
  `Authorization` header does not.
- **Decide:** is the query-string token intended (the library front end may rely on it)? If not, move it to the header
  and guard the route like the rest of the Library module.

**`POST /api/transport/tracking/ingest/:vehicleId`** (`src/transport/tracking/tracking-ingest.controller.ts`)

- Open on purpose according to its own comment: GPS units cannot log in, so there is no JWT or permission check, and the
  comment says "a real deployment would use a device-specific token".
- As written, anyone who can reach the server can send a location ping for any numeric `vehicleId`.
- **Decide:** is the open endpoint acceptable for production? If not, it needs a per-device token (or an allow-list at the
  proxy) before it is exposed.

## 2. `tsconfig*.tsbuildinfo` files are tracked in git

`tsconfig.tsbuildinfo`, `tsconfig.build.tsbuildinfo` and `tsconfig.seedcheck.tsbuildinfo` are committed, and `.gitignore`
does not list them. They are TypeScript's incremental-build cache.

- Every `tsc` or `nest build` rewrites them, so a working tree shows changes nobody made on purpose, and they can end up in
  an unrelated commit or collide with a `git stash`.
- A stale cache can make `nest build` believe nothing changed and skip the output: once `dist/` was left empty
  while the build reported success.
- **Decide:** remove them from git (`git rm --cached`) and add `*.tsbuildinfo` to `.gitignore`. Until then, run
  `tsc --incremental false` for checks and `git checkout -- tsconfig*.tsbuildinfo` before committing.

## 3. Two transport dashboard tests fail

`src/transport/dashboard/dashboard.service.spec.ts` (2 tests) fails on `main` and `dev`, so the unit suite always reports
"2 failed". Recorded baseline on `863c01f`: 84 suites, 1115 passed, 2 failed.

- `Transport DashboardService › scopes every query to the caller's institute`
- `Transport DashboardService › sums this month's successful fee payments and shapes recent alerts`

Cause: the service was extended and the spec was not.

- `TypeError: this.prisma.transportDriver.groupBy is not a function`: `dashboard.service.ts` calls `transportDriver.groupBy`
  (line 207), and the spec's mock of Prisma does not provide it.
- The spec's TypeScript does not compile either (`tsc` reports TS2339 at `dashboard.service.spec.ts:59`): it expects
  `summary.fees.collected_this_month`, while the service now returns `collection_in_range` and `payments_in_range`.
- **Decide:** update the spec to the current service. Check first that the numbers the service returns are the intended ones,
  not just what the old test expected.

New work is compared against this baseline: the same 2 failures are expected, and any other failure is new.

## 4. `created_by` can hold a platform reference, not only an ERP user id

Introduced by WP3b (platform tokens). A row written through a platform token stores the token's `sub` in the existing
`created_by` text column: `lms_coaching:<uuid>`, `lms_school:<uuid>` or `erp:<id>`. Rows written by the ERP's own logins keep
their own ids (a number or a uuid, never a colon), so the two cannot be mistaken for each other and nothing needed a migration.

- **Any code that resolves `created_by` to a user** (a join, a lookup by id, a "created by" name in a list, an export, a report)
  **must handle a platform reference before WP3d wires real writes to platform tokens.** Today no route writes one: the only
  platform-token route is the read-only sample endpoint, so no such row exists yet. After WP3d they will, and a lookup that
  assumes an ERP user id will silently find nothing or fail.
- `own` scope (`scopeFilter`) compares `created_by` with the token's `sub` as text. It works for platform-created rows only.
  A row created in the ERP by a legacy user is never `own` for a platform user, and the other way round.
- 13 of the 27 Front Office and Admission tables have `created_by`; the other 14 cannot honour `own` (an `own`-only grant shows
  nothing there). `assigned_to` is an employee id in these tables, not a user reference, so it is not used for `own` either.
  **Decide (WP3d):** whether to add a nullable `created_by_ref` / `assigned_to_ref` column, or keep the text column.

## 5. Module licences (WP3c): the LMS catalogue and the schools' assignments are not ready for `enforce`

`ERP_MODULE_LICENCE` (off, log, enforce) checks every request against the modules an institute has bought (`src/module-licence/README.md`).
Nothing in the LMS enforced modules before, so switching on `enforce` is new for every school. What has to be true first:

- **An institute with no module assigned in the LMS has an empty list and would lose every module.** Run `log` for an agreed window and read the
  `would be refused` line of the 5-minute summary; assign the modules in the LMS until it is empty.
- **`/staff` (erp.hr) and `/student-fees` (erp.fees) are not in the LMS catalogue** (`school_erp_modules`, `seed-erp-modules.ts`), so the ERP does not
  gate them for old-style logins (`UNLISTED_IN_LMS_CATALOGUE` in `module-map.ts`); platform tokens always need them in `mods`. `log` mode counts their
  usage per institute (`not gated (module not in the LMS catalogue)`) so the schools to assign are known. **To do:** add both paths to the LMS catalogue,
  assign them, then delete the two lines. Backlog entry: `eddva-contracts/docs/development-plan.md`, "WP3c follow-up".
- The LMS list is cached 5 minutes per institute; a module bought or removed in the LMS reaches the ERP within that time (and up to 24 hours old copies
  are used while the LMS is down). A 503 `MODULE_CHECK_UNAVAILABLE` means no list could be had at all.
- A new controller must be mapped to a module (or listed as exempt) in `module-map.ts` and `src/module-licence/README.md`; a test fails otherwise, and
  `enforce` refuses an unmapped route.
