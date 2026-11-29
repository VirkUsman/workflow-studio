#!/usr/bin/env bash
# Starts disposable Postgres and Redis on random host ports and prints export lines.
# usage: eval "$(scripts/test-infra.sh up)" ; scripts/test-infra.sh down
set -euo pipefail
PG=ws-test-pg; RD=ws-test-redis
case "${1:-}" in
  up)
    docker rm -f $PG $RD >/dev/null 2>&1 || true
    docker run -d --name $PG -e POSTGRES_PASSWORD=postgres -e POSTGRES_DB=workflow -p 127.0.0.1::5432 postgres:16 >/dev/null
    docker run -d --name $RD -p 127.0.0.1::6379 redis:7 >/dev/null
    for i in $(seq 1 60); do docker exec $PG pg_isready -U postgres >/dev/null 2>&1 && break; sleep 1; done
    sleep 2
    pgp=$(docker port $PG 5432/tcp | head -1 | sed 's/.*://')
    rdp=$(docker port $RD 6379/tcp | head -1 | sed 's/.*://')
    echo "export DATABASE_URL=postgres://postgres:postgres@127.0.0.1:$pgp/workflow"
    echo "export REDIS_URL=redis://127.0.0.1:$rdp"
    ;;
  down) docker rm -f $PG $RD >/dev/null 2>&1 || true ;;
  *) echo "usage: $0 up|down" >&2; exit 1 ;;
esac
