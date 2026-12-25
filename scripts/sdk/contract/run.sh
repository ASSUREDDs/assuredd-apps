#!/usr/bin/env bash
set -euo pipefail

repo="$(cd "$(dirname "$0")/../../.." && pwd)"
stack=(docker compose -f "$repo/scripts/sdk/contract/docker-compose.yml")

if [ -z "${ASSUREDD_API_URL:-}" ]; then
    stop() {
        local result=$?
        [ "$result" -eq 0 ] || "${stack[@]}" logs --tail=50 api || true
        "${stack[@]}" down -v --rmi local --remove-orphans || true
        exit "$result"
    }
    trap stop EXIT

    valhalla="${VALHALLA_URL:-http://localhost:8002}"
    valhalla="${valhalla%/}"
    if curl -fs -m 5 "$valhalla/status" > /dev/null; then export CONTRACT_ROUTES_REQUIRED=1; fi
    from_container="${valhalla/localhost/host.docker.internal}"
    export CONTRACT_VALHALLA_URL="${from_container/127.0.0.1/host.docker.internal}"

    if [ -n "${GEOCODER_URL:-}" ]; then
        from_container="${GEOCODER_URL/localhost/host.docker.internal}"
        export CONTRACT_GEOCODER_URL="${from_container/127.0.0.1/host.docker.internal}"
    fi

    "${stack[@]}" build api
    "${stack[@]}" up -d --wait db
    "${stack[@]}" run --rm --no-deps api node dist/migrate
    "${stack[@]}" up -d --wait api
    export ASSUREDD_API_URL="http://localhost:${CONTRACT_API_PORT:-3551}"
fi

cd "$repo"
pnpm turbo build --filter @app/contracts --output-logs=errors-only
pnpm --filter @app/sdk-core test:contract
