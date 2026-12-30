#!/usr/bin/env bash
# Zaženi v cPanel → Terminal:  bash ~/sedem-bot/deploy/install.sh
# Prva namestitev in vsaka posodobitev. Obstoječe .env nikoli ne spremeni.
set -euo pipefail
APP="$(cd "$(dirname "$0")/.." && pwd)"; NAME="$(basename "$APP")"
VENV="$HOME/nodevenv/$NAME/22/bin/activate"
stop() { echo; echo "USTAVLJENO: $*" >&2; exit 1; }
[ -f "$VENV" ] || stop "Ni Node aplikacije. V cPanelu najprej odprite Setup Node.js App in ustvarite aplikacijo z mapo $NAME (Node 22)."
set +u; . "$VENV"; set -u
case "$(node -v)" in v22.*) ;; *) stop "Potreben je Node 22, najden je $(node -v).";; esac
cd "$APP"
[ -f dist/api/server.js ] || stop "Manjka mapa dist. Razširite celoten sedem-bot.zip v $APP."

if [ ! -f .env ]; then
  echo "== Nastavitve (vpisano se ne prikaže, ko gre za skrivnost)"
  PFX="$(id -un)_"
  read -r -p "Naslov bota [bot.sedem.biz]: " HOSTN; HOSTN="${HOSTN:-bot.sedem.biz}"
  read -r -p "Ime baze [${PFX}sedembot]: " DBN; DBN="${DBN:-${PFX}sedembot}"
  read -r -p "Uporabnik baze [${PFX}botapp]: " DBU; DBU="${DBU:-${PFX}botapp}"
  read -r -s -p "Geslo uporabnika baze: " DBP; echo
  read -r -p "Meta App ID [2228852184667601]: " AID; AID="${AID:-2228852184667601}"
  read -r -s -p "Meta App secret: " SEC; echo
  [ -n "$DBP" ] || stop "Geslo baze je prazno."
  [[ "$SEC" =~ ^[a-f0-9]{32}$ ]] || stop "App secret mora imeti 32 znakov (številke in črke a do f)."
  umask 077
  HOSTN="$HOSTN" DBN="$DBN" DBU="$DBU" DBP="$DBP" AID="$AID" SEC="$SEC" node -e '
    const c=require("crypto"),e=process.env,q=encodeURIComponent;
    require("fs").writeFileSync(".env.new",[
      "APP_MODE=live","PORT=3200","HOST=127.0.0.1",`APP_BASE_URL=https://${e.HOSTN}`,"BRAND_NAME=Sedem Bot",
      `DATABASE_URL=postgresql://${q(e.DBU)}:${q(e.DBP)}@127.0.0.1:5432/${q(e.DBN)}`,
      `APP_ENCRYPTION_KEY=${c.randomBytes(32).toString("base64")}`,`META_APP_ID=${e.AID}`,`META_APP_SECRET=${e.SEC}`,
      `META_WEBHOOK_VERIFY_TOKEN=${c.randomBytes(24).toString("hex")}`,"META_GRAPH_VERSION=v26.0","AI_PROVIDER=local",""].join("\n"),{mode:0o600});'
  mv .env.new .env; NEW_ENV=1
fi
chmod 600 .env

echo "== Paketi"
# Ne npm ci: na CloudLinuxu izbriše povezavo node_modules v nodevenv.
npm install --omit=dev --no-audit --no-fund --loglevel=error || stop "Namestitev paketov ni uspela. Preverite prostor na disku."
echo "== Baza"
if ! node dist/cli/migrate.js; then
  if [ "${NEW_ENV:-}" = 1 ]; then rm -f .env; stop "Baza ni dosegljiva. Preverite ime baze, uporabnika, geslo in ALL PRIVILEGES, nato zaženite skripto znova."; fi
  stop "Posodobitev baze ni uspela."
fi
if [ "$(node dist/cli/has-users.js)" = "no" ]; then
  echo "== Prvi uporabnik"
  read -r -p "Uporabniško ime [aleksa]: " U; read -r -p "Ime in priimek: " N
  node dist/cli/create-user.js "${U:-aleksa}" owner "${N:-${U:-aleksa}}" || stop "Uporabnika ni bilo mogoče ustvariti. Zaženite skripto znova."
fi
mkdir -p tmp; touch tmp/restart.txt
# Doda samo manjkajoči vrstici in ohrani vse obstoječe; če seznama ni mogoče prebrati, ga ne spreminja.
add_cron() {
  local due="*/5 * * * * /bin/bash -c '. $VENV && cd $APP && node dist/cli/publish-due.js' >/dev/null 2>&1" ret="20 3 * * * /bin/bash -c '. $VENV && cd $APP && node dist/cli/retention.js' >/dev/null 2>&1" cur new
  if cur="$(crontab -l 2>/tmp/cron.$$)" || grep -qi 'no crontab' /tmp/cron.$$; then
    new="$cur"
    grep -qF "$APP && node dist/cli/publish-due.js" <<<"$cur" || new="$new"$'\n'"$due"
    grep -qF "$APP && node dist/cli/retention.js" <<<"$cur" || new="$new"$'\n'"$ret"
    if [ "$new" = "$cur" ] || printf '%s\n' "$new" | sed '/./,$!d' | crontab - 2>/dev/null; then rm -f /tmp/cron.$$; echo "Zakazane objave in dnevni izbris: nastavljeno (cron)."; return 0; fi
  fi
  rm -f /tmp/cron.$$; echo "V cPanel → Cron Jobs dodajte (vsakih 5 minut in enkrat na dan):"; echo "  $due"; echo "  $ret"
}
URL="$(sed -n 's/^APP_BASE_URL=//p' .env)"
echo "== Preverjanje $URL"
for i in 1 2 3 4 5 6; do
  sleep "${WAIT:-4}"
  if curl -fsS -m 15 "$URL/health" 2>/dev/null | grep -q '"ok":true'; then
    echo; echo "BOT DELA: $URL"
    echo "Za Meto → Webhooks:"; echo "  Callback URL:  $URL/webhooks/meta"; echo "  Verify token:  $(sed -n 's/^META_WEBHOOK_VERIFY_TOKEN=//p' .env)"
    add_cron
    exit 0
  fi
done
stop "Nameščeno je, stran pa se še ne odziva. Preverite certifikat (SSL/TLS Status) in v Setup Node.js App kliknite Restart. Dnevnik: $APP/stderr.log"
