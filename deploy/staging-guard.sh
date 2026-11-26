#!/bin/sh
# Staging guard. Runs as the entrypoint of every STAGING container (after tini), then starts the real command.
#
# It refuses to start the container unless every database named by GUARDED_DB_URLS (a space-separated list of environment
# variable names, each holding a postgres URL) ends in _staging or _test. That makes it impossible to point a staging container
# at a live database (eddva_coaching, eddva_school, erp_db, platform_db, ...) by a mistake in the env file.
#
# The same file is kept, byte for byte, in the deploy/ folder of eddva_backend, eddva_erp_backend and eddva-platform
# (eddva-deploy/scripts/check-guard-copies.sh compares them). It prints names and hosts, never a password.
set -eu

for var in ${GUARDED_DB_URLS:-}; do
  eval "url=\${$var:-}"
  if [ -z "$url" ]; then
    echo "staging-guard: $var is not set; refusing to start." >&2
    exit 1
  fi
  rest="${url#*://}"        # drop the scheme
  rest="${rest#*@}"         # drop user:password@
  hostport="${rest%%/*}"
  path="${rest#*/}"
  db="${path%%\?*}"         # database name, without ?options
  host="${hostport%%:*}"
  case "$db" in
    *_staging|*_test) : ;;
    *)
      echo "staging-guard: $var points at database '$db' on '$host'. A staging container may only use a database whose name ends in _staging or _test. Refusing to start." >&2
      exit 1
      ;;
  esac
  echo "staging-guard: $var -> '$db' on '$host' (ok)"
done

exec "$@"
