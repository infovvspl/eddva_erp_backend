# Platform tokens (WP3b)

An additional way into the ERP: a short-lived RS256 token issued by the platform (`eddva-platform`), checked here against the
platform's public keys. It sits **beside** the existing logins (the core JWT and the 13 module auth islands), which are not
changed. The token format and the permission rules are defined in `eddva-contracts` (`token/platform-token.md`,
`permissions.yaml`, `modules.yaml`); where this README and the contract differ, the contract wins.

> **`feat/platform-token` is superseded and will not be merged.** That older branch uses the same environment names
> (`PLATFORM_JWKS_URL`, `PLATFORM_ISSUER`) with a different meaning (it maps tokens to legacy roles). If it were ever merged,
> configuring these two variables for this module would also switch ITS behaviour on. Do not merge it; take nothing from it
> except what was already reused here (JWKS with cache and cooldown, the RS256/HS256 split, refusing a half-configured start).

## Off by default

| Variable | Default | Meaning |
|---|---|---|
| `PLATFORM_TOKEN_ENABLED` | `false` | Switches the whole mechanism on. Anything but `true`/`false` stops start-up. |
| `PLATFORM_JWKS_URL` | none | Where the platform publishes its keys. Required when enabled; must be `https` (plain `http` only for `localhost`, `127.0.0.1`, `::1`). |
| `PLATFORM_ISSUER` | none | The exact `iss` of the platform's tokens. Required when enabled. |

- **Flag off:** `PLATFORM_JWKS_URL` / `PLATFORM_ISSUER` are ignored (one warning at start-up if they are set, even if they are
  invalid), nothing is fetched or verified, every existing route behaves as before, and the one new route
  (`GET /api/platform/sample/departments`) answers 404. The only other change is two empty things in the app module.
- **Flag on:** a missing or invalid value stops the application at start-up. No migration is involved either way.

## What is here

| File | Role |
|---|---|
| `platform-auth.config.ts` | The three variables above and their rules. |
| `platform-token.verifier.ts` | RS256 only, via `jose`'s remote key set (cached 10 min, refetch on an unknown `kid` at most once a minute, 5 s timeout). Checks `iss`, `aud = erp`, `exp`/`iat` with 60 s skew, `ver = 1`, and the shape of `sub`, `tid`, `mods`, `grants`. A token that is wrong is a 401; keys that cannot be fetched at all are a 503 (`PLATFORM_UNAVAILABLE`). |
| `platform-tenant.resolver.ts` | `tid` to `erp_tenants.platform_tenant_id`, and platform branch ids to `erp_branches.platform_branch_id`; cached per tenant for 60 s (unknown tenants too). |
| `platform-token.guard.ts` | The guard: token, tenant and status, permission, branch, closed-branch rule. Sets `request.platformUser` and `request.platformAccess`. |
| `require-platform-permission.ts` | `@RequirePlatformPermission(key, { scope?, branchFrom?, anyBranch? })`. |
| `authorize.ts` | The contract's `authorize()` and `visibleRecords()`; proven against `contract/authorize-vectors.json`. |
| `scope-filter.ts`, `model-scope.ts` | `scopeFilter(request, model)`: a Prisma `where` from the caller's grants, for the 27 Front Office and Admission tables. |
| `branch-write-gate.ts` | Refuses writes into a CLOSED branch (status read fresh from the database). |
| `platform-or-legacy.guard.ts` | `PlatformOrLegacyGuard(...legacyGuards)`: one guard that accepts either kind of token. |
| `sample.controller.ts` | `GET /api/platform/sample/departments`, guarded by `erp.sample.view` (module `erp.front_office`). |
| `contract/` | Copies of what the contract provides (permission key to module table, the golden vectors) and `CONTRACTS_VERSION`, the contracts commit they came from. Refresh with `node scripts/sync-contract-files.cjs`. |

## What the guard decides, in order (every refusal is final)

1. Flag off: 404.
2. No bearer token, or an invalid one (bad signature, wrong issuer, wrong audience, expired, unknown `kid`, unknown `ver`, any
   algorithm other than RS256): **401 `UNAUTHENTICATED`**. Keys unreachable: **503 `PLATFORM_UNAVAILABLE`**.
3. `tid` not in `erp_tenants`: **403 `TENANT_NOT_REGISTERED`**; `SUSPENDED`: **403 `TENANT_SUSPENDED`**; `ACTIVE` and `TRIAL` are
   fine. Registry unreadable: **503 `TENANT_CHECK_UNAVAILABLE`**. The institute is taken from the registry, never from the token.
4. Route without `@RequirePlatformPermission`: **403 `PERMISSION_DENIED`**. A platform token reaches only routes that asked for it.
5. The key's module is not in `mods` (also for `*:all`, which is always limited by `mods`): **403 `MODULE_NOT_LICENSED`**. No grant
   gives the key at the needed scope: **403 `PERMISSION_DENIED`**.
6. The request names a branch the ERP has no record of (and the grant covers it): **404 `NOT_FOUND`**. Authorization comes first,
   so a user with no grant there gets 403 and learns nothing.
7. A write (anything but GET/HEAD/OPTIONS) naming a CLOSED branch: **422 `BRANCH_CLOSED`**. Reads are always allowed.

Grants are **never flattened**: a Sales Executive in branch A who is also a Branch Admin in branch B has `own` in A and `all`
in B, and nothing in A is promoted by what they hold in B.

Three ways to name where a request lands, set on the decorator:

- `branchFrom: { param | query | body: '<name>' }`: the request names one branch (a PLATFORM branch id). Needs the key in a grant
  for that branch or for `"*"`. A value that is not a single string is a 400, never ignored.
- `anyBranch: true`: a **list** route. The user needs the key in at least one grant; the handler then narrows rows with
  `scopeFilter`. Use this for collections.
- neither: a **tenant-level** action (no branch). Needs a grant for `"*"`.

`team` is reserved: an entry with that scope is ignored everywhere (it grants nothing, not even as `own` or `branch`).

## scopeFilter

```ts
const rows = await prisma.frontOfficeVisitor.findMany({ where: scopeFilter(request, 'FrontOfficeVisitor') });
```

One clause per grant, OR-ed, inside the institute from the registry: `own` is the grant's branches AND `created_by` equal to the
caller; `branch` is the grant's branches (`"*"` is every row that has a branch); `all` with `"*"` is the whole institute,
branchless rows included (the only way to reach them), `all` with listed branches is the same as `branch`. Platform branch ids are
translated to the ERP's own ids; one the ERP does not know matches nothing. A table with no owner column (14 of the 27) cannot
honour `own`, so an `own`-only grant shows nothing there. A test compares the layout table with the Prisma schema.

## Where the platform user is stored

In the existing `created_by` text column, as the token's `sub` (`lms_coaching:<uuid>` ...). No migration, no new table. See
`docs/known-issues.md` entry 4: any code that resolves `created_by` to a user must handle a platform reference before WP3d.

## Composite guard and what WP3b does NOT do

`PlatformOrLegacyGuard(JwtGuard, ViewOnlyGuard, PermissionsGuard)` picks one path from the token's `alg` and that path's verdict is
final: RS256 goes to the platform guard only; HS256/384/512 go to the legacy guards only; anything else (`none`, `RS512`, a
malformed header) is a 401 that reaches neither. A bad RS256 token never reaches the legacy guards, and a bad HS256 token never
reaches the platform verifier, so a shared secret cannot make a platform identity and a platform key cannot make a legacy one.

**It is not wired onto any existing Front Office or Admission controller in WP3b.** Those controllers' services take only an
institute id, have no branch filter, and use their own role tables; opening them to platform tokens means changing those
services, which is WP3d. WP3b builds and tests the mechanism (guard, filter, composite, closed-branch rule) on test controllers
and one sample endpoint, so WP3d only has to wire it.

To wire a controller later: replace `@UseGuards(A, B, C)` with `@UseGuards(PlatformOrLegacyGuard(A, B, C))`, add
`@RequirePlatformPermission('<key from permissions.yaml>', ...)` to each route that should accept platform tokens, read
`request.platformAccess` and use `scopeFilter` in place of the institute-only filter on those routes. Routes without the decorator
stay closed to platform tokens.

## Tests

`npx jest --ci src/platform-auth` (no database). The verifier tests run against a real local HTTP key server with freshly generated
keys. The contract's `authorize-vectors.json` (28 authorize cases, 13 list cases) runs against both `authorize` and `scopeFilter`.
Opt-in against a real local PostgreSQL (name ends in `_test`): `ERP_TEST_DATABASE_URL=<url> npx jest --runInBand src/platform-auth/scope-filter.db.spec.ts` runs `scopeFilter` through Prisma, including every contract list vector. It exists because Prisma ignores an empty `OR` nested in an `AND` (so "no grants" would have returned the whole institute), which only the real query engine shows. Use `--runInBand` when it shares a database with `src/tenancy/tenancy.db.spec.ts`.

A local end-to-end with a real token from `eddva-platform` is described in the WP3b report (it needs two scratch databases and is
not part of the unit suite).
