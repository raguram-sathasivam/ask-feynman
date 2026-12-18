#!/bin/bash
# Check every link: Docker → container → key → launcher → native-host
# registration → extension build → round trip. Makes no paid request.
source "$(dirname "$0")/lib.sh"
set +e
say "${BOLD}Ask Feynman status${RESET}"
fail=0

if DOCKER="$(resolve_docker)"; then ok "Docker CLI: $DOCKER"; else bad "Docker CLI not found → install OrbStack or Docker Desktop"; fail=1; fi
if [ -n "${DOCKER:-}" ] && "$DOCKER" info >/dev/null 2>&1; then
  ok "Docker is running"
  state="$("$DOCKER" inspect --type container --format '{{.State.Status}}' "$CONTAINER" 2>/dev/null)"
  case "$state" in
    running) ok "Container '$CONTAINER' is running" ;;
    "")      bad "Container '$CONTAINER' does not exist → docker compose up -d (in $ROOT)"; fail=1 ;;
    *)       bad "Container '$CONTAINER' is $state → docker compose up -d (in $ROOT)"; fail=1 ;;
  esac
  ports="$("$DOCKER" port "$CONTAINER" 2>/dev/null)"
  if [ -z "$ports" ]; then ok "No published ports"; else bad "Unexpected published ports: $ports"; fail=1; fi
else
  bad "Docker is not running → start OrbStack or Docker Desktop"; fail=1
fi

if [ -f "$ENV_FILE" ] && grep -Eq '^OPENROUTER_API_KEY=.+' "$ENV_FILE"; then
  perms="$(stat -f '%Lp' "$ENV_FILE")"
  if [ "$perms" = "600" ]; then ok "Key present in $ENV_FILE (mode 600)"; else bad "$ENV_FILE has mode $perms → chmod 600 .env"; fail=1; fi
else
  bad "No OPENROUTER_API_KEY in $ENV_FILE → add it, then docker compose up -d --force-recreate"; fail=1
fi
# The page-check key is optional: without it the extension's page rules decide.
if grep -Eq '^OPENROUTER_JEV_API_KEY=sk-or-' "$ENV_FILE" 2>/dev/null; then ok "Page-check key present"
elif grep -Eq '^OPENROUTER_JEV_API_KEY=.+' "$ENV_FILE" 2>/dev/null; then warn "OPENROUTER_JEV_API_KEY is not an OpenRouter key (sk-or-…) → page rules decide alone"
else warn "No OPENROUTER_JEV_API_KEY → page rules decide alone"; fi

if [ -x "$LAUNCHER" ] && [ -f "$LAUNCHER_CONFIG" ]; then ok "Launcher: $LAUNCHER"; else bad "Launcher missing → ./scripts/install.sh"; fail=1; fi
if [ -f "$NMH_MANIFEST" ] && grep -q "chrome-extension://$EXT_ID/" "$NMH_MANIFEST" && grep -q "\"$LAUNCHER\"" "$NMH_MANIFEST"; then
  ok "Native host registered for chrome-extension://$EXT_ID/"
else
  bad "Native host not registered → ./scripts/install.sh"; fail=1
fi
if [ -f "$EXT_DIST/manifest.json" ]; then ok "Extension build: $EXT_DIST (ID $EXT_ID)"; else bad "Extension not built → ./scripts/install.sh"; fail=1; fi

if [ -x "$LAUNCHER" ]; then
  reply="$(nm_probe "$LAUNCHER" '{"type":"status","id":"status-check"}' 2>/dev/null)"
  case "$reply" in
    *'"type":"status"'*) ok "Round trip with Finder's minimal PATH: $reply" ;;
    *host_error*)        bad "Launcher reports: $reply"; fail=1 ;;
    *)                   bad "Round trip failed: ${reply:-no reply}"; fail=1 ;;
  esac
fi
if [ $fail -eq 0 ]; then say "${GREEN}All checks passed.${RESET}"; else say "${YELLOW}Fix the items marked ✗.${RESET}"; fi
exit $fail
