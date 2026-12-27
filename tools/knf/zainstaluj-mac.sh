#!/bin/bash
# Codzienne sprawdzanie listy KNF na Macu (launchd). Ponowne uruchomienie aktualizuje skrypt. Usunięcie: --usun
set -euo pipefail
LABEL=pl.krs-scaner.knf
DIR="$HOME/.krs-scaner-knf"
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"
launchctl bootout "gui/$(id -u)/$LABEL" 2>/dev/null || true
if [ "${1:-}" = "--usun" ]; then rm -f "$PLIST"; echo "Usunięto zadanie. Katalog $DIR możesz skasować."; exit 0; fi

NODE="$(command -v node)" || { echo "Brakuje Node.js (22.18 lub nowszy)."; exit 1; }
"$NODE" -e 'const [a,b]=process.versions.node.split(".").map(Number);process.exit(a>22||(a===22&&b>=18)?0:1)' || { echo "Potrzebny Node.js 22.18 lub nowszy."; exit 1; }
SRC="$(cd "$(dirname "$0")/../../worker/src/knf" && pwd)"
mkdir -p "$DIR" "$HOME/Library/LaunchAgents"
# kopia poza Biurkiem: macOS nie daje zadaniom w tle dostępu do Biurka
cp "$SRC/pobierz.mjs" "$SRC/warnings.ts" "$DIR/"
echo '{"type":"module"}' > "$DIR/package.json"
cat > "$PLIST" <<P
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>$LABEL</string>
  <key>ProgramArguments</key><array><string>$NODE</string><string>--disable-warning=ExperimentalWarning</string><string>$DIR/pobierz.mjs</string></array>
  <key>StartCalendarInterval</key><dict><key>Hour</key><integer>10</integer><key>Minute</key><integer>15</integer></dict>
  <key>StandardOutPath</key><string>$DIR/log.txt</string>
  <key>StandardErrorPath</key><string>$DIR/log.txt</string>
</dict></plist>
P
launchctl bootstrap "gui/$(id -u)" "$PLIST"
launchctl kickstart "gui/$(id -u)/$LABEL"
echo "Gotowe. Zadanie działa codziennie o 10:15, a pierwsze sprawdzenie właśnie ruszyło. Dziennik: $DIR/log.txt"
