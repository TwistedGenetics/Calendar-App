#!/usr/bin/env bash
# SYNC LIFE household server: run, back up, restore and look after it for a two-person beta.
# See docs/sync/BETA-SERVER.md. No secrets live here or in the settings file: it holds paths,
# a host name and options only. Works with the bash 3.2 that macOS ships.
#
#   synclife-server.sh check              print the settings and the exact server command; start nothing
#   synclife-server.sh serve              run the server in the foreground (launchd or systemd runs this)
#   synclife-server.sh backup             consistent copy of the database into the backup folder
#   synclife-server.sh restore <file>     put a backup back (stop the server first)
#   synclife-server.sh daily              backup, prune old backups, rotate the log, renew the certificate
#   synclife-server.sh restart            restart the installed service
#   synclife-server.sh install-launchd    write the macOS LaunchAgents (does not load them)
#   synclife-server.sh install-systemd    write the Linux user units (does not enable them)
#
# Settings: $SYNCLIFE_ENV, default ~/SyncLife/server.env (copy backend/beta/server.env.example).
set -euo pipefail
umask 077

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO="$(cd "$HERE/../.." && pwd)"
SCRIPT="$HERE/$(basename "${BASH_SOURCE[0]}")"
ENV_FILE="${SYNCLIFE_ENV:-$HOME/SyncLife/server.env}"

die() {
  echo "synclife-server: $*" >&2
  exit 2
}
say() { echo "synclife-server: $*"; }

# Only the settings file decides: SYNCLIFE_* values inherited from the environment are dropped.
for inherited in $(env | sed -n 's/^\(SYNCLIFE_[A-Za-z0-9_]*\)=.*/\1/p'); do
  if [ "$inherited" != SYNCLIFE_ENV ]; then unset "$inherited"; fi
done

[ -f "$ENV_FILE" ] || die "settings file not found: $ENV_FILE (copy backend/beta/server.env.example there and edit it)"
# shellcheck source=/dev/null
. "$ENV_FILE"

DB="${SYNCLIFE_DB:-}"
[ -n "$DB" ] || die "SYNCLIFE_DB is not set in $ENV_FILE"
case "$DB" in /*) ;; *) die "SYNCLIFE_DB must be an absolute path (got $DB)" ;; esac
DATA_DIR="$(dirname "$DB")"
MODE="${SYNCLIFE_MODE:-production}"
HOST="${SYNCLIFE_HOST:-}"
PORT="${SYNCLIFE_PORT:-8787}"
NODE="${SYNCLIFE_NODE:-node}"
BACKUP_DIR="${SYNCLIFE_BACKUP_DIR:-$DATA_DIR/backups}"
BACKUP_KEEP="${SYNCLIFE_BACKUP_KEEP:-14}"
LOG_DIR="${SYNCLIFE_LOG_DIR:-$DATA_DIR/logs}"
LABEL="${SYNCLIFE_SERVICE_LABEL:-com.synclife.server}"
TAILSCALE="${SYNCLIFE_TAILSCALE:-tailscale}"
case "$BACKUP_KEEP" in '' | *[!0-9]*) die "SYNCLIFE_BACKUP_KEEP must be a whole number" ;; esac

node_cmd() { (cd "$REPO" && "$NODE" --import tsx --disable-warning=ExperimentalWarning "$@"); }

check_node() {
  command -v "$NODE" >/dev/null 2>&1 || die "Node not found ($NODE). Install Node 22.13 or later, or set SYNCLIFE_NODE to its full path."
  local v
  v="$("$NODE" -p 'process.versions.node')"
  echo "$v" | awk -F. '{ exit !($1 > 22 || ($1 == 22 && $2 >= 13)) }' || die "Node $v is too old: 22.13 or later is needed (node:sqlite without a flag)."
  [ -d "$REPO/node_modules/tsx" ] || die "dependencies missing: run 'npm ci' in $REPO once."
}

# The server command, built from the settings. main.ts checks everything again and refuses
# (exit status 2) an insecure or inconsistent configuration before it opens anything.
build_args() {
  ARGS=(--import tsx --disable-warning=ExperimentalWarning "$REPO/backend/server/main.ts" serve --db "$DB" --mode "$MODE" --port "$PORT")
  if [ -n "$HOST" ]; then ARGS+=(--host "$HOST"); fi
  if [ -n "${SYNCLIFE_TLS_CERT:-}" ] || [ -n "${SYNCLIFE_TLS_KEY:-}" ]; then
    ARGS+=(--tls-cert "${SYNCLIFE_TLS_CERT:-}" --tls-key "${SYNCLIFE_TLS_KEY:-}")
  fi
  local x
  for x in ${SYNCLIFE_TRUSTED_PROXY:-}; do ARGS+=(--trusted-proxy "$x"); done
  for x in ${SYNCLIFE_ALLOW_ORIGINS:-}; do ARGS+=(--allow-origin "$x"); done
  if [ -n "${SYNCLIFE_ACCESS_MINUTES:-}" ]; then ARGS+=(--access-minutes "$SYNCLIFE_ACCESS_MINUTES"); fi
  if [ -n "${SYNCLIFE_PERSISTENT_IDLE_DAYS:-}" ]; then ARGS+=(--persistent-idle-days "$SYNCLIFE_PERSISTENT_IDLE_DAYS"); fi
  if [ -n "${SYNCLIFE_PERSISTENT_ABSOLUTE_DAYS:-}" ]; then ARGS+=(--persistent-absolute-days "$SYNCLIFE_PERSISTENT_ABSOLUTE_DAYS"); fi
  if [ -n "${SYNCLIFE_SESSION_IDLE_HOURS:-}" ]; then ARGS+=(--session-idle-hours "$SYNCLIFE_SESSION_IDLE_HOURS"); fi
  if [ -n "${SYNCLIFE_SESSION_ABSOLUTE_HOURS:-}" ]; then ARGS+=(--session-absolute-hours "$SYNCLIFE_SESSION_ABSOLUTE_HOURS"); fi
  if [ -n "${SYNCLIFE_RETENTION_DAYS:-}" ]; then ARGS+=(--retention-days "$SYNCLIFE_RETENTION_DAYS"); fi
  return 0
}

server_running() { pgrep -f -- "backend/server/main.ts serve --db $DB " >/dev/null 2>&1; }

# Opens a database read-only and checks it: SQLite quick_check and a known schema version.
verify_db() {
  (cd "$REPO" && "$NODE" --disable-warning=ExperimentalWarning -e '
    const { DatabaseSync } = require("node:sqlite");
    const db = new DatabaseSync(process.argv[1], { readOnly: true });
    const check = db.prepare("PRAGMA quick_check").get();
    const version = db.prepare("PRAGMA user_version").get().user_version;
    const users = db.prepare("SELECT count(*) AS n FROM users").get().n;
    db.close();
    if (Object.values(check)[0] !== "ok") { console.error("quick_check failed"); process.exit(1); }
    console.log(JSON.stringify({ schemaVersion: version, users }));
  ' "$1")
}

do_backup() {
  [ -f "$DB" ] || die "no database at $DB yet (start the server once first)"
  mkdir -p "$BACKUP_DIR"
  chmod 700 "$BACKUP_DIR"
  local stamp out n=1
  stamp="$(date -u +%Y%m%dT%H%M%SZ)"
  out="$BACKUP_DIR/synclife-$stamp.db"
  while [ -e "$out" ]; do
    n=$((n + 1))
    out="$BACKUP_DIR/synclife-$stamp-$n.db"
  done
  node_cmd "$REPO/backend/server/main.ts" backup --db "$DB" --out "$out" >/dev/null
  local info
  info="$(verify_db "$out")" || die "the backup $out failed its check; keep the previous ones"
  say "backup written: $out $info"
}

prune_backups() {
  # Newest first; only files this script writes (synclife-<UTC stamp>[-n].db) are ever deleted.
  local n=0 f
  for f in $(ls -1t "$BACKUP_DIR" 2>/dev/null | grep -E '^synclife-[0-9]{8}T[0-9]{6}Z(-[0-9]+)?\.db$' || true); do
    n=$((n + 1))
    if [ "$n" -gt "$BACKUP_KEEP" ]; then
      rm -f -- "$BACKUP_DIR/$f"
      say "old backup removed: $f"
    fi
  done
}

rotate_log() {
  local f="$LOG_DIR/server.log"
  # Copy and truncate, so launchd/systemd keep writing to the same open file.
  if [ -f "$f" ] && [ "$(wc -c <"$f")" -gt 10485760 ]; then
    cp "$f" "$f.1" && : >"$f"
    say "log rotated: $f.1"
  fi
  return 0
}

renew_certificate() {
  [ -n "${SYNCLIFE_TAILSCALE_NAME:-}" ] || return 0
  [ -n "${SYNCLIFE_TLS_CERT:-}" ] && [ -n "${SYNCLIFE_TLS_KEY:-}" ] || die "SYNCLIFE_TAILSCALE_NAME needs SYNCLIFE_TLS_CERT and SYNCLIFE_TLS_KEY"
  local before after
  before="$(cksum <"$SYNCLIFE_TLS_CERT" 2>/dev/null || echo none)"
  # Let's Encrypt certificates last 90 days; ask for a new one when fewer than 30 remain.
  "$TAILSCALE" cert --min-validity=720h --cert-file "$SYNCLIFE_TLS_CERT" --key-file "$SYNCLIFE_TLS_KEY" "$SYNCLIFE_TAILSCALE_NAME"
  chmod 600 "$SYNCLIFE_TLS_KEY"
  after="$(cksum <"$SYNCLIFE_TLS_CERT")"
  if [ "$before" != "$after" ]; then
    say "certificate renewed; restarting the server so it reads it"
    do_restart
  fi
}

do_restart() {
  if [ -n "${SYNCLIFE_RESTART_CMD:-}" ]; then
    sh -c "$SYNCLIFE_RESTART_CMD"
  elif [ "$(uname -s)" = Darwin ]; then
    launchctl kickstart -k "gui/$(id -u)/$LABEL"
  else
    systemctl --user restart synclife-server.service
  fi
}

fill() {
  # fill <template> <target>: replaces the placeholders; refuses to overwrite.
  [ -e "$2" ] && die "$2 already exists; remove it first if you want a fresh copy"
  sed -e "s|__SCRIPT__|$SCRIPT|g" -e "s|__ENV__|$ENV_FILE|g" -e "s|__LOGDIR__|$LOG_DIR|g" -e "s|__LABEL__|$LABEL|g" "$1" >"$2"
  chmod 644 "$2"
  say "written: $2"
}

cmd="${1:-}"
case "$cmd" in
  check)
    check_node
    build_args
    say "settings: $ENV_FILE"
    say "repository: $REPO"
    say "node: $("$NODE" -p 'process.versions.node')"
    printf 'synclife-server: command:'
    printf ' %q' "$NODE" "${ARGS[@]}"
    printf '\n'
    if [ -f "$DB" ]; then
      info="$(verify_db "$DB" 2>&1)" || die "the database $DB failed its check: $info"
      say "database: $DB $info"
    else
      say "database: $DB (created at first start)"
    fi
    ;;
  serve)
    check_node
    build_args
    mkdir -p "$DATA_DIR"
    chmod 700 "$DATA_DIR"
    cd "$REPO"
    # On a Mac, keep it from idle-sleeping while the server runs.
    if [ "$(uname -s)" = Darwin ] && [ -x /usr/bin/caffeinate ]; then
      exec /usr/bin/caffeinate -i "$NODE" "${ARGS[@]}"
    fi
    exec "$NODE" "${ARGS[@]}"
    ;;
  backup)
    check_node
    do_backup
    ;;
  restore)
    check_node
    src="${2:-}"
    [ -n "$src" ] && [ -f "$src" ] || die "usage: synclife-server.sh restore <backup file>"
    server_running && die "the server is running; stop it first (see docs/sync/BETA-SERVER.md, 'Stop')"
    info="$(verify_db "$src" 2>&1)" || die "not a usable SYNC LIFE backup, nothing changed: $src ($info)"
    say "backup checked: $info"
    stamp="$(date -u +%Y%m%dT%H%M%SZ)"
    for suffix in "" -wal -shm; do
      if [ -e "$DB$suffix" ]; then mv -- "$DB$suffix" "$DB.before-restore-$stamp$suffix"; fi
    done
    cp -- "$src" "$DB"
    chmod 600 "$DB"
    # Cursors the devices got from the replaced database must not skip anything: fence them.
    node_cmd "$REPO/backend/server/main.ts" fence --db "$DB" --previous "$DB.before-restore-$stamp" >/dev/null
    say "restored $src to $DB (the previous files are kept as $DB.before-restore-$stamp*)"
    say "every device will pull everything again; changes made after the backup are gone"
    say "start the server again"
    ;;
  daily)
    check_node
    do_backup
    prune_backups
    rotate_log
    renew_certificate
    ;;
  restart)
    do_restart
    ;;
  install-launchd)
    dir="$HOME/Library/LaunchAgents"
    mkdir -p "$dir" "$LOG_DIR"
    fill "$HERE/launchd/com.synclife.server.plist" "$dir/$LABEL.plist"
    fill "$HERE/launchd/com.synclife.daily.plist" "$dir/$LABEL.daily.plist"
    say "load them with:"
    say "  launchctl bootstrap gui/$(id -u) $dir/$LABEL.plist"
    say "  launchctl bootstrap gui/$(id -u) $dir/$LABEL.daily.plist"
    ;;
  install-systemd)
    dir="${XDG_CONFIG_HOME:-$HOME/.config}/systemd/user"
    mkdir -p "$dir" "$LOG_DIR"
    fill "$HERE/systemd/synclife-server.service" "$dir/synclife-server.service"
    fill "$HERE/systemd/synclife-daily.service" "$dir/synclife-daily.service"
    fill "$HERE/systemd/synclife-daily.timer" "$dir/synclife-daily.timer"
    say "enable them with:"
    say "  systemctl --user daemon-reload"
    say "  systemctl --user enable --now synclife-server.service synclife-daily.timer"
    say "  sudo loginctl enable-linger $(id -un)   # keep them running when nobody is logged in"
    ;;
  *)
    sed -n '2,15p' "$SCRIPT" | sed 's/^# \{0,1\}//'
    [ -z "$cmd" ] && exit 2
    die "unknown command: $cmd"
    ;;
esac
