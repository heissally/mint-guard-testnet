#!/bin/bash
# Milestone 7: prepares a fresh Debian 13 server for the bot. Run from your own
# computer with `npm run server -- setup`; it is safe to run again.
#
# It installs Caddy (HTTPS), Node.js and automatic security updates, turns on a
# firewall (only SSH and the web page get in), turns off password logins, and
# makes a user without any rights for the bot. It starts no bot and holds no secret.
#
# Usage: setup.sh <page name, like my-name.duckdns.org>

set -euo pipefail

# Where everything goes. Only the rehearsal sets MINT_GUARD_ROOT.
R="${MINT_GUARD_ROOT:-}"

# The same Node.js version the tests ran on; the checksums are nodejs.org's own.
NODE_VERSION=24.21.0
NODE_SHA256_x64=fd8e59d5a511510f6a298afb548f18c7d2b1be404d8b4a27d94fbe49f56cb2d6
NODE_SHA256_arm64=6ad1325edbdb5649c379b75a237147a666c95d4f9ae8d340fef2d1575d289ad2

step() { echo; echo "== $1"; }
fail() { echo "STOPPED: $1" >&2; exit 1; }

install_node() {
  local arch sha dir tmp
  case "$(uname -m)" in
    x86_64) arch=x64; sha=$NODE_SHA256_x64 ;;
    aarch64) arch=arm64; sha=$NODE_SHA256_arm64 ;;
    *) fail "this processor type isn't supported." ;;
  esac
  dir="$R/opt/node-v$NODE_VERSION"
  if [ ! -x "$dir/bin/node" ]; then
    tmp="$(mktemp -d)"
    curl -fsSL --proto '=https' -o "$tmp/node.tar.xz" "https://nodejs.org/dist/v$NODE_VERSION/node-v$NODE_VERSION-linux-$arch.tar.xz"
    echo "$sha  $tmp/node.tar.xz" | sha256sum -c --quiet - || fail "the Node.js download doesn't match its checksum."
    mkdir -p "$dir"
    tar -xJf "$tmp/node.tar.xz" -C "$dir" --strip-components=1 --no-same-owner
    rm -rf "$tmp"
  fi
  mkdir -p "$R/usr/local/bin"
  ln -sfn "$dir/bin/node" "$R/usr/local/bin/node"
  ln -sfn "$dir/bin/npm" "$R/usr/local/bin/npm"
}

main() {
  local name="${1:-}" here
  here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
  [[ "$name" =~ ^([a-z0-9]([a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,63}$ ]] || fail "the page's name is missing or malformed."
  [ "$(id -u)" = 0 ] || fail "this must run as root."
  . "$R/etc/os-release"
  [ "${ID:-}" = debian ] && [ "${VERSION_ID:-}" = 13 ] || fail "this needs Debian 13. This server runs ${PRETTY_NAME:-something else}."
  export DEBIAN_FRONTEND=noninteractive

  step "Installing Caddy, the firewall and automatic security updates"
  apt-get update -q
  apt-get install -q -y caddy ufw unattended-upgrades curl ca-certificates xz-utils
  mkdir -p "$R/etc/apt/apt.conf.d"
  printf 'APT::Periodic::Update-Package-Lists "1";\nAPT::Periodic::Unattended-Upgrade "1";\n' > "$R/etc/apt/apt.conf.d/20auto-upgrades"
  # Never by itself: a reboot could fall on a mint.
  printf 'Unattended-Upgrade::Automatic-Reboot "false";\n' > "$R/etc/apt/apt.conf.d/52mint-guard"

  step "Installing Node.js $NODE_VERSION"
  install_node

  step "Adding 1 GB of swap (small servers run out of memory during updates)"
  if [ ! -e "$R/swapfile" ] && [ -z "$(swapon --show --noheadings)" ]; then
    fallocate -l 1G "$R/swapfile"
    chmod 600 "$R/swapfile"
    mkswap "$R/swapfile" > /dev/null
    swapon "$R/swapfile"
    echo "/swapfile none swap sw 0 0" >> "$R/etc/fstab"
  fi

  step "Making the bot's own user and folders"
  id mint-guard > /dev/null 2>&1 || useradd --system --user-group --home-dir /var/lib/mint-guard --no-create-home --shell /usr/sbin/nologin mint-guard
  install -d -m 755 "$R/opt/mint-guard" "$R/opt/mint-guard/bin" "$R/opt/mint-guard/releases" "$R/etc/mint-guard"
  install -d -m 700 "$R/etc/mint-guard/secrets"
  install -d -m 700 -o mint-guard -g mint-guard "$R/var/lib/mint-guard"
  install -m 755 "$here/remote.sh" "$R/opt/mint-guard/bin/remote.sh"
  printf 'PUBLIC_URL=https://%s\n' "$name" > "$R/etc/mint-guard/settings"
  mkdir -p "$R/etc/systemd/journald.conf.d"
  printf '[Journal]\nSystemMaxUse=200M\n' > "$R/etc/systemd/journald.conf.d/mint-guard.conf"
  systemctl restart systemd-journald

  step "Allowing logins with an SSH key only"
  mkdir -p "$R/etc/ssh/sshd_config.d"
  printf 'PasswordAuthentication no\nKbdInteractiveAuthentication no\nPermitRootLogin prohibit-password\n' > "$R/etc/ssh/sshd_config.d/10-mint-guard.conf"
  sshd -t || fail "the SSH settings didn't check out."
  systemctl reload ssh

  step "Turning on the firewall: only SSH (22) and the web page (80, 443) get in"
  ufw default deny incoming > /dev/null
  ufw default allow outgoing > /dev/null
  ufw allow 22/tcp > /dev/null
  ufw allow 80/tcp > /dev/null
  ufw allow 443/tcp > /dev/null
  ufw --force enable

  step "Turning on HTTPS for $name"
  sed "s/PAGE_NAME/$name/" "$here/Caddyfile" > "$R/etc/caddy/Caddyfile.new"
  caddy validate --adapter caddyfile --config "$R/etc/caddy/Caddyfile.new" > /dev/null 2>&1 || fail "Caddy refused its settings."
  mv "$R/etc/caddy/Caddyfile.new" "$R/etc/caddy/Caddyfile"
  systemctl enable -q caddy
  systemctl restart caddy

  echo
  echo "The server is ready. No bot is on it yet."
}

# Everything is read before anything runs, and nothing below can eat our input.
main "$@" < /dev/null
