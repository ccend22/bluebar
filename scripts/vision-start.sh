#!/bin/sh
# The camera trial in one go: RF-DETR on this Mac, the trial page, and an HTTPS link the
# iPhone can open (Safari only gives a page the camera over HTTPS). Ctrl+C stops all three.
#   sh scripts/vision-start.sh
cd "$(dirname "$0")/.." || exit 1
trap 'kill 0' INT TERM EXIT

[ -x .vision-env/bin/python ] || { echo "Mungon RF-DETR. Instaloje një herë: python3.12 -m venv .vision-env && .vision-env/bin/pip install rfdetr"; exit 1; }
.vision-env/bin/python scripts/vision-rfdetr.py &
node scripts/vision-preview.mjs &
# The link appears in cloudflared's log a few seconds after it starts.
cloudflared tunnel --url http://127.0.0.1:5185 --no-autoupdate 2>&1 | while read -r line; do
  case "$line" in *trycloudflare.com*) echo "Linku për iPhone: $(echo "$line" | grep -o 'https://[a-z0-9-]*\.trycloudflare\.com')";; esac
done &
echo "Në Mac: http://127.0.0.1:5185  ·  RF-DETR po ngarkohet (~20 s)…"
wait
