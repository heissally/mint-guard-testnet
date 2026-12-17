#!/bin/bash
# Milestone 7: what `npm run server` does on the server, as root over ssh.
# Secrets come in on standard input, are never printed, and reach the disk only
# encrypted. See scripts/server.mjs for each command.

set -euo pipefail
umask 077

# Where everything goes. Only the rehearsal sets MINT_GUARD_ROOT.
R="${MINT_GUARD_ROOT:-}"
HOME_DIR="$R/opt/mint-guard"
APP="$HOME_DIR/app"
STATE="$R/var/lib/mint-guard"
SECRETS="$R/etc/mint-guard/secrets"
NODE="$R/usr/local/bin/node"
NAMES="TELEGRAM_BOT_TOKEN LIT_USAGE_KEY ALLOWED_TELEGRAM_IDS RPC_URL_TESTNET"

fail() { echo "STOPPED: $1" >&2; exit 1; }
running() { systemctl is-active --quiet mint-guard; }

# Refuses while a mint is running or about to.
quiet() {
  [ -e "$STATE/data/drops.db" ] || return 0
  (cd "$STATE" && runuser -u mint-guard -- "$NODE" --disable-warning=ExperimentalWarning "$APP/server/quiet.mjs") || fail "not now (see above). Nothing was changed."
}

logs() { journalctl -u mint-guard -n "$1" --no-pager -o cat; }

case "${1:-}" in
  # The code: a tar of one commit, on standard input.
  copy)
    commit="${2:-}"
    [[ "$commit" =~ ^[0-9a-f]{40}$ ]] || fail "bad commit."
    new="$HOME_DIR/releases/$commit"
    tmp="$(mktemp -d "$HOME_DIR/releases/.new-XXXXXX")"
    trap 'rm -rf "$tmp"' EXIT
    tar -xzf - -C "$tmp" --no-same-owner
    # The exact packages in package-lock.json, without running any of their scripts.
    (cd "$tmp" && PATH="$R/usr/local/bin:$PATH" npm ci --omit=dev --ignore-scripts --no-audit --no-fund --silent)
    if running; then
      quiet
    fi
    chmod -R u=rwX,go=rX "$tmp"
    if [ ! -e "$new" ]; then mv "$tmp" "$new"; fi
    old="$(readlink "$APP" || true)"
    ln -sfn "$new" "$APP"
    install -m 755 "$APP/server/remote.sh" "$HOME_DIR/bin/remote.sh.new"
    mv "$HOME_DIR/bin/remote.sh.new" "$HOME_DIR/bin/remote.sh"
    install -m 644 "$APP/server/mint-guard.service" "$R/etc/systemd/system/mint-guard.service"
    systemctl daemon-reload
    # Keep this version and the one before it.
    for d in "$HOME_DIR"/releases/*; do
      if [ "$d" != "$new" ] && [ "$d" != "$old" ]; then rm -rf "$d"; fi
    done
    echo "The server has version ${commit:0:7}."
    if running; then
      systemctl restart mint-guard
      echo "Restarted the bot with it."
    fi
    ;;

  # NAME=value lines on standard input.
  secrets)
    n=0
    while IFS= read -r line; do
      name="${line%%=*}"
      value="${line#*=}"
      [[ " $NAMES " == *" $name "* ]] && [ -n "$value" ] || fail "an unexpected secret name, or an empty one."
      # Encrypted with a key that only this server's root can read.
      printf '%s' "$value" | systemd-creds encrypt --with-key=host --name="$name" - "$SECRETS/$name.new"
      mv "$SECRETS/$name.new" "$SECRETS/$name.cred"
      n=$((n + 1))
    done
    unset line value
    echo "Encrypted and saved $n secret(s). None was shown."
    if running; then echo "The bot still uses the old ones until: npm run server -- restart"; fi
    ;;

  # The bot's data and guards: a tar on standard input. Never over existing data.
  data-in)
    [ ! -e "$STATE/data/drops.db" ] || fail "this server already has the bot's data. Nothing was changed."
    if running; then fail "the bot is running here."; fi
    tmp="$(mktemp -d "$STATE/.in-XXXXXX")"
    trap 'rm -rf "$tmp"' EXIT
    tar -xzf - -C "$tmp" --no-same-owner
    [ -s "$tmp/data/drops.db" ] && [ -s "$tmp/data/users.json" ] && [ -d "$tmp/guards" ] || fail "the data is incomplete. Nothing was changed."
    chown -R mint-guard:mint-guard "$tmp"
    chmod -R u=rwX,go= "$tmp"
    rm -rf "$STATE/guards"
    mkdir -p "$STATE/data"
    chown mint-guard:mint-guard "$STATE/data"
    mv "$tmp/guards" "$STATE/guards"
    mv "$tmp/data/users.json" "$STATE/data/users.json"
    mv "$tmp/data/drops.db" "$STATE/data/drops.db"
    echo "The server has the bot's data."
    ;;

  has-data) if [ -e "$STATE/data/drops.db" ]; then echo yes; else echo no; fi ;;

  # The other way: prints a tar. The bot must be stopped.
  data-out)
    if running; then fail "stop the bot first: npm run server -- stop"; fi
    [ -e "$STATE/data/drops.db" ] || fail "there's no bot data on this server."
    tar -czf - -C "$STATE" data guards
    ;;
  # After data-out arrived: sets the server's copy aside, so it can't be used twice.
  data-retire)
    if running; then fail "the bot is running."; fi
    mv "$STATE/data" "$STATE/data.moved-$(date +%s)"
    echo "Set the server's copy of the data aside."
    ;;

  stage)
    tmp="$(mktemp "$STATE/data/.stage-XXXXXX")"
    trap 'rm -f "$tmp"' EXIT
    head -c 200000 > "$tmp"
    chown mint-guard:mint-guard "$tmp"
    mv "$tmp" "$STATE/data/teststage-testnet.json"
    ;;

  start)
    [ -e "$APP/scripts/bot.mjs" ] || fail "the code isn't here yet: npm run server -- copy"
    for name in $NAMES; do [ -s "$SECRETS/$name.cred" ] || fail "$name is missing: npm run server -- secrets"; done
    [ -e "$STATE/data/drops.db" ] || fail "the bot's data isn't here yet: npm run server -- move"
    systemctl enable -q mint-guard
    systemctl start mint-guard
    sleep "${MINT_GUARD_WAIT:-8}"
    logs 12
    running || fail "the bot didn't stay up (see above)."
    echo "The bot is running, and starts by itself after a crash or a reboot."
    ;;
  stop)
    quiet
    systemctl disable -q mint-guard
    systemctl stop mint-guard
    echo "The bot is stopped, and stays stopped after a reboot."
    ;;
  restart)
    quiet
    systemctl restart mint-guard
    sleep "${MINT_GUARD_WAIT:-8}"
    logs 12
    running || fail "the bot didn't stay up (see above)."
    ;;

  status)
    echo "Bot:      $(systemctl is-active mint-guard || true), since $(systemctl show mint-guard -p ActiveEnterTimestamp --value), restarted by itself $(systemctl show mint-guard -p NRestarts --value) time(s)"
    echo "Caddy:    $(systemctl is-active caddy || true)"
    echo "Version:  $(basename "$(readlink "$APP" || echo none)" | cut -c1-7)"
    echo "Clock:    synced: $(timedatectl show -p NTPSynchronized --value)"
    echo "Memory:   $(free -m | awk '/^Mem/ {print $7 " MB free of " $2}')"
    echo "Disk:     $(df -h --output=avail "$STATE" | tail -1 | tr -d ' ') free"
    if [ -e "$R/var/run/reboot-required" ]; then echo "Updates:  a reboot is needed to finish installing them"; fi
    echo "Last log lines:"
    logs 12
    ;;

  *) fail "unknown command." ;;
esac
