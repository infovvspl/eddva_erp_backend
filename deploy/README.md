# deploy/ (ERP, WP7a)

Files for running the ERP as containers. The full runbook (deploy, rollback, memory limits, moving a service to its own
instance, staging, the local all-services stack) is in the **`eddva-deploy`** repository: `RUNBOOK.md`.

| File | What it is |
|---|---|
| `docker-compose.prod.yml` | `erp-api` and a one-shot `migrate` (profile `tools`). Images from `ERP_IMAGE` and `ERP_MIGRATE_IMAGE`. No database container. |
| `docker-compose.staging.yml` | The same as a separate project with its own names and port (3120), guarded to staging databases. |
| `staging-guard.sh` | Refuses to start a staging container whose database name does not end in `_staging` or `_test`. |
| `env.production.example`, `env.staging.example` | Variable NAMES only. |
| `deploy.sh` | Blue/green deploy of this service for production, dev and staging, with automatic rollback (WP7c). One identical copy in each backend repo. The GitHub deploy workflows copy it to the server and run it. |

The images come from the repository's `Dockerfile` (new in WP7a): `docker build -t eddva/erp:local .` and
`docker build --target migrate -t eddva/erp-migrate:local .`. CI builds and pushes them in WP7c.

The Dockerfile removes the committed `tsconfig*.tsbuildinfo` files before `nest build`: with `"incremental": true` a stale one
makes the build emit only part of `dist`.

Health check: the ERP has no `/health` route yet, so the container checks `GET /`. Adding one is a backlog item
(`eddva-contracts/docs/development-plan.md`).

## Workflows (WP7c)

`.github/workflows/`: `build-push.yml` (image to ECR on pushes to dev and main; skipped until `ECR_PUSH_ENABLED` is set),
`deploy-staging.yml`, `deploy-dev-env.yml`, `deploy-production.yml` and `_deploy-container.yml` (manual only, **disabled until WP7b**), and the PR checks
(`pr-checks.yml`). What a person must create in AWS and GitHub, and how `deploy.sh` works: the `eddva-deploy` repository, `docs/ci-aws-setup.md` and
`RUNBOOK.md` sections 6 and 11.
