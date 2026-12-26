#!/bin/sh
# Alternates versions so background activity on the PC affects each one equally. Results: results/three-way/
export MSYS_NO_PATHCONV=1
cd "$(dirname "$0")"; mkdir -p results/three-way; export OUT="$PWD/results/three-way"
run(){ # version test round
 case $1 in
  old) set -- "$@" "IMAGE=playbook:baseline";;
  pg) set -- "$@" "IMAGE=playbook:postgres DB=postgres";;
  opt) set -- "$@" "IMAGE=playbook:optimized DB=postgres SEED=pbseed-pgopt";;
 esac
 env $4 LOGINS=30 STEPS=$STEPS node run.mjs $2 $1-$2-$3 > "$OUT/$1-$2-$3.log" 2>&1 || echo "PROBLEM $1 $2 $3"
 echo "done $1 $2 $3 $(date +%H:%M)"
}
for r in 1 2; do
 [ $r = 1 ] && order="old pg opt" || order="opt pg old"
 for v in $order; do STEPS=300,400; [ $v = opt ] && STEPS=300,400,500,600,700,800; export STEPS; run $v steps $r; done
 for t in normal sunday waivers; do for v in $order; do [ $v = pg ] && [ $t = normal ] && continue; run $v $t $r; done; done
done
for v in old pg opt; do run $v login 1; done
