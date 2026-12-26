#!/usr/bin/env bash
# 🗄️ Moves ZAPPI PAY's database from Neon onto this server (VPS) and keeps it backed up.
#   bash ops/move-db.sh install          → makes an empty "zappipay" database here (own user and password)
#   bash ops/move-db.sh restore FILE     → fills it from a .zpbak backup (from your email), checks it, switches over
#   bash ops/move-db.sh status           → where the database is, record counts, last backups
#   bash ops/move-db.sh back             → points the app at Neon again (only if something is wrong)
# Run automatically once switched (installed by "restore"):
#   hourly → a copy kept on this server (last 24 hours + 14 daily copies)
#   neon   → twice a day, a full copy into the Neon database (BACKUP_DATABASE_URL)
# Passwords and addresses are never printed. The PostgreSQL program itself was installed with the website.
set -uo pipefail
APP="$(cd "$(dirname "$0")/.." && pwd)"
ENVF="$APP/.env"
STATE=/root/.zappipay-db
PM2_NAME=zappi-pay-api
BK=/var/backups/zappipay
LOG=/var/log/zappipay-db.log
CRON=/etc/cron.d/zappipay-db

say() { printf '%s\n' "$*"; }
die() { printf '❌ %s\n' "$*"; exit 1; }
[ "$(id -u)" = 0 ] || die "Run as root."
[ -f "$ENVF" ] || die "No .env at $ENVF"

envget() { node -e '
  const fs=require("fs"); const k=process.argv[1];
  for (const l of fs.readFileSync(process.argv[2],"utf8").split(/\r?\n/)) { const m=l.match(/^\s*(?:export\s+)?([A-Z0-9_]+)\s*=\s*(.*)$/); if (m && m[1]===k) { let v=m[2].trim(); if (/^(["\x27]).*\1$/.test(v)) v=v.slice(1,-1); process.stdout.write(v); } }' "$1" "$ENVF"; }
envset() { node -e '
  const fs=require("fs"); const [k,f]=[process.argv[1],process.argv[2]]; const v=process.env.NEWVAL;
  const lines=fs.readFileSync(f,"utf8").split(/\r?\n/); let done=false;
  const out=lines.map(l=>{ const m=l.match(/^\s*(?:export\s+)?([A-Z0-9_]+)\s*=/); if (m && m[1]===k) { if (done) return null; done=true; return k+"="+v; } return l; }).filter(l=>l!==null);
  if (!done) { if (out.length && out[out.length-1]==="") out.pop(); out.push(k+"="+v, ""); }
  fs.writeFileSync(f+".tmp", out.join("\n"), {mode:0o600}); fs.renameSync(f+".tmp", f);' "$1" "$ENVF"; }
host() { printf '%s' "$1" | sed -E 's#^[a-z]+://[^@]*@([^/:?]+).*#\1#'; }
isneon() { case "$1" in *neon.tech*) return 0;; *) return 1;; esac; }
direct() { printf '%s' "$1" | sed -E 's#-pooler\.#.#'; }
hide() { sed -E 's#postgres(ql)?://[^ ]+#(address)#g'; }
local_url() { sed -n 's/^URL=//p' "$STATE"; }

cmd_install() {
  [ -x /usr/lib/postgresql/18/bin/postgres ] || die "PostgreSQL isn't installed yet (it comes with the website's move: bash scripts/move-db.sh install in /opt/apps/sirraddo-website)"
  systemctl is-active --quiet postgresql || systemctl start postgresql
  local pw
  if [ -f "$STATE" ]; then pw=$(sed -n 's/^PW=//p' "$STATE"); else pw=$(openssl rand -hex 24); fi
  sudo -u postgres psql -X -q -tc "SELECT 1 FROM pg_roles WHERE rolname='zappipay'" | grep -q 1 \
    && sudo -u postgres psql -X -q -c "ALTER ROLE zappipay WITH LOGIN PASSWORD '$pw'" >/dev/null \
    || sudo -u postgres psql -X -q -c "CREATE ROLE zappipay WITH LOGIN PASSWORD '$pw'" >/dev/null
  sudo -u postgres psql -X -q -tc "SELECT 1 FROM pg_database WHERE datname='zappipay'" | grep -q 1 \
    || sudo -u postgres createdb -O zappipay zappipay
  # Only its own user can open it (the website's user can't, and the other way round).
  sudo -u postgres psql -X -q -c "REVOKE ALL ON DATABASE zappipay FROM PUBLIC" >/dev/null
  umask 077; printf 'PW=%s\nURL=postgresql://zappipay:%s@127.0.0.1:5432/zappipay\n' "$pw" "$pw" > "$STATE"
  psql -X -Atq "$(local_url)" -c "SELECT 1" >/dev/null || die "The new database doesn't answer"
  say "✅ ZAPPI PAY database ready on this server (separate from the website's, own password)."
  say "Next: save your newest ZAPPI PAY backup (.zpbak) from your email onto the server, then: bash ops/move-db.sh restore /root/<file>.zpbak"
}

cmd_restore() {
  [ -f "$STATE" ] || die "Run: bash ops/move-db.sh install  first"
  local FILE="${1:-}" LOCAL NEON PW n
  [ -n "$FILE" ] || FILE=$(ls -1t /root/*.zpbak 2>/dev/null | head -1)
  [ -n "$FILE" ] && [ -f "$FILE" ] || die "No backup file. Upload the .zpbak from your email to /root (Termius → SFTP), then run this again."
  LOCAL=$(local_url); NEON=$(envget DATABASE_URL); PW=$(envget BACKUP_PASSWORD)
  if ! isneon "$NEON"; then
    [ "$NEON" = "$LOCAL" ] && isneon "$(envget BACKUP_DATABASE_URL)" || die "The app uses $(host "$NEON"). Check: bash ops/move-db.sh status"
    NEON=$(envget BACKUP_DATABASE_URL); say "↻ Running the restore again (anything saved since the switch is replaced)"
  fi
  [ ${#PW} -ge 12 ] || die "BACKUP_PASSWORD isn't in .env, so the backup can't be opened"
  say "🔑 Opening the backup…"
  (cd "$APP" && BACKUP_PASSWORD="$PW" node ops/restore-backup.js "$FILE" --check) 2>&1 | grep -v "^Backup file" | hide || true
  (cd "$APP" && BACKUP_PASSWORD="$PW" node ops/restore-backup.js "$FILE" --check >/dev/null 2>&1) || die "The backup didn't open (wrong file or password). Nothing changed."
  say "⏸️  Pausing ZAPPI PAY…"
  pm2 stop "$PM2_NAME" >/dev/null 2>&1
  undo() { pm2 start "$PM2_NAME" >/dev/null 2>&1; }
  psql -X -q "$LOCAL" -c "DROP SCHEMA IF EXISTS public CASCADE; CREATE SCHEMA public;" >/dev/null 2>&1 || { undo; die "Couldn't empty the local database"; }
  say "🧱 Making the tables…"
  (cd "$APP" && DATABASE_URL="$LOCAL" npx --yes prisma@6 db push --skip-generate --accept-data-loss) >/tmp/zp-move.log 2>&1 || { undo; die "Couldn't make the tables: $(tail -2 /tmp/zp-move.log | hide)"; }
  say "⬆️  Putting the backup in…"
  (cd "$APP" && DATABASE_URL="$LOCAL" BACKUP_PASSWORD="$PW" node ops/restore-backup.js "$FILE") 2>&1 | grep -v "^Backup file" | tail -4 | hide
  n=$(psql -X -Atq "$LOCAL" -c 'SELECT count(*) FROM "Customer"' 2>/dev/null || echo 0)
  [ "${n:-0}" -ge 1 ] || { undo; die "No customers came back. Nothing switched; the app is unchanged."; }
  NEWVAL="$NEON" envset BACKUP_DATABASE_URL
  NEWVAL="$LOCAL" envset DATABASE_URL
  install_cron
  say "🔀 Switching ZAPPI PAY to this server's database…"
  pm2 restart "$PM2_NAME" --update-env >/dev/null 2>&1 || pm2 start "$PM2_NAME" >/dev/null 2>&1
  sleep 6
  cmd_hourly >/dev/null 2>&1 || true
  local port code; port=$(envget PORT); code=$(curl -s -o /dev/null -w '%{http_code}' "http://127.0.0.1:${port:-4000}/" || true)
  say "✅ Done. Database: this server ($n customers) · app answers: $code"
  say "   Backups: every hour on this server, twice a day to Neon (paused until Neon's allowance resets), and the nightly email as before."
  say "   Check your wallet balance and recent purchases in the app. If anything looks wrong: bash ops/move-db.sh back"
}

install_cron() {
  mkdir -p "$BK"; chmod 700 "$BK"
  cat > "$CRON" <<EOF
# ZAPPI PAY database backups (made by ops/move-db.sh)
5 * * * * root bash $APP/ops/move-db.sh hourly >> $LOG 2>&1
20 1,13 * * * root bash $APP/ops/move-db.sh neon >> $LOG 2>&1
EOF
  chmod 644 "$CRON"
}

# Every hour: a copy on this server. Keeps the last 24 hourly copies and one per day for 14 days.
cmd_hourly() {
  local U; U=$(envget DATABASE_URL); isneon "$U" && return 0
  mkdir -p "$BK"; chmod 700 "$BK"
  local f="$BK/hour-$(date -u +%H).dump"
  if pg_dump -Fc --no-owner --no-acl -f "$f.tmp" "$U" 2>/tmp/zp-hourly.err; then
    mv "$f.tmp" "$f"; chmod 600 "$f"; cp -f "$f" "$BK/day-$(date -u +%Y%m%d).dump"
    find "$BK" -name 'day-*.dump' -mtime +14 -delete
    echo "$(date -u '+%F %T') hourly ok $(du -h "$f" | cut -f1)"
  else rm -f "$f.tmp"; echo "$(date -u '+%F %T') hourly FAILED: $(tail -1 /tmp/zp-hourly.err | hide)"; return 1; fi
}

# Twice a day: the whole database copied into Neon (replacing the last copy there).
cmd_neon() {
  local U B; U=$(envget DATABASE_URL); B=$(envget BACKUP_DATABASE_URL)
  isneon "$U" && return 0; [ -n "$B" ] || { echo "$(date -u '+%F %T') neon skipped (no BACKUP_DATABASE_URL)"; return 0; }
  if pg_dump --no-owner --no-acl --clean --if-exists --schema=public "$U" 2>/tmp/zp-neon.err | psql -X -q "$(direct "$B")" >/dev/null 2>>/tmp/zp-neon.err && ! grep -v -E 'unrecognized configuration parameter|does not exist, skipping|transaction_timeout' /tmp/zp-neon.err | grep -q ERROR; then
    echo "$(date -u '+%F %T') neon ok"
  elif grep -qiE 'exceeded the quota|quota' /tmp/zp-neon.err; then echo "$(date -u '+%F %T') neon paused (Neon's monthly allowance used up; resumes after the reset)"
  else echo "$(date -u '+%F %T') neon FAILED: $(grep -m1 ERROR /tmp/zp-neon.err | hide)"; return 1; fi
}

cmd_status() {
  local U; U=$(envget DATABASE_URL)
  if isneon "$U"; then say "🗄️ Database: Neon ($(host "$U"))"; else say "🗄️ Database: this server"; fi
  [ -n "$(envget BACKUP_DATABASE_URL)" ] && say "🛟 Copy to: $(host "$(envget BACKUP_DATABASE_URL)")"
  if ! isneon "$U" && [ -n "$U" ]; then
    say "Customers: $(psql -X -Atq "$U" -c 'SELECT count(*) FROM "Customer"') · size: $(psql -X -Atq "$U" -c "SELECT pg_size_pretty(pg_database_size(current_database()))")"
    local lf; lf=$(ls -1t "$BK"/hour-*.dump 2>/dev/null | head -1); say "Last hourly copy: $([ -n "$lf" ] && date -r "$lf" '+%d %b %H:%M' || echo none)"
    say "Last Neon copy: $(grep ' neon ' "$LOG" 2>/dev/null | tail -1 || echo 'not yet')"
  fi
}

cmd_back() {
  local B; B=$(envget BACKUP_DATABASE_URL)
  [ -n "$B" ] || die "No Neon address saved (BACKUP_DATABASE_URL)."
  isneon "$(envget DATABASE_URL)" && die "The app already uses Neon."
  say "⚠️  Anything saved since the switch is only on this server, not at Neon."
  NEWVAL="$B" envset DATABASE_URL
  rm -f "$CRON"
  pm2 restart "$PM2_NAME" --update-env >/dev/null 2>&1
  say "↩️  ZAPPI PAY points at Neon again. This server's database and its backups are kept."
}

case "${1:-}" in
  install) cmd_install ;; restore) cmd_restore "${2:-}" ;; hourly) cmd_hourly ;; neon) cmd_neon ;; status) cmd_status ;; back) cmd_back ;;
  *) say "Usage: bash ops/move-db.sh install | restore FILE | status | back" ;;
esac
