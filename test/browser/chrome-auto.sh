#!/usr/bin/env bash
# Run the real-browser phases in a Chromium-based browser with no clicks and no
# automation attached (Playwright/Puppeteer/WebDriver read as "DevTools open").
# DevTools is opened by the browser itself (--auto-open-devtools-for-tabs); a
# pre-written profile Preferences file picks docked/undocked and the starting
# panel. Closing DevTools mid-run can't be done this way; use run.html by hand
# for "closed-again".
#
#   npm run build && node test/browser/server.mjs &   # then:
#   bash test/browser/chrome-auto.sh                  # BROWSER=brave-browser LABEL=Brave156 ...
set -euo pipefail

BROWSER="${BROWSER:-google-chrome}"
LABEL="${LABEL:-}"
URL="http://127.0.0.1:${PORT:-8787}/test/browser/run.html"
RESULTS="$(cd "$(dirname "$0")" && pwd)/results"
mkdir -p "$RESULTS"

curl -sf -o /dev/null "$URL" || { echo "server not running at $URL" >&2; exit 1; }

# name | DevTools open? | dock state | starting panel | phases | timeout (s)
CONFIGS=(
  "closed|no|bottom|console|closed,closed-churn|120"
  "docked|yes|bottom|console|docked|90"
  "docked-elements|yes|bottom|elements|docked-elements|90"
  "undocked|yes|undocked|console|undocked|90"
  "oneshot-closed|no|bottom|console|oneshot-closed|90"
  "oneshot-open|yes|bottom|console|oneshot-open|90"
)
# ONLY=docked,undocked runs a subset.
if [[ -n ${ONLY:-} ]]; then
  keep=()
  for cfg in "${CONFIGS[@]}"; do [[ ",$ONLY," == *",${cfg%%|*},"* ]] && keep+=("$cfg"); done
  CONFIGS=("${keep[@]}")
fi

for cfg in "${CONFIGS[@]}"; do
  IFS='|' read -r name devtools dock panel phases timeout <<<"$cfg"
  profile="$(mktemp -d)"
  mkdir -p "$profile/Default"
  # DevTools stores its settings as JSON strings inside the profile's prefs.
  cat >"$profile/Default/Preferences" <<EOF
{"devtools":{"preferences":{"currentDockState":"\"$dock\"","panel-selectedTab":"\"$panel\""}}}
EOF
  marker="$(mktemp)"
  want=$(tr ',' '\n' <<<"$phases" | wc -l)
  flags=(--user-data-dir="$profile" --no-first-run --no-default-browser-check
    --disable-search-engine-choice-screen --new-window)
  state="closed"
  if [[ $devtools == yes ]]; then
    flags+=(--auto-open-devtools-for-tabs)
    state="open ($dock, $panel)"
  fi
  echo "== $name: DevTools $state → $phases"
  "$BROWSER" "${flags[@]}" "$URL?auto=$phases${LABEL:+&label=$LABEL}" >/dev/null 2>&1 &

  got=0
  for ((s = 0; s < timeout; s++)); do
    got=$(find "$RESULTS" -name '*.json' -newer "$marker" | wc -l)
    ((got >= want)) && break
    sleep 1
  done
  pgrep -f -- "--user-data-dir=$profile" | xargs -r kill 2>/dev/null || true
  sleep 2
  rm -rf "$profile" "$marker"
  ((got >= want)) || echo "   timed out: $got of $want phases reported" >&2
done
echo "== done; summaries are in the server's output"
