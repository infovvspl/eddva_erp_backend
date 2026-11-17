#!/bin/sh
# deploy.sh: deploy one service on the server as containers, without downtime and with automatic rollback (WP7c).
#
#   deploy.sh <lms|erp|platform> <production|dev|staging> <image-tag>
#   deploy.sh <lms|erp|platform> <production|dev|staging> --rollback
#
# One identical copy of this file lives in each backend repo (deploy/deploy.sh); eddva-deploy/scripts/check-ci-copies.sh keeps them
# equal. The GitHub deploy workflows copy it to the server and run it there. It can also be run by hand, and the local harness
# (eddva-deploy/ci/test-deploy.sh) runs it against a local Docker and a local registry.
#
# production and dev (blue/green): the running version ("active colour") keeps serving while the new one is started beside it on the
# other host port. Order: pull, migrate, start the new colour, wait for it to be healthy (HEALTH_TIMEOUT, 180 s), switch the nginx
# upstream (nginx -t first), check through nginx, stop the old colour. Any failure BEFORE the switch leaves the old version serving
# untouched and only removes the new containers; a failure AFTER the switch puts the old upstream back. The old colour is stopped, not
# removed, so "--rollback" brings it back in seconds.
# staging: replaced in place (no nginx): pull, migrate, up, wait; if it is not healthy the previous tag is started again.
#
# "--prepare" (after the tag): only pull the images and run the migrations, then stop. Nothing is started, switched or stopped, so it can
# be done while the old version serves; the real deploy later repeats both steps (instant: images cached, no migration pending).
# LMS_COMPONENTS="api" starts only the API container (default: "api live"), for a server where the live-class process is not wanted.
# Never touches PM2 or any process that is not a container, never deletes a volume, never runs "down -v".
# Settings (environment): REGISTRY, ECR_REPOSITORY (image = $REGISTRY/$ECR_REPOSITORY:<tag>), APP_DIR, NGINX_CONF_DIR,
# NGINX_TEST_CMD, NGINX_RELOAD_CMD, NGINX_VERIFY_URL, UPSTREAM_HOST, HEALTH_TIMEOUT, HEALTH_INTERVAL, SKIP_ECR_LOGIN, AWS_REGION, DOCKER_COMPOSE.
set -eu

usage() {
  echo "usage: deploy.sh <lms|erp|platform> <production|dev|staging> <image-tag | --rollback> [--prepare]" >&2
  exit 2
}
[ $# -eq 3 ] || [ $# -eq 4 ] || usage
SERVICE=$1
ENVIRONMENT=$2
ARG=$3
PREPARE=0
if [ $# -eq 4 ]; then
  [ "$4" = "--prepare" ] && [ "$ARG" != "--rollback" ] || usage
  PREPARE=1
fi

log() { printf '%s deploy[%s/%s]: %s\n' "$(date -u +%H:%M:%S)" "$SERVICE" "$ENVIRONMENT" "$*"; }
die() { log "ABORTED: $*"; exit 1; }

DC=${DOCKER_COMPOSE:-docker compose}
HEALTH_TIMEOUT=${HEALTH_TIMEOUT:-180}
HEALTH_INTERVAL=${HEALTH_INTERVAL:-3}
NGINX_CONF_DIR=${NGINX_CONF_DIR:-/etc/nginx/conf.d}
NGINX_TEST_CMD=${NGINX_TEST_CMD:-sudo nginx -t}
NGINX_RELOAD_CMD=${NGINX_RELOAD_CMD:-sudo systemctl reload nginx}
NGINX_VERIFY_URL=${NGINX_VERIFY_URL:-https://127.0.0.1}
# The address nginx uses to reach the containers' host ports (127.0.0.1 on the server, where nginx runs on the host).
UPSTREAM_HOST=${UPSTREAM_HOST:-127.0.0.1}

# ── Profile: everything that differs between services and environments ─────────────────────────────────────────────────
# COMPONENTS: space separated "name:base-port:alt-port:health-path:upstream:container-base:container-var:port-var"
case "$SERVICE:$ENVIRONMENT" in
  lms:production)
    PROJECT=eddva-lms; SUFFIX=""; NGX=lms.conf; PUBLIC_HOST=api.eddva.in; ENVFILE=.env.production; ENVFILE_VAR=LMS_ENV_FILE
    VOLUME=eddva_lms_uploads; VOLUME_VAR=LMS_UPLOADS_VOLUME; IMAGE_VAR=LMS_IMAGE; MIGRATE_IMAGE_VAR=""; UP_SERVICES="lms-api lms-live"
    COMPONENTS="api:3000:3200:/api/v1/health:lms_api:lms-api:LMS_API_CONTAINER:LMS_API_HOST_PORT live:3010:3210:/live-health:lms_live:lms-live:LMS_LIVE_CONTAINER:LMS_LIVE_HOST_PORT" ;;
  lms:dev)
    PROJECT=eddva-lms-dev; SUFFIX="-dev"; NGX=lms-dev.conf; PUBLIC_HOST=dev-api.eddva.in; ENVFILE=.env.dev; ENVFILE_VAR=LMS_ENV_FILE
    VOLUME=eddva_lms_dev_uploads; VOLUME_VAR=LMS_UPLOADS_VOLUME; IMAGE_VAR=LMS_IMAGE; MIGRATE_IMAGE_VAR=""; UP_SERVICES="lms-api lms-live"
    COMPONENTS="api:3300:3400:/api/v1/health:lms_dev_api:lms-api:LMS_API_CONTAINER:LMS_API_HOST_PORT live:3310:3410:/live-health:lms_dev_live:lms-live:LMS_LIVE_CONTAINER:LMS_LIVE_HOST_PORT" ;;
  erp:production)
    PROJECT=eddva-erp; SUFFIX=""; NGX=erp.conf; PUBLIC_HOST=erp-api.eddva.in; ENVFILE=.env.production; ENVFILE_VAR=ERP_ENV_FILE
    VOLUME=eddva_erp_uploads; VOLUME_VAR=ERP_UPLOADS_VOLUME; IMAGE_VAR=ERP_IMAGE; MIGRATE_IMAGE_VAR=ERP_MIGRATE_IMAGE; UP_SERVICES="erp-api"
    COMPONENTS="api:3020:3220:/:erp_api:erp-api:ERP_API_CONTAINER:ERP_API_HOST_PORT" ;;
  erp:dev)
    PROJECT=eddva-erp-dev; SUFFIX="-dev"; NGX=erp-dev.conf; PUBLIC_HOST=dev-erp.eddva.in; ENVFILE=.env.dev; ENVFILE_VAR=ERP_ENV_FILE
    VOLUME=eddva_erp_dev_uploads; VOLUME_VAR=ERP_UPLOADS_VOLUME; IMAGE_VAR=ERP_IMAGE; MIGRATE_IMAGE_VAR=ERP_MIGRATE_IMAGE; UP_SERVICES="erp-api"
    COMPONENTS="api:3320:3420:/:erp_dev_api:erp-api:ERP_API_CONTAINER:ERP_API_HOST_PORT" ;;
  platform:production)
    PROJECT=eddva-platform; SUFFIX=""; NGX=platform.conf; PUBLIC_HOST=platform.eddva.in; ENVFILE=.env.production; ENVFILE_VAR=PLATFORM_ENV_FILE
    VOLUME=""; VOLUME_VAR=""; IMAGE_VAR=PLATFORM_IMAGE; MIGRATE_IMAGE_VAR=PLATFORM_MIGRATE_IMAGE; UP_SERVICES="platform"
    COMPONENTS="app:3030:3230:/health:platform_api:platform:PLATFORM_CONTAINER:PLATFORM_HOST_PORT" ;;
  lms:staging)
    PROJECT=eddva-lms-staging; SUFFIX="-staging"; IMAGE_VAR=LMS_IMAGE; MIGRATE_IMAGE_VAR=""; UP_SERVICES="lms-api lms-live"
    COMPONENTS="api:3100:-:/api/v1/health:-:lms-api-staging:-:- live:3110:-:/live-health:-:lms-live-staging:-:-" ;;
  erp:staging)
    PROJECT=eddva-erp-staging; SUFFIX="-staging"; IMAGE_VAR=ERP_IMAGE; MIGRATE_IMAGE_VAR=ERP_MIGRATE_IMAGE; UP_SERVICES="erp-api"
    COMPONENTS="api:3120:-:/:-:erp-api-staging:-:-" ;;
  platform:staging)
    PROJECT=eddva-platform-staging; SUFFIX="-staging"; IMAGE_VAR=PLATFORM_IMAGE; MIGRATE_IMAGE_VAR=PLATFORM_MIGRATE_IMAGE; UP_SERVICES="platform"
    COMPONENTS="app:3130:-:/health:-:platform-staging:-:-" ;;
  platform:dev) die "the platform has no dev environment (only production and staging)" ;;
  *) usage ;;
esac

case "$ENVIRONMENT" in
  staging) KIND=staging ;;
  *)       KIND=prod ;;
esac

if [ "$SERVICE" = lms ] && [ -n "${LMS_COMPONENTS:-}" ]; then
  keep_components=""; keep_services=""
  for want in $LMS_COMPONENTS; do
    case "$want" in
      api)  svc_name=lms-api ;;
      live) svc_name=lms-live ;;
      *)    die "LMS_COMPONENTS may only contain api and live (got '$want')" ;;
    esac
    for comp in $COMPONENTS; do
      if [ "${comp%%:*}" = "$want" ]; then keep_components="$keep_components $comp"; fi
    done
    keep_services="$keep_services $svc_name"
  done
  [ -n "$keep_components" ] || die "LMS_COMPONENTS selects nothing"
  COMPONENTS=${keep_components# }; UP_SERVICES=${keep_services# }
fi
APP_DIR=${APP_DIR:-/opt/eddva/$SERVICE$SUFFIX}
COMPOSE_FILE=${COMPOSE_FILE:-$APP_DIR/docker-compose.$KIND.yml}
STATE_FILE=$APP_DIR/.deploy-state
[ -f "$COMPOSE_FILE" ] || die "compose file not found: $COMPOSE_FILE"

field() { printf '%s' "$1" | cut -d: -f"$2"; }
first_component() { printf '%s' "${COMPONENTS%% *}"; }

# ── Lock: one deploy per service and environment at a time ────────────────────────────────────────────────────────────────
LOCK=$APP_DIR/.deploy-lock
mkdir "$LOCK" 2>/dev/null || die "another deploy is running (lock $LOCK). If none is, remove that directory."
cleanup() { rmdir "$LOCK" 2>/dev/null || true; }
trap cleanup EXIT

# ── Docker helpers ────────────────────────────────────────────────────────────────────────────────────────────────────────
# compose <colour|-> <args...>: runs docker compose for one colour's project with every variable the compose file reads.
compose() {
  colour=$1; shift
  (
    if [ "$KIND" = prod ]; then
      project="$PROJECT-$colour"
      [ -z "${VOLUME_VAR:-}" ] || export "$VOLUME_VAR=$VOLUME"
      export "$ENVFILE_VAR=$ENVFILE"
      for comp in $COMPONENTS; do
        cname=$(field "$comp" 6); cvar=$(field "$comp" 7); pvar=$(field "$comp" 8)
        base=$(field "$comp" 2); alt=$(field "$comp" 3)
        if [ "$colour" = blue ]; then port=$base; else port=$alt; fi
        export "$cvar=$cname$SUFFIX-$colour" "$pvar=$port"
      done
    else
      project="$PROJECT"
    fi
    export "$IMAGE_VAR=$IMAGE"
    [ -z "${MIGRATE_IMAGE_VAR:-}" ] || export "$MIGRATE_IMAGE_VAR=$MIGRATE_IMAGE"
    # shellcheck disable=SC2086
    $DC -p "$project" --project-directory "$APP_DIR" -f "$COMPOSE_FILE" "$@"
  )
}

# port_busy <port>: something outside this deploy is already listening there (PM2, for example). Skipped when no tool can tell.
port_busy() {
  if command -v ss >/dev/null 2>&1; then
    ss -ltnH 2>/dev/null | grep -Eq "[:.]$1[[:space:]]"
  elif command -v netstat >/dev/null 2>&1; then
    netstat -an 2>/dev/null | grep -Ei "LISTEN" | grep -Eq "[:.]$1[[:space:]]"
  else
    return 1
  fi
}

container_name() { # <component> <colour>
  if [ "$KIND" = prod ]; then printf '%s%s-%s' "$(field "$1" 6)" "$SUFFIX" "$2"; else field "$1" 6; fi
}
component_port() { # <component> <colour>
  if [ "$KIND" = prod ] && [ "$2" = green ]; then field "$1" 3; else field "$1" 2; fi
}

wait_healthy() { # <colour>: every component container healthy, within HEALTH_TIMEOUT seconds
  colour=$1
  start=$(date +%s)
  log "waiting up to ${HEALTH_TIMEOUT}s for the $colour containers to be healthy"
  while :; do
    all=1
    for comp in $COMPONENTS; do
      name=$(container_name "$comp" "$colour")
      info=$(docker inspect -f '{{.State.Status}}|{{if .State.Health}}{{.State.Health.Status}}{{else}}none{{end}}|{{.RestartCount}}' "$name" 2>/dev/null || echo "missing|none|0")
      status=$(printf '%s' "$info" | cut -d'|' -f1); health=$(printf '%s' "$info" | cut -d'|' -f2); restarts=$(printf '%s' "$info" | cut -d'|' -f3)
      case "$status" in
        exited|dead|missing) log "$name is $status"; return 1 ;;
      esac
      if [ "$restarts" -ge 3 ]; then log "$name keeps restarting ($restarts times)"; return 1; fi
      if [ "$status" = running ] && { [ "$health" = healthy ] || [ "$health" = none ]; }; then
        if curl -fsS -m 5 -o /dev/null "http://127.0.0.1:$(component_port "$comp" "$colour")$(field "$comp" 4)" 2>/dev/null; then continue; fi
      fi
      all=0
    done
    [ "$all" -eq 1 ] && { log "$colour is healthy after $(( $(date +%s) - start ))s"; return 0; }
    [ $(( $(date +%s) - start )) -ge "$HEALTH_TIMEOUT" ] && { log "not healthy after ${HEALTH_TIMEOUT}s"; return 1; }
    sleep "$HEALTH_INTERVAL"
  done
}

show_logs() { # <colour>
  for comp in $COMPONENTS; do
    name=$(container_name "$comp" "$1")
    echo "---- last log lines of $name ----"
    docker logs --tail 40 "$name" 2>&1 || true
  done
}

# ── nginx helpers (production and dev only) ───────────────────────────────────────────────────────────────────────────────
NGX_FILE=$NGINX_CONF_DIR/${NGX:-}
UPSTREAM_RE=$(printf '%s' "$UPSTREAM_HOST" | sed 's/\./\\./g')
upstream_port() { sed -n "s/^upstream[[:space:]]\{1,\}$1[[:space:]]*{[[:space:]]*server[[:space:]]\{1,\}$UPSTREAM_RE:\([0-9]\{1,\}\).*/\1/p" "$NGX_FILE" | head -n 1; }
set_upstream_port() { sed -i "s/^\(upstream[[:space:]]\{1,\}$1[[:space:]]*{[[:space:]]*server[[:space:]]\{1,\}$UPSTREAM_RE:\)[0-9]\{1,\}/\1$2/" "$NGX_FILE"; }

point_nginx_at() { # <colour>: rewrites every upstream of this service to that colour's ports
  for comp in $COMPONENTS; do set_upstream_port "$(field "$comp" 5)" "$(component_port "$comp" "$1")"; done
}

verify_through_nginx() { # the first component, three times in a row, through nginx with the public Host name
  comp=$(first_component)
  ok=0; tries=0
  while [ "$ok" -lt 3 ] && [ "$tries" -lt 15 ]; do
    tries=$((tries + 1))
    if curl -fsSk -m 5 -o /dev/null -H "Host: $PUBLIC_HOST" "$NGINX_VERIFY_URL$(field "$comp" 4)" 2>/dev/null; then ok=$((ok + 1)); else ok=0; sleep 2; fi
  done
  [ "$ok" -ge 3 ]
}

# ── Image and registry ────────────────────────────────────────────────────────────────────────────────────────────────────
registry_login() {
  [ "${SKIP_ECR_LOGIN:-}" = 1 ] && return 0
  command -v aws >/dev/null 2>&1 || die "the AWS CLI is not installed on this server (needed to pull from ECR)"
  aws ecr get-login-password --region "${AWS_REGION:?AWS_REGION is not set}" | docker login --username AWS --password-stdin "${REGISTRY%%/*}" >/dev/null \
    || die "could not log in to ECR (does the server's instance role allow ecr read on this repository?)"
}

read_state() { # sets CURRENT_COLOUR CURRENT_TAG PREVIOUS_COLOUR PREVIOUS_TAG
  CURRENT_COLOUR=""; CURRENT_TAG=""; PREVIOUS_COLOUR=""; PREVIOUS_TAG=""
  # shellcheck disable=SC1090
  if [ -f "$STATE_FILE" ]; then . "$STATE_FILE"; fi
  return 0
}
write_state() {
  { echo "CURRENT_COLOUR=$1"; echo "CURRENT_TAG=$2"; echo "PREVIOUS_COLOUR=$3"; echo "PREVIOUS_TAG=$4"; } > "$STATE_FILE"
}

run_migrations() { # <colour>
  log "running migrations (image $MIGRATE_IMAGE)"
  compose "$1" --profile tools run --rm migrate || return 1
}

# ── Staging: replace in place ─────────────────────────────────────────────────────────────────────────────────────────────
deploy_staging() {
  read_state
  registry_login
  log "pulling $IMAGE"
  docker pull "$IMAGE" >/dev/null || die "could not pull $IMAGE; nothing was changed"
  [ "$MIGRATE_IMAGE" = "$IMAGE" ] || docker pull "$MIGRATE_IMAGE" >/dev/null || die "could not pull $MIGRATE_IMAGE; nothing was changed"
  run_migrations - || die "migrations failed; the running staging version was not touched"
  if [ "$PREPARE" = 1 ]; then log "PREPARED: images pulled and migrations applied; nothing was started"; return 0; fi
  log "starting the new version in place"
  # shellcheck disable=SC2086
  compose - up -d $UP_SERVICES
  if wait_healthy -; then
    write_state staging "$TAG" "staging" "$CURRENT_TAG"
    log "DEPLOYED $SERVICE staging $TAG"
    return 0
  fi
  show_logs -
  if [ -n "$CURRENT_TAG" ]; then
    log "rolling back to the previous tag $CURRENT_TAG"
    IMAGE=$REGISTRY/$ECR_REPOSITORY:$CURRENT_TAG
    case "$SERVICE" in erp|platform) MIGRATE_IMAGE=$IMAGE-migrate ;; *) MIGRATE_IMAGE=$IMAGE ;; esac
    # shellcheck disable=SC2086
    compose - up -d $UP_SERVICES
    if wait_healthy -; then log "previous version $CURRENT_TAG is back"; else log "WARNING: the previous version did not come up either"; fi
  else
    compose - down --remove-orphans || true
  fi
  die "the new version never became healthy"
}

# ── Production and dev: blue/green ────────────────────────────────────────────────────────────────────────────────────────
deploy_bluegreen() {
  [ -f "$NGX_FILE" ] || die "nginx file not found: $NGX_FILE"
  first=$(first_component)
  active_port=$(upstream_port "$(field "$first" 5)")
  [ -n "$active_port" ] || die "cannot read the upstream port of $(field "$first" 5) in $NGX_FILE"
  base=$(field "$first" 2); alt=$(field "$first" 3)
  if [ "$active_port" = "$base" ]; then ACTIVE=blue; NEW=green
  elif [ "$active_port" = "$alt" ]; then ACTIVE=green; NEW=blue
  else ACTIVE=legacy; NEW=blue; fi
  log "nginx currently sends traffic to port $active_port (active: $ACTIVE); the new version goes to $NEW"
  if [ "$ACTIVE" = legacy ]; then log "NOTE: port $active_port is not one of this service's container ports (a process outside Docker, such as PM2?). It is left running; stop it yourself after this deploy."; fi

  read_state
  registry_login
  log "pulling $IMAGE"
  docker pull "$IMAGE" >/dev/null || die "could not pull $IMAGE; nothing was changed"
  [ "$MIGRATE_IMAGE" = "$IMAGE" ] || docker pull "$MIGRATE_IMAGE" >/dev/null || die "could not pull $MIGRATE_IMAGE; nothing was changed"

  run_migrations "$NEW" || die "migrations failed; the running version was not touched (migrations are expand-only, so it still works)"
  if [ "$PREPARE" = 1 ]; then log "PREPARED: images pulled and migrations applied; nothing was started, switched or stopped"; return 0; fi

  log "clearing any old $NEW containers (volumes are kept) and starting the new version"
  compose "$NEW" down --remove-orphans >/dev/null 2>&1 || true
  # The idle colour held the previous version for --rollback; it is gone now, so the record must not promise it any more.
  if [ -n "$CURRENT_COLOUR" ]; then write_state "$CURRENT_COLOUR" "$CURRENT_TAG" "" ""; fi
  for comp in $COMPONENTS; do
    busy_port=$(component_port "$comp" "$NEW")
    if port_busy "$busy_port"; then
      die "port $busy_port (the $NEW port of $(field "$comp" 1)) is already in use by something that is not part of this deploy (PM2?); nothing was started and the running version was not touched"
    fi
  done
  # shellcheck disable=SC2086
  if ! compose "$NEW" up -d $UP_SERVICES; then
    compose "$NEW" down --remove-orphans >/dev/null 2>&1 || true
    die "the new containers could not be started (is the port free?); the running version was not touched"
  fi

  if ! wait_healthy "$NEW"; then
    show_logs "$NEW"
    compose "$NEW" down --remove-orphans >/dev/null 2>&1 || true
    die "the new version did not become healthy within ${HEALTH_TIMEOUT}s; it was removed and nginx was not touched, so the running version keeps serving"
  fi

  log "switching nginx to $NEW"
  cp "$NGX_FILE" "$NGX_FILE.deploy-bak"
  point_nginx_at "$NEW"
  if ! $NGINX_TEST_CMD; then
    cp "$NGX_FILE.deploy-bak" "$NGX_FILE" && rm -f "$NGX_FILE.deploy-bak"
    compose "$NEW" down --remove-orphans >/dev/null 2>&1 || true
    die "nginx -t failed on the new upstream; the old nginx file was restored and nothing was reloaded"
  fi
  $NGINX_RELOAD_CMD
  if ! verify_through_nginx; then
    log "the new version failed the check through nginx; switching back"
    cp "$NGX_FILE.deploy-bak" "$NGX_FILE" && rm -f "$NGX_FILE.deploy-bak"
    if $NGINX_TEST_CMD; then $NGINX_RELOAD_CMD; else log "WARNING: could not reload the restored nginx file; check nginx by hand"; fi
    compose "$NEW" down --remove-orphans >/dev/null 2>&1 || true
    die "the new version failed the check through nginx and was rolled back"
  fi
  rm -f "$NGX_FILE.deploy-bak"

  if [ "$ACTIVE" != legacy ]; then
    log "stopping the old $ACTIVE containers (kept, not removed, for --rollback)"
    compose "$ACTIVE" stop || log "WARNING: could not stop the old $ACTIVE containers"
  fi
  write_state "$NEW" "$TAG" "$ACTIVE" "$CURRENT_TAG"
  log "DEPLOYED $SERVICE $ENVIRONMENT $TAG on $NEW (port $(component_port "$first" "$NEW"))"
}

rollback_bluegreen() {
  [ -f "$NGX_FILE" ] || die "nginx file not found: $NGX_FILE"
  read_state
  [ -n "$PREVIOUS_COLOUR" ] && [ "$PREVIOUS_COLOUR" != legacy ] || die "there is no previous container version recorded to go back to (state: $STATE_FILE)"
  BACK=$PREVIOUS_COLOUR; NOW=$CURRENT_COLOUR
  log "rolling back from $NOW ($CURRENT_TAG) to $BACK ($PREVIOUS_TAG)"
  IMAGE=$REGISTRY/$ECR_REPOSITORY:$PREVIOUS_TAG
  case "$SERVICE" in erp|platform) MIGRATE_IMAGE=$IMAGE-migrate ;; *) MIGRATE_IMAGE=$IMAGE ;; esac
  compose "$BACK" start || die "the previous containers could not be started (were they removed? then deploy the old tag instead)"
  wait_healthy "$BACK" || { show_logs "$BACK"; compose "$BACK" stop || true; die "the previous version did not become healthy; nothing was switched"; }
  cp "$NGX_FILE" "$NGX_FILE.deploy-bak"
  point_nginx_at "$BACK"
  if ! $NGINX_TEST_CMD; then cp "$NGX_FILE.deploy-bak" "$NGX_FILE" && rm -f "$NGX_FILE.deploy-bak"; compose "$BACK" stop || true; die "nginx -t failed; nothing was switched"; fi
  $NGINX_RELOAD_CMD
  verify_through_nginx || log "WARNING: the check through nginx failed after the rollback; look at nginx now"
  rm -f "$NGX_FILE.deploy-bak"
  [ -z "$NOW" ] || compose "$NOW" stop || true
  write_state "$BACK" "$PREVIOUS_TAG" "$NOW" "$CURRENT_TAG"
  log "ROLLED BACK $SERVICE $ENVIRONMENT to $PREVIOUS_TAG on $BACK. Database migrations were NOT undone (they are expand-only)."
}

# ── Go ────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
if [ "$ARG" = "--rollback" ]; then
  [ "$KIND" = prod ] || die "--rollback applies to production and dev; for staging deploy the previous tag again"
  REGISTRY=${REGISTRY:-unused}; ECR_REPOSITORY=${ECR_REPOSITORY:-unused}
  rollback_bluegreen
  exit 0
fi

TAG=$ARG
: "${REGISTRY:?REGISTRY is not set (the ECR registry host)}"
: "${ECR_REPOSITORY:?ECR_REPOSITORY is not set (for example eddva/lms)}"
case "$TAG" in *[!A-Za-z0-9._-]*|"") die "the image tag '$TAG' has characters that are not allowed" ;; esac
IMAGE=$REGISTRY/$ECR_REPOSITORY:$TAG
case "$SERVICE" in erp|platform) MIGRATE_IMAGE=$IMAGE-migrate ;; *) MIGRATE_IMAGE=$IMAGE ;; esac

if [ "$KIND" = staging ]; then deploy_staging; else deploy_bluegreen; fi
