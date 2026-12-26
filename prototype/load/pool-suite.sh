#!/bin/sh
# Four app servers on the same 2-CPU database, with fewer connections each.
cd "$(dirname "$0")"; export NGINX=${NGINX:?}
S="ONLINE=5000 STEPS=500,1000,1500,2000,2500"
for r in 1 2; do [ $r = 1 ] && o="10 5 3" || o="3 5 10"; for p in $o; do sh scaled.sh steps pool$p-$r WEB=4 POOL=$p $S; done; done
