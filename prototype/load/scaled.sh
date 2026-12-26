#!/bin/sh
# Several servers behind the load balancer. Usage: sh scaled.sh <test> <label> [KEY=value ...]
export MSYS_NO_PATHCONV=1
cd "$(dirname "$0")"; mkdir -p results/scaled; t=$1 l=$2; shift 2
NGINX=${NGINX:?path to infra/nginx.conf}
env IMAGE=playbook:scaled DB=postgres SEED=pbseed-shared REDIS=1 WEB=2 WORKERS=2 NGINX="$NGINX" \
  OUT="$(cygpath -m "$PWD" 2>/dev/null || pwd)/results/scaled" SHARED="$(cat results/shared-ids.txt)" "$@" node run.mjs $t $l > results/scaled/$l.log 2>&1 || echo "PROBLEM $l"
echo "done $l $(date +%H:%M)"
