#!/usr/bin/env bash
# Naredi zip za cPanel iz potrjene kode. Skrivnosti in node_modules niso vključeni.
set -euo pipefail
cd "$(dirname "$0")/.."
[ -z "$(git status --porcelain)" ] || { echo "Najprej potrdite (commit) spremembe."; exit 1; }
git rev-parse --short HEAD > dist/VERSION
rm -f sedem-bot.zip
zip -qr sedem-bot.zip dist admin/dist db app.cjs package.json package-lock.json deploy/install.sh .env.example
echo "sedem-bot.zip ($(du -h sedem-bot.zip | cut -f1)), različica $(cat dist/VERSION)"
