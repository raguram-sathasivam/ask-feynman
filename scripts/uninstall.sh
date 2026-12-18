#!/bin/bash
# Remove Ask Feynman's local components: container, image, launcher and the
# native-host registration. The key in ./.env is left alone; delete that file
# yourself if you want it gone.
source "$(dirname "$0")/lib.sh"
if DOCKER="$(resolve_docker)" && "$DOCKER" info >/dev/null 2>&1; then
  compose down --rmi local --remove-orphans >/dev/null 2>&1 || true
  ok "Container and image removed."
else
  warn "Docker is not running; container and image were not removed. Rerun when Docker is up."
fi
rm -f "$NMH_MANIFEST" && ok "Native host unregistered ($NMH_MANIFEST)."
rm -rf "$AF_HOME" && ok "Launcher removed ($AF_HOME)."
say "Key left in $ENV_FILE (rm it to delete). Remove the extension in chrome://extensions."
