#!/bin/sh
# Blue Vision starts with this computer and restarts by itself: three macOS launch agents
# (model, background service, page server), each kept alive by launchd. Logs: vision-data.nosync/logs/.
# On a computer at the client also turn on automatic login and "prevent automatic sleeping"
# (System Settings → Energy), and keep the project outside ~/Documents so macOS never blocks it.
#
#   scripts/vision-autostart.sh on | off | status
set -eu
ROOT=$(cd "$(dirname "$0")/.." && pwd)
AGENTS="$HOME/Library/LaunchAgents"
LOGS="$ROOT/vision-data.nosync/logs"
LABELS="com.bluevision.model com.bluevision.service com.bluevision.page"
DOMAIN="gui/$(id -u)"

agent() { # label, then the program and its arguments
  label=$1; shift
  args=""; for a in "$@"; do args="$args<string>$a</string>"; done
  cat > "$AGENTS/$label.plist" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>$label</string>
  <key>ProgramArguments</key><array>$args</array>
  <key>WorkingDirectory</key><string>$ROOT</string>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>ThrottleInterval</key><integer>10</integer>
  <key>StandardOutPath</key><string>$LOGS/$label.log</string>
  <key>StandardErrorPath</key><string>$LOGS/$label.log</string>
</dict></plist>
EOF
  launchctl bootout "$DOMAIN/$label" 2>/dev/null || true
  launchctl bootstrap "$DOMAIN" "$AGENTS/$label.plist"
}

case "${1:-status}" in
  on)
    NODE=$(command -v node) || { echo "Node.js mungon."; exit 1; }
    mkdir -p "$AGENTS" "$LOGS"
    agent com.bluevision.model "$ROOT/.vision-env/bin/python" "$ROOT/scripts/vision-rfdetr.py"
    agent com.bluevision.service "$NODE" "$ROOT/scripts/vision-service.mjs"
    agent com.bluevision.page "$NODE" "$ROOT/scripts/vision-preview.mjs" --port 5187
    echo "Blue Vision niset vetë me kompjuterin. Faqja: http://127.0.0.1:5187/next/index.html → “Shërbimi”." ;;
  off)
    for l in $LABELS; do launchctl bootout "$DOMAIN/$l" 2>/dev/null || true; rm -f "$AGENTS/$l.plist"; done
    echo "Nisja automatike u hoq." ;;
  status)
    for l in $LABELS; do if launchctl print "$DOMAIN/$l" >/dev/null 2>&1; then echo "$l: po punon"; else echo "$l: jo"; fi; done ;;
  *) echo "Përdorimi: $0 on | off | status"; exit 1 ;;
esac
