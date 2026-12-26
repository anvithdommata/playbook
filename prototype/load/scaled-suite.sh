#!/bin/sh
# Every multi-server test, twice, in alternating order. Usage: NGINX=<infra/nginx.conf> sh scaled-suite.sh
cd "$(dirname "$0")"; export NGINX=${NGINX:?}
S="ONLINE=5000 STEPS=500,1000,1500,2000,2500,3000,3500"
sh scaled.sh steps stub-4 WEB=4 STUB=1 $S
for r in 1 2; do
 [ $r = 1 ] && order="1 2 4" || order="4 2 1"
 for w in $order; do sh scaled.sh steps steps-w$w-$r WEB=$w $S; done
 for w in $order; do sh scaled.sh sunday sunday-w$w-$r WEB=$w; done
 sh scaled.sh normal normal-w3-$r WEB=3
 sh scaled.sh waivers waivers-kill-$r WEB=3 KILL=worker KILL_AT=0.7
 sh scaled.sh sockets sockets-$r WEB=3
 sh scaled.sh sunday sunday-kill-web-$r WEB=3 KILL=web KILL_AT=30
 sh scaled.sh sunday sunday-kill-redis-$r WEB=3 KILL=redis KILL_AT=25 RESTART=1
done
sh scaled.sh steps steps-w4-db4 WEB=4 DBCPUS=4 $S
sh scaled.sh waivers waivers-nokill WEB=3
sh scaled.sh sunday sunday-hang-redis WEB=3 KILL=redis KILL_AT=25 RESTART=1 HANG=1
sh scaled.sh sockets sockets-kill-redis WEB=3 KILL=redis KILL_AT=40 RESTART=1
