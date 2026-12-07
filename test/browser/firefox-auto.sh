#!/usr/bin/env bash
# Run the real-browser phases in Firefox with no clicks and no automation
# attached (WebDriver/Playwright would read as "DevTools open"). DevTools is
# opened by Firefox itself: the --devtools flag plus profile prefs that pick
# docked/undocked and the starting panel. Closing DevTools mid-run can't be
# done this way; use run.html by hand for "closed-again".
#
#   npm run build && node test/browser/server.mjs &   # then:
#   bash test/browser/firefox-auto.sh
set -euo pipefail

URL="http://127.0.0.1:${PORT:-8787}/test/browser/run.html"
RESULTS="$(cd "$(dirname "$0")" && pwd)/results"
# The snap build of Firefox can only use profiles inside $HOME. Each run gets
# its own folder: a Firefox left running from an earlier run (the snap refuses
# kill) would otherwise take over the launch and open it as a new tab, with
# no DevTools, which reads as "closed".
PROFILES="$HOME/snap/firefox/common/devtools-sense-auto/run-$(date +%s)"
mkdir -p "$RESULTS"

curl -sf -o /dev/null "$URL" || { echo "server not running at $URL" >&2; exit 1; }

# name | --devtools? | toolbox host | starting panel | phases | timeout (s)
CONFIGS=(
  "closed|no|bottom|webconsole|closed,closed-churn|120"
  "docked|yes|bottom|webconsole|docked|90"
  "docked-inspector|yes|bottom|inspector|docked-inspector|90"
  "undocked|yes|window|webconsole|undocked|90"
  "oneshot-closed|no|bottom|webconsole|oneshot-closed|90"
  "oneshot-open|yes|bottom|webconsole|oneshot-open|90"
)
# ONLY=docked,undocked runs a subset.
if [[ -n ${ONLY:-} ]]; then
  keep=()
  for cfg in "${CONFIGS[@]}"; do [[ ",$ONLY," == *",${cfg%%|*},"* ]] && keep+=("$cfg"); done
  CONFIGS=("${keep[@]}")
fi

for cfg in "${CONFIGS[@]}"; do
  IFS='|' read -r name devtools host tool phases timeout <<<"$cfg"
  profile="$PROFILES/$name"
  rm -rf "$profile"
  mkdir -p "$profile"
  cat >"$profile/user.js" <<EOF
user_pref("browser.aboutwelcome.enabled", false);
user_pref("browser.startup.homepage_override.mstone", "ignore");
user_pref("startup.homepage_welcome_url", "");
user_pref("startup.homepage_welcome_url.additional", "");
user_pref("browser.shell.checkDefaultBrowser", false);
user_pref("datareporting.policy.dataSubmissionEnabled", false);
user_pref("toolkit.telemetry.reportingpolicy.firstRun", false);
user_pref("devtools.toolbox.host", "$host");
user_pref("devtools.toolbox.selectedTool", "$tool");
EOF
  marker="$(mktemp)"
  want=$(tr ',' '\n' <<<"$phases" | wc -l)
  flag=()
  [[ $devtools == yes ]] && flag=(--devtools)
  state="closed"
  [[ $devtools == yes ]] && state="open ($host, $tool)"
  echo "== $name: DevTools $state → $phases"
  firefox --no-remote --profile "$profile" "${flag[@]}" --new-window "$URL?auto=$phases" >/dev/null 2>&1 &

  got=0
  for ((s = 0; s < timeout; s++)); do
    got=$(find "$RESULTS" -name '*.json' -newer "$marker" | wc -l)
    ((got >= want)) && break
    sleep 1
  done
  # Snap confinement can refuse this; then close the window by hand.
  pgrep -f -- "--profile $profile" | xargs -r kill 2>/dev/null ||
    echo "   couldn't close this Firefox window (snap confinement); close it by hand"
  rm -f "$marker"
  sleep 2
  ((got >= want)) || echo "   timed out: $got of $want phases reported" >&2
done
echo "== done; summaries are in the server's output"
