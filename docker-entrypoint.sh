#!/bin/sh
# BuildWise container entrypoint.
#   server   (default) apply pending database migrations, then start the web app.
#            Set MIGRATE_ON_START=false when migrations run separately (Job / init container).
#   migrate  apply pending database migrations and exit.
# Anything else is run as a command (e.g. `sh`).
set -e

migrate() {
  if [ -z "$DATABASE_URL" ]; then
    echo "BuildWise: DATABASE_URL is not set" >&2
    exit 1
  fi
  echo "BuildWise: applying database migrations"
  cd /opt/migrate
  # Retries cover the database starting at the same time as the app.
  attempt=1
  until node node_modules/prisma/build/index.js migrate deploy; do
    if [ "$attempt" -ge "${MIGRATE_RETRIES:-10}" ]; then
      echo "BuildWise: migrations failed after $attempt attempts" >&2
      exit 1
    fi
    echo "BuildWise: database not ready or migration failed; retrying in 5s ($attempt/${MIGRATE_RETRIES:-10})" >&2
    attempt=$((attempt + 1))
    sleep 5
  done
  cd /app
}

case "${1:-server}" in
  migrate)
    migrate
    ;;
  server)
    if [ "${MIGRATE_ON_START:-true}" = "true" ]; then migrate; fi
    exec node /app/server.js
    ;;
  *)
    exec "$@"
    ;;
esac
