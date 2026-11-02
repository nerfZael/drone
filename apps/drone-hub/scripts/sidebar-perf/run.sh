#!/usr/bin/env bash
# Sidebar performance check: starts an isolated Hub from this checkout (its own data dir and HOME,
# so the real Hub and ~/.claude skills are untouched), seeds ~200 host drones, and times each
# sidebar action from the last input to the first visible change, with the Hub as it is and with
# every write delayed by 2 s; FAIL=1 adds a pass where every write fails (each change must roll back).
#
#   apps/drone-hub/scripts/sidebar-perf/run.sh            # needs builds of apps/drone and apps/drone-hub
#   DRONES=60 FAIL=1 apps/drone-hub/scripts/sidebar-perf/run.sh
#
# Each line: latencyMs (input -> DOM change), paintedMs, lostAfterShownMs (non-null = flicker),
# endsShown, long tasks on the main thread, and the Hub writes the action made.
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
ROOT="$(cd "$HERE/../../../.." && pwd)"
DRONES="${DRONES:-200}"
WORK="$(mktemp -d "${TMPDIR:-/tmp}/sidebar-perf.XXXXXX")"
MCP_PORT="${MCP_PORT:-$(node -e "const s=require('net').createServer().listen(0,'127.0.0.1',()=>{console.log(s.address().port);s.close()})")}"
mkdir -p "$WORK/hubdata" "$WORK/home" "$WORK/cwd" "$WORK/out"
export DRONE_DATA_DIR="$WORK/hubdata" HOME_ORIG="$HOME"
cleanup() {
  local hub_pid
  hub_pid="$(node -e "try{console.log(require('$WORK/hubdata/hub.json').pid)}catch{}" 2>/dev/null || true)"
  [ -n "$hub_pid" ] && kill "$hub_pid" 2>/dev/null || true
  sleep 1
  # Host drone daemons carry the work dir in their arguments; only node processes, never this shell.
  ps -eo pid=,comm=,args= | awk -v w="$WORK" '$2=="node" && index($0, w) {print $1}' | xargs -r kill 2>/dev/null || true
  echo "results: $WORK/out"
}
trap cleanup EXIT

if [ ! -d "$WORK/pw/node_modules/playwright-core" ]; then
  (cd "$WORK" && mkdir -p pw && cd pw && npm install --silent playwright-core@1.48.2 >/dev/null)
fi
export NODE_PATH="$WORK/pw/node_modules"

HOME="$WORK/home" node "$ROOT/apps/drone/dist/cli.js" hub run --ui-mode static \
  --static-ui-dir "$ROOT/apps/drone-hub/dist" --port 0 --api-port 0 \
  --container-mcp-host 127.0.0.1 --container-mcp-port "$MCP_PORT" --ready-json >"$WORK/hub.out" 2>&1 &
for _ in $(seq 1 90); do grep -q DRONE_HUB_READY "$WORK/hub.out" 2>/dev/null && break; sleep 1; done
export HUB_URL="$(grep -o '"uiUrl":"[^"]*"' "$WORK/hub.out" | cut -d'"' -f4)"
[ -n "$HUB_URL" ] || { tail -20 "$WORK/hub.out"; exit 1; }
echo "hub: $HUB_URL"

seq 0 $((DRONES - 1)) | xargs -I{} printf "%03d\n" {} | xargs -P 8 -I{} env HOME="$WORK/home" node "$ROOT/apps/drone/dist/cli.js" \
  create "d{}" --runtime host --cwd "$WORK/cwd/d{}" --mkdir --no-build >/dev/null
node "$HERE/seed.cjs"

export REPO_LABEL="$(basename "$ROOT")" OUT_DIR="$WORK/out"
echo "== Hub as it is";        SETTLE_MS=4000 node "$HERE/scenarios.cjs" 0    | grep -v '^targets'
echo "== writes delayed 2 s";  SETTLE_MS=4000 node "$HERE/scenarios.cjs" 2000 | grep -v '^targets'
if [ "${FAIL:-0}" = 1 ]; then
  echo "== every write fails";  FAIL=1 SETTLE_MS=4000 node "$HERE/scenarios.cjs" 0 x createGroup,moveToGroup,reorder,deleteChat,deleteDrone | grep -v '^targets'
fi
