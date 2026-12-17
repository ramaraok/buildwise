#!/usr/bin/env bash
# One-command local setup for BuildWise (macOS, Linux, or Windows via WSL / Git Bash).
#
#   ./scripts/setup.sh
#
# - checks Docker and Docker Compose v2
# - creates .env from .env.example if it doesn't exist
# - generates NEXTAUTH_SECRET and BUILDWISE_API_TOKEN if they aren't set
# - asks for the GitHub OAuth app client ID and secret if they aren't set
#   (or reads GITHUB_CLIENT_ID / GITHUB_CLIENT_SECRET from the environment)
# - builds and starts Postgres, migrations and the app, and waits until it is healthy
#
# Safe to re-run: values already in .env are never overwritten.
set -euo pipefail

cd "$(dirname "$0")/.."

bold() { printf '\033[1m%s\033[0m\n' "$*"; }
warn() { printf '\033[33m%s\033[0m\n' "$*" >&2; }
die() { printf '\033[31m%s\033[0m\n' "$*" >&2; exit 1; }

# ---- prerequisites
command -v docker >/dev/null 2>&1 || die "Docker is not installed. Install Docker Desktop: https://docs.docker.com/get-docker/"
docker compose version >/dev/null 2>&1 || die "Docker Compose v2 is required ('docker compose'). Update Docker Desktop."
docker info >/dev/null 2>&1 || die "Docker is installed but not running. Start Docker Desktop and run this again."

# ---- .env helpers
get_env() { # value of KEY in .env, without quotes ("" if missing)
  awk -v k="$1" -F= '$1==k { sub(/^[^=]*=/, ""); gsub(/^"|"$/, ""); print; exit }' .env
}
set_env() { # set KEY=VALUE in .env (replace or append), value passed via the environment
  KEY="$1" VALUE="$2" awk '
    BEGIN { k = ENVIRON["KEY"]; v = ENVIRON["VALUE"]; done = 0 }
    $0 ~ "^" k "=" { print k "=\"" v "\""; done = 1; next }
    { print }
    END { if (!done) print k "=\"" v "\"" }
  ' .env > .env.tmp && mv .env.tmp .env
  chmod 600 .env
}
is_unset() { # empty or still the .env.example placeholder
  case "$1" in "" | your-* | generate-with* | change-in-production*) return 0 ;; *) return 1 ;; esac
}
random_hex() {
  if command -v openssl >/dev/null 2>&1; then openssl rand -hex 32
  else od -An -tx1 -N32 /dev/urandom | tr -d ' \n'; fi
}

# ---- .env
if [ ! -f .env ]; then
  cp .env.example .env
  bold "Created .env from .env.example"
fi
chmod 600 .env

is_unset "$(get_env NEXTAUTH_SECRET)" && { set_env NEXTAUTH_SECRET "$(random_hex)"; echo "Generated NEXTAUTH_SECRET"; }
is_unset "$(get_env BUILDWISE_API_TOKEN)" && { set_env BUILDWISE_API_TOKEN "$(random_hex)"; echo "Generated BUILDWISE_API_TOKEN (for CI reporting)"; }

# A port given in the environment is remembered in .env, so later runs and
# `docker compose` use the same one.
if [ -n "${APP_PORT:-}" ] && [ "$APP_PORT" != "$(get_env APP_PORT)" ]; then set_env APP_PORT "$APP_PORT"; fi
if [ -n "${POSTGRES_PORT:-}" ] && [ "$POSTGRES_PORT" != "$(get_env POSTGRES_PORT)" ]; then set_env POSTGRES_PORT "$POSTGRES_PORT"; fi
APP_PORT="$(get_env APP_PORT)"; APP_PORT="${APP_PORT:-3000}"
URL="http://localhost:${APP_PORT}"
current_url="$(get_env NEXTAUTH_URL)"
case "$current_url" in "" | http://localhost:*) [ "$current_url" = "$URL" ] || set_env NEXTAUTH_URL "$URL" ;; esac

if is_unset "$(get_env GITHUB_CLIENT_ID)" || is_unset "$(get_env GITHUB_CLIENT_SECRET)"; then
  if [ -n "${GITHUB_CLIENT_ID:-}" ] && [ -n "${GITHUB_CLIENT_SECRET:-}" ]; then
    set_env GITHUB_CLIENT_ID "$GITHUB_CLIENT_ID"
    set_env GITHUB_CLIENT_SECRET "$GITHUB_CLIENT_SECRET"
    echo "Took the GitHub OAuth app from the environment"
  elif [ -t 0 ]; then
    bold "Sign-in needs a GitHub OAuth app."
    echo "  Create one at https://github.com/settings/applications/new"
    echo "    Homepage URL:               $URL"
    echo "    Authorization callback URL: $URL/api/auth/callback/github"
    echo "  (Reusing an existing app is fine: its client ID stays the same, and"
    echo "   'Generate a new client secret' gives you a secret for this machine.)"
    read -r -p "GitHub OAuth client ID (Enter to skip for now): " cid
    if [ -n "$cid" ]; then
      read -r -s -p "GitHub OAuth client secret: " csecret; echo
      [ -n "$csecret" ] || die "The client secret is required with a client ID"
      set_env GITHUB_CLIENT_ID "$cid"
      set_env GITHUB_CLIENT_SECRET "$csecret"
    else
      warn "Skipped: the app will start, but sign-in won't work until GITHUB_CLIENT_ID and GITHUB_CLIENT_SECRET are in .env (then re-run this script)."
    fi
  else
    warn "GITHUB_CLIENT_ID / GITHUB_CLIENT_SECRET are not set; sign-in won't work until they are in .env."
  fi
fi

# ---- start
bold "Building and starting BuildWise (the first build takes a few minutes)..."
docker compose up --build -d

printf "Waiting for the app"
for _ in $(seq 1 90); do
  cid="$(docker compose ps -q app)"
  status="$( [ -n "$cid" ] && docker inspect -f '{{.State.Health.Status}}' "$cid" 2>/dev/null || echo starting)"
  [ "$status" = "healthy" ] && break
  if [ "$(docker compose ps -a --format '{{.Service}} {{.State}} {{.ExitCode}}' | awk '$1=="migrate" && $2=="exited" && $3!="0"')" != "" ]; then
    echo; docker compose logs migrate | tail -20; die "Database migrations failed (see above)."
  fi
  printf "."; sleep 2
done
echo
[ "${status:-}" = "healthy" ] || { docker compose logs app | tail -30; die "The app did not become healthy (logs above)."; }

bold "BuildWise is running at $URL"
echo "  Stop:            docker compose down        (add -v to delete the database)"
echo "  Update:          git pull && ./scripts/setup.sh"
echo "  Logs:            docker compose logs -f app"
