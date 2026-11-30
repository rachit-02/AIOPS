#!/usr/bin/env bash
# Seeded-incident demo, through the FAULT CATALOGUE (one fault at a time).
#
#   npm run demo                 # arm F1 via the Kira server, then ask Kira
#   npm run demo -- --fault F6   # any catalogue fault
#   npm run demo -- --off        # disarm whatever is armed
#
# This used to edit infra/k8s/base/order/deployment.yaml directly (or even
# `kubectl set env`), which bypassed the catalogue's one-fault-at-a-time rule
# and could leave the cluster and Git disagreeing about what was armed. It now
# only calls the Kira server's fault API - the same path as the dashboard's
# fault picker - which commits infra/k8s/overlays/dev/fault.yaml and lets
# ArgoCD apply it. Needs the Kira server running (npm run server).
set -uo pipefail

KIRA=${KIRA_URL:-http://localhost:7777}
FAULT=F1
OFF=0
while [ $# -gt 0 ]; do
  case "$1" in
    --off) OFF=1 ;;
    --fault) shift; FAULT=${1:-F1} ;;
    --direct)
      echo "--direct is no longer supported: kubectl changes are reverted by ArgoCD self-heal and bypass the" >&2
      echo "fault catalogue. Use the default (Git) path." >&2
      exit 2 ;;
  esac
  shift
done

curl -sf -m 5 "$KIRA/api/healthz" >/dev/null || { echo "Kira server not reachable at $KIRA - start it: npm run server" >&2; exit 1; }

stream() { # POST an SSE endpoint and print its stage events
  curl -sN -m 300 -X POST -H 'content-type: application/json' -d "${2:-{\}}" "$KIRA$1" |
    sed -n 's/^data: //p' | while read -r line; do echo "  $line"; done
}

if [ "$OFF" = 1 ]; then
  echo "Disarming the armed fault (Git commit -> ArgoCD)..."
  stream /api/faults/disarm
  exit 0
fi

echo "Arming $FAULT (Git commit -> ArgoCD); arming replaces any armed fault..."
stream "/api/faults/$FAULT/arm"
echo
echo "Give the fault ~1-2 minutes to show up in the signals, then ask Kira from the dashboard"
echo "(http://localhost:5173) or:"
echo "  curl -sN -X POST -H 'content-type: application/json' -d '{\"question\":\"Investigate the last 5 minutes\"}' $KIRA/api/kira/investigate"
echo
echo "Disarm with:  npm run demo -- --off"
