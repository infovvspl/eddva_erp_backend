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
