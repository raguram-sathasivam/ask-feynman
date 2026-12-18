#!/bin/bash
# Install or upgrade Ask Feynman's local components. Safe to rerun.
#   - extension build in extension/dist (stable ID from manifest key)
#   - native messaging launcher at ~/.ask-feynman/bin/ask-feynman-host
#   - Chrome native-host manifest allowing only this extension's origin
#   - backend container via Docker Compose (no published ports)
# The OpenRouter key comes from ./.env; this script never prints it.
source "$(dirname "$0")/lib.sh"

[ "$(uname -s)" = "Darwin" ] || die "This installer targets macOS."
say "${BOLD}Ask Feynman install${RESET}"
require_docker
ok "Docker CLI: $DOCKER"
DHOST="$(docker_host)"
ok "Docker endpoint: ${DHOST:-default}"

# Key file.
if [ ! -f "$ENV_FILE" ]; then
  (umask 077; cp "$ROOT/.env.example" "$ENV_FILE")
  warn "Created $ENV_FILE from .env.example. Add your key there."
fi
chmod 600 "$ENV_FILE"
if grep -Eq '^OPENROUTER_API_KEY=.+' "$ENV_FILE"; then ok "Key present in $ENV_FILE (mode 600)"
else warn "OPENROUTER_API_KEY is empty in $ENV_FILE; explanations will report a missing key."; fi
if grep -Eq '^OPENROUTER_JEV_API_KEY=sk-or-' "$ENV_FILE"; then ok "Page-check key present in $ENV_FILE"
elif grep -Eq '^OPENROUTER_JEV_API_KEY=.+' "$ENV_FILE"; then warn "OPENROUTER_JEV_API_KEY does not look like an OpenRouter key (sk-or-…); the page check will fall back to page rules."
else warn "No OPENROUTER_JEV_API_KEY in $ENV_FILE; the page check uses page rules only."; fi

# 1. Extension (the committed prebuilt dist is used when Node is unavailable).
if command -v npm >/dev/null 2>&1; then
  say "Building the extension…"
  (cd "$ROOT/extension" && { [ -d node_modules ] || npm ci --no-audit --no-fund >/dev/null; } && npm run --silent build >/dev/null)
  ok "Extension built: $EXT_DIST"
elif [ -f "$EXT_DIST/manifest.json" ]; then
  ok "Using prebuilt extension: $EXT_DIST"
else
  die "extension/dist is missing and Node.js is not installed. Install Node 20+ and rerun."
fi

# 2. Launcher, cross-compiled inside Docker so the host needs no Go toolchain.
case "$(uname -m)" in arm64) ARCH=arm64 ;; x86_64) ARCH=amd64 ;; *) die "Unsupported CPU $(uname -m)" ;; esac
say "Building the native messaging launcher ($ARCH)…"
mkdir -p "$AF_HOME/bin" "$AF_HOME/docker-config"; chmod 700 "$AF_HOME"
[ -f "$AF_HOME/docker-config/config.json" ] || printf '{}\n' > "$AF_HOME/docker-config/config.json"
TMP="$(mktemp -d)"; trap 'rm -rf "$TMP"' EXIT
"$DOCKER" build --quiet --target launcher --build-arg LAUNCHER_ARCH="$ARCH" \
  --output "type=local,dest=$TMP" "$ROOT/backend" >/dev/null
install -m 755 "$TMP/ask-feynman-host" "$LAUNCHER.new" && mv -f "$LAUNCHER.new" "$LAUNCHER"
/usr/bin/perl -MJSON::PP -e '
  my ($docker, $host, $cfg, $container, $home, $proj, $out) = @ARGV;
  open my $fh, ">", $out or die $!;
  print $fh JSON::PP->new->canonical->pretty->encode({docker => $docker, docker_host => $host,
    docker_config => $cfg, container => $container, home => $home, project_dir => $proj});
' "$DOCKER" "$DHOST" "$AF_HOME/docker-config" "$CONTAINER" "$HOME" "$ROOT" "$LAUNCHER_CONFIG"
ok "Launcher: $LAUNCHER"

# 3. Native host manifest: only this extension's exact origin may connect.
mkdir -p "$NMH_DIR"
/usr/bin/perl -MJSON::PP -e '
  my ($name, $path, $id, $out) = @ARGV;
  open my $fh, ">", $out or die $!;
  print $fh JSON::PP->new->canonical->pretty->encode({name => $name,
    description => "Ask Feynman native bridge (Docker backend)", path => $path,
    type => "stdio", allowed_origins => ["chrome-extension://$id/"]});
' "$HOST_NAME" "$LAUNCHER" "$EXT_ID" "$NMH_MANIFEST"
ok "Native host registered: $NMH_MANIFEST"

# 4. Backend container.
say "Building and starting the backend container…"
if ! ASK_FEYNMAN_VERSION="$(date +%Y%m%d%H%M)" compose up -d --build --remove-orphans >"$TMP/compose.log" 2>&1; then
  cat "$TMP/compose.log" >&2; die "docker compose up failed (output above)."
fi
ok "Container '$CONTAINER' is running (no published ports)"

# 5. Self-test exactly as Chrome launches it from Finder (minimal PATH). Free: status only.
REPLY="$(nm_probe "$LAUNCHER" '{"type":"status","id":"install-check"}' || true)"
case "$REPLY" in
  *'"credentials":"present"'*) ok "Launcher → Docker → backend round trip works; key is set." ;;
  *'"type":"status"'*) ok "Launcher → Docker → backend round trip works."; warn "No key yet: edit $ENV_FILE, then rerun this script." ;;
  *) bad "Round-trip self-test failed: $REPLY"; die "Run ./scripts/status.sh for details." ;;
esac

cat <<MSG

${BOLD}Next:${RESET} chrome://extensions → Developer mode on → Load unpacked → $EXT_DIST
      (ID must be $EXT_ID; after an upgrade click its reload icon instead)
      Check everything any time with ./scripts/status.sh
MSG
