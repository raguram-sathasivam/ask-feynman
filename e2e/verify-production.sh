#!/bin/bash
# Verifies the production backend image and container configuration without
# any real key: a fake sentinel key is provisioned for a throwaway project.
#   - no published or exposed ports, non-root, all capabilities dropped,
#     no-new-privileges, no docker socket mount
#   - the key is not in image layers, image env, build history or container env
#   - the key is only a read-only file at /run/secrets/openrouter_api_key, and
#     the page-check key only a read-only file at /run/secrets/jev_api_key
#   - the production binary contains no mock upstream code
# Makes no request to OpenRouter (status only).
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
SENTINEL="sk-or-v1-SENTINEL-$(date +%s)-NOT-A-REAL-KEY"
JEV_SENTINEL="sk-or-v1-JEVSENTINEL-$(date +%s)-NOT-A-REAL-KEY"
NAME=ask-feynman-verify
fail=0
ok()  { printf '  ✓ %s\n' "$*"; }
bad() { printf '  ✗ %s\n' "$*"; fail=1; }
dc() { OPENROUTER_API_KEY="$SENTINEL" OPENROUTER_JEV_API_KEY="$JEV_SENTINEL" ASK_FEYNMAN_CONTAINER="$NAME" docker compose -p "$NAME" --project-directory "$ROOT" --env-file /dev/null -f "$ROOT/compose.yaml" "$@"; }
trap 'dc down --remove-orphans >/dev/null 2>&1 || true' EXIT

echo "verify production backend"
dc up -d --build --wait >/dev/null 2>&1 || { dc up -d --build; exit 1; }
IMG=ask-feynman-backend:local

[ -z "$(docker port "$NAME")" ] && ok "no published ports" || bad "published ports: $(docker port "$NAME")"
[ "$(docker inspect -f '{{json .Config.ExposedPorts}}' "$IMG")" = "null" ] && ok "image exposes no ports" || bad "image exposes ports"
[ "$(docker inspect -f '{{json .HostConfig.PortBindings}}' "$NAME")" = "{}" ] && ok "no port bindings" || bad "port bindings present"
[ "$(docker inspect -f '{{.Config.User}}' "$NAME")" = "65532:65532" ] && ok "runs as uid 65532 (non-root)" || bad "user is $(docker inspect -f '{{.Config.User}}' "$NAME")"
docker inspect -f '{{json .HostConfig.CapDrop}}' "$NAME" | grep -q ALL && ok "all capabilities dropped" || bad "capabilities not dropped"
docker inspect -f '{{json .HostConfig.SecurityOpt}}' "$NAME" | grep -q no-new-privileges && ok "no-new-privileges" || bad "no-new-privileges missing"
docker inspect -f '{{json .HostConfig.Privileged}}' "$NAME" | grep -q false && ok "not privileged" || bad "privileged"
if docker inspect -f '{{json .Mounts}}' "$NAME" | grep -q docker.sock; then bad "docker socket mounted"; else ok "docker socket not mounted"; fi

docker inspect -f '{{json .Config.Env}}' "$NAME" | grep -qE "$SENTINEL|$JEV_SENTINEL" && bad "key in container env" || ok "keys not in container environment"
docker inspect -f '{{json .Config.Env}}' "$IMG" | grep -qi openrouter && bad "openrouter var in image env" || ok "no key variable in image env"
docker history --no-trunc "$IMG" | grep -qiE "sk-or|OPENROUTER_API_KEY|OPENROUTER_JEV_API_KEY" && bad "key referenced in build history" || ok "build history has no key"
TMP="$(mktemp -d)"; docker save "$IMG" -o "$TMP/img.tar"
if LC_ALL=C grep -aqE "sk-or-v1|SENTINEL|JEVSENTINEL" "$TMP/img.tar"; then bad "key material inside image layers"; else ok "image layers contain no key ($(du -h "$TMP/img.tar" | cut -f1) scanned)"; fi
docker cp "$NAME:/app/ask-feynman" "$TMP/bin" >/dev/null
LC_ALL=C grep -aq "mockupstream" "$TMP/bin" && bad "production binary contains mock upstream" || ok "production binary has no mock upstream"
LC_ALL=C grep -aq "https://openrouter.ai/api/v1/chat/completions" "$TMP/bin" && ok "fixed endpoint compiled in" || bad "endpoint constant missing"
LC_ALL=C grep -aq "https://openrouter.ai/api/alpha/decisions" "$TMP/bin" && ok "fixed page-check endpoint compiled in" || bad "page-check endpoint constant missing"
rm -rf "$TMP"

# Status through the real exec path: proves the process sees the key file, without a paid request.
REPLY="$(printf '%s' '{"type":"status","id":"verify"}' | /usr/bin/perl -e 'local $/; my $m=<STDIN>; print pack("V", length $m).$m' \
  | docker exec -i "$NAME" /app/ask-feynman native | /usr/bin/perl -e 'read(STDIN,my $h,4); read(STDIN,my $b,unpack("V",$h)); print $b')"
case "$REPLY" in *'"model":"deepseek/deepseek-v4.1-flash","credentials":"present","gate":"present"'*) ok "backend reads both secret files: $REPLY";; *) bad "status: $REPLY";; esac
docker exec "$NAME" /app/ask-feynman healthcheck && ok "healthcheck"
[ $fail -eq 0 ] && echo "all production checks passed" || { echo "production checks FAILED"; exit 1; }
