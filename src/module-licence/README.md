# Module licences (WP3c)

A request may reach a module's route only if the institute has bought that module. Until now only the navigation knew (and showed
everything when the LMS did not answer); this checks every request. Off by default.

Contract: `eddva-contracts` (`modules.yaml`, `CONVENTIONS.md`: "a module that is not in `mods` returns `403 MODULE_NOT_LICENSED` from
every endpoint it owns"). Where this README and the contract differ, the contract wins.

## Switch

| Variable | Default | Meaning |
|---|---|---|
| `ERP_MODULE_LICENCE` | `off` | `off`, `log` or `enforce`. Anything else stops start-up (a typo must never mean "off"). |
| `LMS_BASE_URL`, `INTERNAL_API_KEY` | none | The LMS answer `GET /internal/erp/modules?instituteId=` (already used by the navigation). **`enforce` refuses to start without both.** `log` without them starts, with a warning: old-style logins cannot be checked, platform tokens still are. |

- **off**: nothing is checked or fetched. The ERP behaves as before, and the navigation keeps its own code path.
- **log**: everything is decided and nothing is enforced. What `enforce` would refuse is counted and logged (once a minute per
  institute, module and reason), with a summary every 5 minutes. Use it to prove that no institute would be refused.
- **enforce**: `403 MODULE_NOT_LICENSED`, or `503 MODULE_CHECK_UNAVAILABLE` when the module list cannot be had at all.

## What decides

It is a global **interceptor**, not a guard: a global guard runs before each controller's own guards, so no user is identified yet. An
interceptor runs after all of them (the 13 module logins and the core login) and reads the user the guard verified, the same way the
tenant check does, with no change to any controller. It is registered after the tenant check (`TenancyModule`), so a suspended
institute is told so first.

1. The URL **prefix** picks the module (below). The prefix, not the Nest module that declares the controller, because admission
   controllers are declared in `StudentFeesModule` and `HostelModule`, and every module's dashboard in `DashboardModule`.
2. **Platform token** (`request.platformAccess`, set by `PlatformTokenGuard`): any module of the route must be in the token's `mods`.
   Nothing is fetched. This is on top of the permission check, which already refuses a key whose module is not in `mods`.
3. **Old-style login**: the LMS list of the institute's enabled modules must contain the path the LMS stores for the module
   (`modules.yaml` `legacyPath`, e.g. `/hostel`).
4. A route with no signed-in user (login, SSO, public pages) and a user with no institute are not checked: there is nothing to check.
5. A route that is neither mapped nor exempt is **refused** when enforcing (fails closed). A test reads the real route table so that
   cannot reach a release.

| Prefix | Module | Prefix | Module |
|---|---|---|---|
| `api/front-office` | `erp.front_office` | `api/library` | `erp.library` |
| `api/admission` | `erp.admission` **or** `erp.sales` (platform tokens); old-style logins use `erp.admission` | `api/inventory` | `erp.inventory` |
| `api/sales-purchase` | `erp.procurement` | `api/canteen` | `erp.canteen` |
| `api/accounts` | `erp.accounts` | `api/sports` | `erp.sports` |
| `api/hostel` | `erp.hostel` | `api/alumni` | `erp.alumni` |
| `api/transport` | `erp.transport` | `api/staff` | `erp.hr` |
| `api/student-fees` | `erp.fees` | | |

### Exempt routes (no module)

| Route | Why |
|---|---|
| `/api/auth/*` | core login and profile |
| `/api/dashboard/summary` | cross-module summary of what the signed-in user already reached |
| `/api/users/*` | core ERP users |
| `/api/platform/admin/*` | the Super Admin's read-only admin endpoints (a Super Admin token, not a module user) |
| `/api/platform/sample/departments` | the platform-token sample (its permission key has its own module check) |
| `/audit-logs` | core audit trail |
| `/erp-modules/enabled` | the navigation list itself |
| `/internal/platform/tenants` | service-key endpoint, no end user |
| `/` | health greeting |
| `/api/attendance/*`, `/api/sales-crm/*` | Attendance and Sales CRM are not in the contract (modules.yaml) yet, so the platform cannot license them: each is reachable only through its own module login. Exempt as whole prefixes; move to the prefix rules when the contract lists them |

A test compares this list with the real route table, so a new exempt route needs a decision:

<!-- licence-exempt:start -->
- `POST /api/auth/login` (AuthController)
- `GET /api/auth/me` (AuthController)
- `POST /api/auth/set-password` (ErpSetPasswordController)
- `GET /api/dashboard/summary` (DashboardController)
- `GET /api/erp-modules/enabled` (ErpModulesController)
- `GET /api/platform/admin/tenants` (SuperAdminController)
- `GET /api/platform/admin/whoami` (SuperAdminController)
- `GET /api/platform/sample/departments` (PlatformSampleController)
- `PATCH /api/users/:id/admin-role` (CoreUsersController)
- `GET /api/users` (CoreUsersController)
- `GET /audit-logs` (AuditController)
- `GET /erp-modules/enabled` (ErpModulesController)
- `GET /` (AppController)
- `POST /internal/platform/tenants/:platformTenantId/owner-invite` (ErpOwnerInviteController)
- `POST /internal/platform/tenants/:platformTenantId/staff-from-lms` (StaffFromLmsController)
- `GET /internal/platform/tenants/:platformTenantId` (PlatformTenantsController)
- `POST /internal/platform/tenants` (PlatformTenantsController)
<!-- licence-exempt:end -->

## `erp.hr` (`/staff`) and `erp.fees` (`/student-fees`): not gated for old-style logins

The LMS catalogue (`school_erp_modules`, seeded by `seed-erp-modules.ts`) does not list these two paths. A module that is not in the
catalogue cannot be switched off there, and the LMS answer contains only the modules an institute has enabled, so checking them would
refuse every school. So:

- an **old-style** request for them is allowed, and **counted per institute** (`legacy-unlisted` in the log summary), so the schools
  that use them are known;
- a **platform token** always needs `erp.hr` / `erp.fees` in `mods`.

`UNLISTED_IN_LMS_CATALOGUE` in `module-map.ts` is the list. To gate a module: add its path to the LMS catalogue, assign it to the
schools that use them, check with `ERP_MODULE_LICENCE=log` that no school would be refused, then delete its line there. Backlog:
`eddva-contracts/docs/development-plan.md`, "WP3c follow-up".

## The LMS list: cache and failure rules

One lookup (`LmsModuleCatalogue`) serves the check and the navigation.

- Cached **5 minutes** per institute; concurrent lookups of one institute share one call.
- LMS unreachable: a copy up to **24 hours** old is used, and reported (`answered from an old list` in the summary).
- LMS unreachable and nothing usable cached: **503 `MODULE_CHECK_UNAVAILABLE`**. It never allows by guessing.
- After a failed call the LMS is left alone for 10 seconds, so an outage does not add its timeout (3 s) to every request.
- An answer that is not a list of strings is a **failure**, not "nothing enabled". An empty list is a real answer: nothing is enabled.
- The navigation (`GET /erp-modules/enabled`) keeps its own rule: no list means `null` ("not restricted", show everything), but it reads the
  same cached list when the switch is `log` or `enforce`. With the switch off it is unchanged.

## Rollout

Nothing in the LMS enforces modules today, so turning this on is **new for every school**: an institute with no module assigned in the
LMS has an empty list and would lose every module.

1. `off` (default).
2. `log` for an agreed window. Read the summary: `would be refused` must be empty (assign the modules in the LMS first), and
   `not gated (module not in the LMS catalogue)` lists the schools that use staff and fees.
3. `enforce`. The 503 case is the one to watch: `enforce` starts only with the LMS configured.

Dev ERP (`erp_demo`): `log`, then `enforce`. Production (`erp_db`): `log` until the log shows nothing would be refused.

## Tests

`npx jest --ci src/module-licence src/erp-modules`: the config, the prefix map (against the contract's `modules.yaml` copy), the
cache, every branch of the decision, the interceptor in each mode, the navigation, the real route table (every route mapped or
exempt, the exempt list above, every `@RequirePlatformPermission` key fits its prefix), and an HTTP spec with a fake LMS server and
test controllers on gated prefixes (platform tokens included: no existing controller accepts them until WP3d).
