# Shared helpers for Ask Feynman scripts. Sourced, not executed.
# Paths can be overridden through the environment so tests never touch the
# real ~/.ask-feynman directory or Chrome's real native-host registration.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
AF_HOME="${ASK_FEYNMAN_HOME:-$HOME/.ask-feynman}"
NMH_DIR="${ASK_FEYNMAN_NMH_DIR:-$HOME/Library/Application Support/Google/Chrome/NativeMessagingHosts}"
HOST_NAME="com.askfeynman.host"
CONTAINER="${ASK_FEYNMAN_CONTAINER:-ask-feynman}"
ENV_FILE="$ROOT/.env"
LAUNCHER="$AF_HOME/bin/ask-feynman-host"
LAUNCHER_CONFIG="$AF_HOME/bin/launcher.json"
NMH_MANIFEST="$NMH_DIR/$HOST_NAME.json"
EXT_ID="$(cat "$ROOT/extension/extension-id.txt")"
EXT_DIST="$ROOT/extension/dist"

if [ -t 1 ]; then RED=$'\033[31m'; GREEN=$'\033[32m'; YELLOW=$'\033[33m'; BOLD=$'\033[1m'; RESET=$'\033[0m'
else RED=""; GREEN=""; YELLOW=""; BOLD=""; RESET=""; fi

say()  { printf '%s\n' "$*"; }
ok()   { printf '  %s✓%s %s\n' "$GREEN" "$RESET" "$*"; }
warn() { printf '  %s!%s %s\n' "$YELLOW" "$RESET" "$*"; }
bad()  { printf '  %s✗%s %s\n' "$RED" "$RESET" "$*"; }
die()  { printf '%sError:%s %s\n' "$RED" "$RESET" "$*" >&2; exit 1; }

# Absolute path to the docker CLI. Chrome launched from Finder has a minimal
# PATH, so the launcher stores this absolute path.
resolve_docker() {
  local c
  for c in "${ASK_FEYNMAN_DOCKER:-}" "$(command -v docker 2>/dev/null || true)" \
           /usr/local/bin/docker /opt/homebrew/bin/docker "$HOME/.orbstack/bin/docker" \
           /Applications/OrbStack.app/Contents/MacOS/xbin/docker \
           /Applications/Docker.app/Contents/Resources/bin/docker; do
    case "$c" in /*) [ -x "$c" ] && { printf '%s\n' "$c"; return 0; } ;; esac
  done
  return 1
}

require_docker() {
  DOCKER="$(resolve_docker)" || die "Docker CLI not found. Install OrbStack or Docker Desktop, then rerun."
  "$DOCKER" info >/dev/null 2>&1 || die "Docker is not running. Start OrbStack or Docker Desktop, wait until it is ready, then rerun."
  "$DOCKER" compose version >/dev/null 2>&1 || die "Docker Compose v2 ('docker compose') is required."
}

# Daemon endpoint of the current docker context, pinned into the launcher so
# it does not depend on context files or the environment at runtime.
docker_host() {
  if [ -n "${DOCKER_HOST:-}" ]; then printf '%s\n' "$DOCKER_HOST"; return; fi
  "$DOCKER" context inspect --format '{{.Endpoints.docker.Host}}' 2>/dev/null || true
}

# Compose refuses to start when a secret's variable is missing altogether, so
# an .env without the optional page-check line gets an empty one here. A line
# that exists is never overridden (the shell would take precedence over .env).
compose() {
  local jev=()
  grep -q '^OPENROUTER_JEV_API_KEY=' "$ENV_FILE" 2>/dev/null || jev=(OPENROUTER_JEV_API_KEY=)
  env ${jev[@]+"${jev[@]}"} ASK_FEYNMAN_CONTAINER="$CONTAINER" "$DOCKER" compose --project-directory "$ROOT" -f "$ROOT/compose.yaml" "$@"
}

# Send one framed message through a launcher using Finder's minimal
# environment, and print the first framed reply.
nm_probe() {
  /usr/bin/env -i HOME="$HOME" PATH=/usr/bin:/bin:/usr/sbin:/sbin TMPDIR="${TMPDIR:-/tmp}" \
  /usr/bin/perl -e '
    use strict; use IPC::Open2;
    my ($launcher, $msg) = @ARGV;
    my $pid = open2(my $out, my $in, $launcher, "chrome-extension://probe/");
    binmode $in; binmode $out;
    print $in pack("V", length $msg) . $msg; close $in;
    my $hdr = "";
    if (read($out, $hdr, 4) != 4) { print "no reply\n"; exit 1 }
    my $body = ""; read($out, $body, unpack("V", $hdr));
    print "$body\n"; waitpid($pid, 0);
  ' "$1" "$2"
}
