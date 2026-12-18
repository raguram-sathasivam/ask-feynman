# Developer checks. None of them use a real key, the network, or your real
# Chrome profile / native-host registration. Install with ./scripts/install.sh.

.PHONY: test unit go-test ext-test integration e2e verify build

test: unit integration verify e2e

unit: go-test ext-test

go-test:
	cd backend && go vet ./... && go vet -tags mockupstream ./... && go test -count=1 ./...

ext-test:
	cd extension && npm ci --no-audit --no-fund >/dev/null && npx tsc --noEmit -p . && npx vitest run

# Framed round trips: production launcher -> docker exec -> Go backend (mock upstream, no network)
integration:
	cd backend && go test -tags integration -count=1 ./integration/

# Static checks of extension/dist and the production container
verify: build
	cd extension && node scripts/verify-dist.mjs
	./e2e/verify-production.sh

# Chromium + extension + launcher + container, driven by Playwright
e2e:
	cd e2e && npm ci --no-audit --no-fund >/dev/null && node run.mjs

build:
	cd extension && node scripts/build.mjs
