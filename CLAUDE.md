# eddva_erp_backend (ERP): rules for Claude Code

## Stack
- NestJS 11, Prisma 6, PostgreSQL (`DATABASE_URL`), Jest + ts-jest. Node version: to confirm (no Dockerfile here yet; WP3g adds one).
- Test (unit, no database): `npx jest --ci`. Real-database suite, opt-in: `ERP_TEST_DATABASE_URL=<local url, database name ends in _test> npx jest src/tenancy/tenancy.db.spec.ts`.
- Typecheck: `npx tsc -p tsconfig.json --noEmit --incremental false`. Build: `npx tsc -p tsconfig.build.json --incremental false` (`npm run build` is nest build and can skip its output because of the tracked cache, see `docs/known-issues.md`).
- Lint: ESLint runs, but the existing code already has hundreds of errors (mostly prettier and `no-unsafe-*`), so it is not a gate. **Never run `npm run lint`**: it uses `--fix`. If you lint, `npx eslint <your files>` without `--fix`.
- Prisma: `npx prisma validate`, `npx prisma generate`. `prisma migrate deploy` works from an empty database (55 migrations); run it on local Docker databases only.

## Known failing tests (baseline on dev 863c01f)
- 2 tests in `src/transport/dashboard/dashboard.service.spec.ts` fail. Baseline: 84 suites, 1115 passed, 2 failed; any other failure is new. Details and the other known issues: `docs/known-issues.md`.
- Compare the full suite before and after every change.
- **CI:** `.github/workflows/pr-checks.yml` runs the typecheck and the unit tests on every pull request and compares them with `ci/baselines/tsc.json` (1 error, in the same `dashboard.service.spec.ts`: `collected_this_month` is missing from the mocked type) and `ci/baselines/jest.json` (these 2 tests, measured 17 Nov 2026), so a PR is red only for NEW failures. When a known failure is fixed, delete its line from the baseline file in the same PR. Never add a failing test to the baseline to make a PR green.

## Safety
- Base branch is `dev` (created from `main` at 863c01f). Branch `feature/<wp>-<name>` from `dev`, pull first. Never force-push, never push to `main` or `dev`. Do not touch `feat/platform-token` (another developer's branch). **`feat/platform-token` is superseded by WP3b (`src/platform-auth/`) and will not be merged**: it uses the same env names (`PLATFORM_JWKS_URL`, `PLATFORM_ISSUER`), so merging it would switch its behaviour on wherever WP3b is configured.
- **Never touch `erp_demo`, `erp_db` or any RDS database.** Local Docker PostgreSQL only.
- Migrations are hand-written (curated), expand-only: new tables, nullable columns, indexes. `schema.prisma` and the migrations already disagree in 5 statements (2 index renames, `staff_members` foreign key, `library_categories.updated_at` default). Run `npx prisma migrate diff --from-url <migrated local db> --to-schema-datamodel prisma/schema.prisma --script` before and after your migration: it must show the same 5 and nothing new. Do not paste a generated diff in as a migration.
- Do not change existing logins, guards or SSO: the core `JwtStrategy`, and the 13 module auth islands (each sets its own `req.<name>User`), must work exactly as today.
- Tenancy flags are OFF by default: `ERP_TENANT_CHECK` (`off`, `log`, `enforce`), `ERP_PLATFORM_SYNC` (needs `PLATFORM_SERVICE_KEY`). Rollout order: off, then backfill and verify (zero missing), then `log` for an agreed window (zero `WOULD DENY`), then `enforce`. Dev ERP (`erp_demo`): backfill, verify, log, enforce. Production (`erp_db`): stays `log` until WP1d is deployed and `erp-tenants-verify` shows zero missing. Details: `src/tenancy/README.md`.
- Platform tokens (WP3b) are an ADDITIONAL way in, behind `PLATFORM_TOKEN_ENABLED` (`false` by default; needs `PLATFORM_JWKS_URL` + `PLATFORM_ISSUER` when `true`, refuses to start without them; both are ignored with a warning while the flag is off). Off means no change. A route is open to a platform token only if it has `@RequirePlatformPermission(key)`; use `scopeFilter(request, model)` for lists, never a hand-made where. Not wired onto any existing Front Office or Admission controller yet (WP3d). Details: `src/platform-auth/README.md`.
- Module licences (WP3c) are checked by a global interceptor behind `ERP_MODULE_LICENCE` (`off` by default, then `log`, then `enforce`; `enforce` refuses to start without `LMS_BASE_URL` and `INTERNAL_API_KEY`). The URL prefix picks the module; a new controller must be added to `src/module-licence/module-map.ts` (or the exempt list in its README), or a test fails. `erp.hr` and `erp.fees` are not gated for old-style logins until the LMS catalogue lists them. Rollout order and details: `src/module-licence/README.md`, `docs/known-issues.md` entry 5.
- `prisma/backfill/erp-tenants-*.ts` default to dry run (`--apply` writes), print the database host first, and need `--confirm=<database name>` for a non-local database. Never run them against RDS.
- Do not commit `tsconfig*.tsbuildinfo` (tracked, rewritten by tsc). Run `git checkout -- tsconfig*.tsbuildinfo` before committing.

## Multi-tenant rules (must follow)
- Every query on tenant data filters by `instituteId` / `institute_id` (190 tables have one: 21 camelCase, 169 snake_case; 74 are nullable, so legacy rows can have NULL). Use `requireInstituteId()`; a blank institute is refused.
- `erp_tenants` / `erp_branches` are the registry (own ids, nullable `platform_tenant_id`). `branch_id` on the 27 Front Office and Admission tables holds an `ErpBranch.id`, not a platform branch id.
- Never read another product's database. Talk to the LMS through its internal API (`INTERNAL_API_KEY`) or use a platform token.
- Permission keys come from `../eddva-contracts/permissions.yaml`. Never invent one; add it to the contracts first.
- Any data filter derived from permissions (scope, branch, tenant) must have a real-database test, not only mocks. An empty OR must never widen access (Prisma ignores an empty `OR` nested in an `AND` and returns every row: use an explicit empty `in` instead; found in the ERP, WP3b).

## Contracts
- Source of truth: `../eddva-contracts` (sibling checkout): `openapi/platform.v1.yaml`, `token/platform-token.md` (WP3b: `aud` `erp`, grants per branch, `*:all` limited by `mods`), `events/`, `schemas/`.
- `POST /internal/platform/tenants` is documented in `src/tenancy/README.md`; it is not in the contracts repo yet (to confirm whether it should be).

## Working rules
- Propose a plan before editing. Touch only files the task needs; list every existing file you would modify, and why.
- Write or update tests for every change and run them before finishing.
- No secrets in code, logs or tests. New config goes in `.env.example` (names only; this repo has none yet, so document it in the module README).
- Database changes only via migrations, never at boot.
- Never deploy. When all checks are green, push the feature branch (never force, never open a PR, never push to main or dev).
