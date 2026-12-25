#!/bin/sh
# Starts Resolve. The first run also creates the passwords it needs, in self-host/.env.
set -eu
cd "$(dirname "$0")"
command -v docker >/dev/null || { echo "Install Docker first: https://docs.docker.com/get-docker/" >&2; exit 1; }
secret() { od -An -N"$1" -tx1 /dev/urandom | tr -d ' \n'; }
if [ ! -f .env ]; then
  umask 077
  cat > .env <<EOF
RESOLVE_DB_PASSWORD=$(secret 24)
RELAY_DB_PASSWORD=$(secret 24)
RELAY_API_KEY=$(secret 32)
RESOLVE_SETUP_CODE=$(secret 6)
EOF
fi
docker compose up -d --build --wait
. ./.env
echo
echo "Resolve is running at http://localhost:${RESOLVE_PORT:-8090}"
echo "First time? Use this setup code: $RESOLVE_SETUP_CODE"
